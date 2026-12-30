// Node hardware and storage health the HCI web console does not show, parsed from
// read-only SSH output. The transport is injected; this module never runs a command.
import type { NodeFinding, NodeHealth, NodeSurface, SurfaceStatus } from './model.js';

// The only commands a reader may run: read-only constants, no caller input.
// `gluster` is cluster-wide, so read it from one node. `volume heal info` is left out:
// it attaches a client to the storage shared memory and fails on the data bricks.
export const NODE_READ_COMMANDS: Readonly<Record<NodeSurface, string>> = {
  power: 'echo CHECK:power; ipmitool sdr type "Power Supply"; ipmitool chassis status | grep -i "Main Power Fault"',
  memoryEcc: 'echo CHECK:memoryEcc; ipmitool sel info | grep "^Entries"; ipmitool sel elist | grep -i "Correctable ECC"',
  smart: 'echo CHECK:smart; for d in $(lsblk -dno NAME,TYPE | awk \'$2=="disk"{print $1}\'); do echo "== $d"; smartctl -H -A /dev/$d 2>&1 | grep -iE "overall-health|Health Status|Critical Warning|Percentage Used"; done',
  nic: 'echo CHECK:nic; for i in $(ls /sys/class/net | grep -E \'^eth[0-9]+$\'); do echo "== $i"; ethtool $i 2>/dev/null | grep -iE "Speed:|Link detected|baseT/Full"; echo "crc=$(cat /sys/class/net/$i/statistics/rx_crc_errors)"; done',
  gluster: 'echo CHECK:gluster; C=$(nerdctl -n k8s.io ps --format \'{{.Names}}\' | grep glusterd | head -1); G="nerdctl -n k8s.io exec $C /sf/vs/glusterfs/sbin/gluster"; $G volume status --xml | grep -E "<(path|status)>"; echo ==PEER; $G peer status | grep -E "Number of Peers|^State:"',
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

function parsePower(text: string): Parsed {
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  const modules = text.split('\n').map(line => line.split('|').map(cell => cell.trim()))
    .filter(cells => cells.length >= 5 && /^PSU?\d+ Status$/i.test(cells[0]));
  if (!modules.length) unread.push('전원 모듈');
  for (const cells of modules) {
    const name = cells[0].split(' ')[0];
    if (/AC lost/i.test(cells[4])) {
      findings.push({ surface: 'power', severity: 'action', title: '전원 모듈 입력 없음',
        detail: `${name}에 AC 입력 없음. 현장에서 전원 케이블과 PDU 확인` });
    } else if (/Failure detected/i.test(cells[4])) {
      findings.push({ surface: 'power', severity: 'action', title: '전원 모듈 고장', detail: `${name} 고장 감지. 모듈 교체 검토` });
    }
  }
  const fault = /Main Power Fault\s*:\s*(\w+)/i.exec(text)?.[1];
  if (!fault) unread.push('주 전원 상태');
  else if (fault.toLowerCase() === 'true') {
    findings.push({ surface: 'power', severity: 'action', title: '주 전원 장애', detail: '서버가 주 전원 장애를 보고함' });
  }
  return { findings, unread };
}

function parseMemoryEcc(text: string): Parsed {
  const counts = new Map<string, number>();
  for (const [, dimm] of text.matchAll(/Correctable ECC \(@(DIMM\w+)/gi)) counts.set(dimm, (counts.get(dimm) ?? 0) + 1);
  return {
    findings: [...counts].map(([dimm, count]) => ({ surface: 'memoryEcc', severity: 'attention', title: '메모리 정정 오류(ECC)',
      detail: `${dimm} 누적 ${count}건. 계속 늘면 해당 메모리 교체` })),
    unread: /^Entries\s*:\s*\d+/m.test(text) ? [] : ['하드웨어 이벤트 기록'],
  };
}

function parseSmart(text: string): Parsed {
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  const disks = sections(text);
  if (!disks.length) unread.push('디스크 목록');
  for (const [disk, body] of disks) {
    const health = /(?:overall-health[^:]*|Health Status):\s*(\w+)/i.exec(body)?.[1]?.toUpperCase();
    const used = Number(/Percentage Used:\s*(\d+)/i.exec(body)?.[1] ?? 0);
    const warning = /Critical Warning:\s*0x0*[1-9a-f]/i.test(body);
    if (!health) unread.push(disk);
    if (health && health !== 'PASSED' && health !== 'OK') {
      findings.push({ surface: 'smart', severity: 'action', title: '디스크 자체 진단 실패',
        detail: `${disk} 수명 ${used}% 사용. 사용 중이면 데이터를 옮긴 뒤 교체하고, 새 저장소로 재사용 금지` });
    } else if (warning || used >= 100) {
      findings.push({ surface: 'smart', severity: 'action', title: '디스크 수명 또는 경고', detail: `${disk} 수명 ${used}% 사용. 교체 검토` });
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
    const link = /Link detected:\s*(yes|no)/i.exec(body)?.[1]?.toLowerCase();
    // ethtool only: /sys/class/net/eth0/speed reads a false 10 on these nodes.
    const speed = Number(/Speed:\s*(\d+)Mb\/s/i.exec(body)?.[1] ?? 0);
    const supported = Math.max(0, ...[...body.matchAll(/(\d+)baseT\/Full/gi)].map(match => Number(match[1])));
    const crc = /crc=(\d+)/.exec(body)?.[1];
    if (!link || !crc || (link === 'yes' && !speed)) unread.push(port);
    if (link === 'yes' && speed && speed < supported) {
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
  const [status = '', peers = ''] = text.split(/^==PEER$/m);
  const findings: NodeFinding[] = [];
  const unread: string[] = [];
  // Self-heal daemon rows share this XML shape but have no absolute path.
  const bricks = [...status.matchAll(/<path>\/[^<]*<\/path>\s*<status>(\d)<\/status>/g)].map(match => match[1]);
  const offline = bricks.filter(state => state !== '1').length;
  if (!bricks.length) unread.push('브릭 상태');
  if (offline) {
    findings.push({ surface: 'gluster', severity: 'action', title: '스토리지 브릭 중단', detail: `브릭 ${bricks.length}개 중 ${offline}개 중단. 기술지원 문의` });
  }
  const expected = /Number of Peers:\s*(\d+)/.exec(peers)?.[1];
  const states = peers.match(/^State:.*$/gm) ?? [];
  const lost = states.filter(state => !state.includes('(Connected)')).length;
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
      state[surface] = parsed.unread.length
        ? { status: 'partial', reason: `${parsed.unread.join(', ')} 읽지 못함` } : { status: 'complete' };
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
