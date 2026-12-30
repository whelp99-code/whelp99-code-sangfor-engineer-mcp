// Node hardware and storage health the HCI web console does not show, parsed from
// read-only SSH output. The transport is injected; this module never runs a command.
import type { NodeFinding, NodeHealth, NodeSurface, SurfaceStatus } from './model.js';

// The only commands a reader may run: read-only constants, no caller input.
// END is printed only after the listing tool succeeded, so a cut-off answer is never complete.
// `gluster` is cluster-wide, so read it from one node. `volume heal info` is left out:
// it attaches a client to the storage shared memory and fails on the data bricks.
export const NODE_READ_COMMANDS: Readonly<Record<NodeSurface, string>> = {
  power: 'echo CHECK:power; ipmitool chassis status; ipmitool sdr type "Power Supply" && echo END:power',
  memoryEcc: 'echo CHECK:memoryEcc; ipmitool sel info; ipmitool sel elist && echo END:memoryEcc',
  smart: 'echo CHECK:smart; for d in $(lsblk -dno NAME,TYPE | awk \'$2=="disk"{print $1}\'); do echo "== $d"; smartctl -H -A "/dev/$d" 2>&1 | grep -iE "overall-health|Health Status|Critical Warning|Percentage Used|Media and Data"; done; echo END:smart',
  nic: 'echo CHECK:nic; for i in $(ls /sys/class/net | grep -E \'^eth[0-9]+$\'); do echo "== $i"; ethtool "$i" 2>/dev/null | grep -iE "Speed:|Link detected|base[a-z0-9]*/Full"; echo "crc=$(cat "/sys/class/net/$i/statistics/rx_crc_errors")."; done; echo END:nic',
  gluster: 'echo CHECK:gluster; C=$(nerdctl -n k8s.io ps --format \'{{.Names}}\' | grep glusterd | head -1); G() { nerdctl -n k8s.io exec "$C" /sf/vs/glusterfs/sbin/gluster "$@"; }; G peer status && G volume status --xml && echo END:gluster',
};

export interface NodeReader {
  read(node: string, surface: NodeSurface): Promise<string>;
}
/** `unread` names what the output did not prove was read; it must never render as healthy. */
interface Parsed { readonly findings: NodeFinding[]; readonly unread: string[] }

function sections(text: string): [name: string, body: string][] {
  return text.split(/^== /m).slice(1).map(part => {
    const [name = '', ...body] = part.split('\n');
    return [name.trim(), body.join('\n')];
  });
}

const CHASSIS_FAULTS = [
  ['Main Power Fault', '주 전원 장애'], ['Power Overload', '전원 과부하'], ['Power Control Fault', '전원 제어 장애'],
  ['Drive Fault', '드라이브 장애'], ['Cooling/Fan Fault', '냉각 장애'],
] as const;

function parsePower(text: string): Parsed {
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  // Chassis lines are "name : value" and sensor lines have five cells; anything else was not understood.
  const lines = text.split('\n').filter(line => line.trim() && !/^(CHECK|END):/.test(line));
  const rows = lines.map(line => line.split('|').map(cell => cell.trim())).filter(cells => cells.length === 5);
  if (lines.some(line => line.split('|').length !== 5 && !/^[^|:]+:/.test(line))) unread.push('해석할 수 없는 전원 항목');
  let modules = 0;
  for (const [sensor = '', , status = '', , reading = ''] of rows) {
    const name = sensor.replace(/[ _]*status[ _]*/i, '') || sensor;
    if (/^[\d.]+ /.test(reading)) {
      if (/^0(\.0+)? W/i.test(reading)) findings.push({ surface: 'power', severity: 'action', title: '전원 모듈 출력 없음', detail: `${name} 0W. 전원 케이블과 모듈 확인` });
      continue;
    }
    modules += 1;
    if (/AC lost/i.test(reading)) {
      findings.push({ surface: 'power', severity: 'action', title: '전원 모듈 입력 없음', detail: `${name}에 AC 입력 없음. 현장에서 전원 케이블과 PDU 확인` });
    } else if (/fail|error|out-of-range/i.test(reading)) {
      findings.push({ surface: 'power', severity: 'action', title: '전원 모듈 고장', detail: `${name} 고장 감지. 모듈 교체 검토` });
    } else if (status !== 'ok' || reading !== 'Presence detected') unread.push(name);
  }
  if (!modules) unread.push('전원 모듈');
  if (modules === 1) findings.push({ surface: 'power', severity: 'attention', title: '전원 모듈 하나만 보임', detail: '전원 이중화 여부를 현장에서 확인' });
  for (const [flag, label] of CHASSIS_FAULTS) {
    const value = text.split('\n').find(line => line.startsWith(flag))?.split(':')[1]?.trim();
    if (value === 'true') findings.push({ surface: 'power', severity: 'action', title: `서버 ${label}`, detail: '서버 관리 칩이 장애를 보고함. 현장에서 확인' });
    else if (value !== 'false') unread.push(label);
  }
  return { findings, unread };
}

function parseMemoryEcc(text: string): Parsed {
  const count = (pattern: RegExp) => {
    const slots = new Map<string, number>();
    for (const line of text.split('\n').filter(entry => pattern.test(entry))) {
      const slot = /@(\w+)/.exec(line)?.[1] ?? '위치 미상 메모리';
      slots.set(slot, (slots.get(slot) ?? 0) + 1);
    }
    return [...slots];
  };
  const fatal = count(/uncorrectable ECC/i).map(([slot, n]): NodeFinding => ({ surface: 'memoryEcc', severity: 'action',
    title: '메모리 정정 불가 오류(ECC)', detail: `${slot} 누적 ${n}건. 해당 메모리 교체` }));
  const corrected = count(/(?<!un)correctable ECC/i).map(([slot, n]): NodeFinding => ({ surface: 'memoryEcc', severity: 'attention',
    title: '메모리 정정 오류(ECC)', detail: `${slot} 누적 ${n}건. 계속 늘면 해당 메모리 교체` }));
  const whole = /^Entries\s*:\s*\d+/m.test(text) && /^Overflow\s*:\s*false\s*$/m.test(text);
  return { findings: [...fatal, ...corrected], unread: whole ? [] : ['하드웨어 이벤트 기록 전체'] };
}

function parseSmart(text: string): Parsed {
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  const disks = sections(text);
  if (!disks.length) unread.push('디스크 목록');
  for (const [disk, body] of disks) {
    const health = /(?:overall-health[^:]*|Health Status):\s*(\w+)/i.exec(body)?.[1]?.toUpperCase();
    const warning = /Critical Warning:\s*0x([\da-f]+)/i.exec(body)?.[1];
    const used = /Percentage Used:\s*(\d+)%/i.exec(body)?.[1];
    const media = /Media and Data Integrity Errors:\s*([\d,]+)\s*$/im.exec(body)?.[1]?.replaceAll(',', '');
    if (!health || (disk.startsWith('nvme') && !(warning && used && media))) unread.push(disk);
    if (health && health !== 'PASSED' && health !== 'OK') {
      findings.push({ surface: 'smart', severity: 'action', title: '디스크 자체 진단 실패',
        detail: `${disk}${used ? ` 수명 ${used}% 사용` : ''}. 사용 중이면 데이터를 옮긴 뒤 교체하고, 새 저장소로 재사용 금지` });
    } else if (Number.parseInt(warning ?? '0', 16) || Number(used ?? 0) >= 100) {
      findings.push({ surface: 'smart', severity: 'action', title: '디스크 수명 또는 경고', detail: `${disk}${used ? ` 수명 ${used}% 사용` : ''}. 교체 검토` });
    } else if (Number(media ?? 0)) {
      findings.push({ surface: 'smart', severity: 'attention', title: '디스크 읽기 오류', detail: `${disk} 누적 ${media}건. 계속 늘면 교체` });
    }
  }
  return { findings, unread };
}

function parseNic(text: string): Parsed {
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  const ports = sections(text);
  if (!ports.length) unread.push('포트 목록');
  for (const [port, body] of ports) {
    const link = /Link detected:\s*(yes|no)\s*$/im.exec(body)?.[1]?.toLowerCase();
    // ethtool only: /sys/class/net/eth0/speed reads a false 10 on these nodes.
    const speed = Number(/Speed:\s*(\d+)Mb\/s/i.exec(body)?.[1] ?? 0);
    const supported = Math.max(0, ...[...body.matchAll(/(\d+)base\w*\/Full/gi)].map(match => Number(match[1])));
    const crc = /crc=(\d+)\./.exec(body)?.[1];
    if (!link || !crc || (link === 'yes' && !(speed && supported))) unread.push(port);
    if (link === 'no') {
      findings.push({ surface: 'nic', severity: 'attention', title: '포트 연결 끊김', detail: `${port} 링크 없음. 사용하는 포트면 케이블과 스위치 확인` });
    } else if (speed && speed < supported) {
      findings.push({ surface: 'nic', severity: 'attention', title: '포트 속도 저하',
        detail: `${port} ${speed}Mb/s (지원 ${supported}Mb/s). 케이블과 스위치 포트 속도 확인` });
    }
    if (Number(crc ?? 0) > 0) {
      findings.push({ surface: 'nic', severity: 'attention', title: '포트 수신 오류', detail: `${port} CRC 오류 누적 ${crc}건. 케이블 확인` });
    }
  }
  return { findings, unread };
}

function parseGluster(text: string): Parsed {
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  const services = text.split('<node>').slice(1).map(node => ({
    name: /<hostname>([^<]*)</.exec(node)?.[1] ?? '', state: /<status>(\d)<\/status>/.exec(node)?.[1],
  }));
  const nfs = services.filter(service => service.name === 'NFS Server').map(service => service.state);
  // Sangfor runs its own repair, so the stock daemons are normally off.
  const bricks = services.filter(service => !/^(NFS Server|(Self-heal|Quota|Snapshot|Bitrot|Scrubber) Daemon)$/.test(service.name)).map(service => service.state);
  const offline = bricks.filter(state => state && state !== '1').length;
  if (!bricks.length || bricks.includes(undefined)) unread.push('브릭 상태');
  if (nfs.includes(undefined)) unread.push('NFS 서비스');
  if (nfs.some(state => state && state !== '1')) {
    findings.push({ surface: 'gluster', severity: 'action', title: '스토리지 NFS 서비스 중단', detail: `NFS 서비스 ${nfs.length}개 중 ${nfs.filter(state => state && state !== '1').length}개 중단. 기술지원 문의` });
  }
  if (offline) {
    findings.push({ surface: 'gluster', severity: 'action', title: '스토리지 브릭 중단', detail: `브릭 ${bricks.length}개 중 ${offline}개 중단. 기술지원 문의` });
  }
  const expected = /Number of Peers:\s*(\d+)/.exec(text)?.[1];
  const states = text.match(/^State:.*$/gm) ?? [];
  const lost = states.filter(state => !state.includes('Peer in Cluster (Connected)')).length;
  if (expected === undefined || states.length !== Number(expected)) unread.push('노드 연결');
  if (lost) {
    findings.push({ surface: 'gluster', severity: 'action', title: '스토리지 노드 연결 끊김', detail: `다른 노드 ${states.length}대 중 ${lost}대 끊김. 노드와 스토리지망 확인` });
  }
  return { findings, unread };
}

const PARSERS: Record<NodeSurface, (text: string) => Parsed> = {
  power: parsePower, memoryEcc: parseMemoryEcc, smart: parseSmart, nic: parseNic, gluster: parseGluster,
};

export function verdictOfNode(node: NodeHealth): 'action' | 'attention' | 'unknown' | 'clear' | 'not_checked' {
  if (node.outcome === 'not_checked') return 'not_checked';
  if (node.findings.some(finding => finding.severity === 'action')) return 'action';
  if (node.outcome === 'partial') return 'unknown';
  return node.findings.length ? 'attention' : 'clear';
}

export async function collectNode(
  reader: NodeReader, nodeId: string, surfaces: readonly NodeSurface[], now: Date,
): Promise<NodeHealth> {
  const state: Partial<Record<NodeSurface, SurfaceStatus>> = {};
  const findings: NodeFinding[] = [];
  for (const surface of surfaces) {
    try {
      const output = await reader.read(nodeId, surface);
      if (!output.startsWith(`CHECK:${surface}\n`)) {
        state[surface] = { status: 'failed', reason: '조회 실패' };
        continue;
      }
      const parsed = PARSERS[surface](output);
      findings.push(...parsed.findings);
      const unread = output.endsWith(`\nEND:${surface}\n`) ? parsed.unread : [...parsed.unread, '응답 끝부분'];
      state[surface] = unread.length ? { status: 'partial', reason: `${unread.join(', ')} 읽지 못함` } : { status: 'complete' };
    } catch { // no-excuse-ok: catch — a failed read is reported as not checked
      state[surface] = { status: 'failed', reason: '조회 실패' };
    }
  }
  const statuses = Object.values(state).map(value => value.status);
  const complete = statuses.length > 0 && statuses.every(status => status === 'complete');
  const nothing = !findings.length && !statuses.includes('complete');
  return { nodeId, checkedAt: now.toISOString(), surfaces: state, findings,
    outcome: complete ? 'checked' : nothing ? 'not_checked' : 'partial' };
}
