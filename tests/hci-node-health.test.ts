import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  collectNode, notChecked, parseDailyRecord, renderDailyReport, verdictOf, verdictOfNode, type NodeHealth, type NodeSurface,
} from '../packages/sangfor-daily-check/src/index.js';

const now = new Date('2026-12-30T07:00:00Z');
const ALL: NodeSurface[] = ['power', 'memoryEcc', 'smart', 'nic', 'gluster'];
const lab = Object.fromEntries(ALL.map(surface =>
  [surface, readFileSync(join(import.meta.dirname, 'fixtures/hci-node-health', `${surface}.txt`), 'utf8')])) as Record<NodeSurface, string>;
const healthy: Record<NodeSurface, string> = {
  power: 'CHECK:power\nPower Overload       : false\nMain Power Fault     : false\nPower Control Fault  : false\nDrive Fault          : false\nCooling/Fan Fault    : false\nPS1 Status | C8h | ok | 10.88 | Presence detected\nPS2 Status | C9h | ok | 10.87 | Presence detected\nEND:power\n',
  memoryEcc: 'CHECK:memoryEcc\nEntries          : 12\nOverflow         : false\nEND:memoryEcc\n',
  smart: 'CHECK:smart\n== nvme0n1\nSMART overall-health self-assessment test result: PASSED\nCritical Warning: 0x00\nPercentage Used: 1%\nMedia and Data Integrity Errors: 0\n== sda\nSMART Health Status: OK\nEND:smart\n',
  nic: 'CHECK:nic\n== eth0\n10000baseSR/Full\nSpeed: 10000Mb/s\nLink detected: yes\ncrc=0.\nEND:nic\n',
  gluster: 'CHECK:gluster\nNumber of Peers: 1\nState: Peer in Cluster (Connected)\n<node>\n<hostname>a</hostname>\n<path>/a</path>\n<status>1</status>\n</node>\n<node>\n<hostname>Self-heal Daemon</hostname>\n<path>localhost</path>\n<status>0</status>\n</node>\nEND:gluster\n',
};
const check = (output: Partial<Record<NodeSurface, string>>, surfaces = Object.keys(output) as NodeSurface[]) =>
  collectNode({ read: async (_node, surface) => output[surface] ?? Promise.reject(new Error('down')) }, 'node-a', surfaces, now);
const report = (node: NodeHealth) => renderDailyReport(parseDailyRecord({ schema: 'sangfor.daily-check.v1', site: 'lab',
  startedAt: now.toISOString(), devices: [{ ...notChecked({ id: 'hci', name: 'HCI' }, 'UNREACHABLE', now), nodes: [node] }] }),
new Map(), { timeZone: 'Asia/Seoul' });

it('reports every fault in the recorded lab output, including the last port', async () => {
  const node = await check(lab);
  expect(node.outcome).toBe('checked');
  expect(node.findings.map(f => `${f.surface} ${f.severity} ${f.detail.split(/[ 에]/)[0]}`)).toEqual([
    'power action PS1', 'memoryEcc attention DIMMC1', 'memoryEcc attention DIMMI1',
    'smart action nvme1n1', 'nic attention eth0', 'nic attention eth1',
  ]);
  expect(node.findings.find(f => f.detail.startsWith('eth0'))?.detail).toContain('100Mb/s (지원 10000Mb/s)');
});

it('is clear only when every surface was read and shows no fault', async () => {
  const node = await check(healthy);
  expect([node.outcome, verdictOfNode(node), node.findings]).toEqual(['checked', 'clear', []]);
});

it.each(ALL)('never calls %s healthy when the answer is cut off at any point', async surface => {
  for (let length = 0; length < healthy[surface].length; length += 1) {
    const node = await check({ ...healthy, [surface]: healthy[surface].slice(0, length) });
    expect([length, node.surfaces[surface]?.status]).not.toEqual([length, 'complete']);
  }
});

it.each(ALL)('does not call %s healthy when the tool behind it printed nothing', async surface => {
  const node = await check({ ...healthy, [surface]: `CHECK:${surface}\nEND:${surface}\n` });
  expect(node.surfaces[surface]?.status).toBe('partial');
  expect(verdictOfNode(node)).toBe('unknown');
  expect(report(node)).toContain('읽지 못함</p>');
});

it.each([
  ['a disk with no result', 'smart', 'END:', '== nvme9n1\nEND:', 'nvme9n1'],
  ['a disk with no wear value', 'smart', 'Percentage Used: 1%\n', '', 'nvme0n1'],
  ['a port ethtool cannot read', 'nic', 'END:', '== eth9\ncrc=0.\nEND:', 'eth9'],
  ['a port with no supported speed', 'nic', '10000baseSR/Full\n', '', 'eth0'],
  ['a power module with no reading', 'power', 'ok | 10.87 | Presence detected', 'ns | 10.87 | No Reading', 'PS2'],
  ['a power row that is not a sensor row', 'power', 'PS2 Status | C9h | ok | 10.87 | Presence detected', 'PS2 Status', '해석할 수 없는 전원 항목'],
  ['an event log that overflowed', 'memoryEcc', ': false', ': true', '하드웨어 이벤트 기록 전체'],
  ['an unknown main power state', 'power', 'Main Power Fault     : false', 'Main Power Fault     : unknown', '주 전원 장애'],
  ['a missing overload flag', 'power', 'Power Overload       : false\n', '', '전원 과부하'],
  ['a brick with no state', 'gluster', '<status>1</status>\n', '', '브릭 상태'],
] as const)('names %s as unread', async (_name, surface, from, to, unread) => {
  const node = await check({ ...healthy, [surface]: healthy[surface].replace(from, to) });
  expect(node.surfaces[surface]).toEqual({ status: 'partial', reason: `${unread} 읽지 못함` });
  expect(verdictOfNode(node)).not.toBe('clear');
});

it('marks dropped reads not checked', async () => {
  const node = await check({ power: '' }, ALL);
  expect([node.outcome, verdictOfNode(node)]).toEqual(['not_checked', 'not_checked']);
  expect(report(node)).not.toContain('이상 없음');
});

it.each([
  ['a stopped brick', 'gluster', '<status>1</status>', '<status>0</status>', '스토리지 브릭 중단'],
  ['a stopped brick on a relative path', 'gluster', '<path>/a</path>\n<status>1', '<path>a</path>\n<status>0', '스토리지 브릭 중단'],
  ['a single reported power module', 'power', 'PS2 Status | C9h | ok | 10.87 | Presence detected\n', '', '전원 모듈 하나만 보임'],
  ['a power overload', 'power', 'Overload       : false', 'Overload       : true', '서버 전원 과부하'],
  ['a power control fault', 'power', 'Control Fault  : false', 'Control Fault  : true', '서버 전원 제어 장애'],
  ['a cooling fault', 'power', 'Fan Fault    : false', 'Fan Fault    : true', '서버 냉각 장애'],
  ['a stopped NFS service', 'gluster', '<hostname>Self-heal Daemon<', '<hostname>NFS Server<', '스토리지 NFS 서비스 중단'],
  ['a rejected peer', 'gluster', 'Peer in Cluster', 'Peer Rejected', '스토리지 노드 연결 끊김'],
  ['a lost peer', 'gluster', '(Connected)', '(Disconnected)', '스토리지 노드 연결 끊김'],
  ['CRC errors', 'nic', 'crc=0', 'crc=9', '포트 수신 오류'],
  ['a fibre port below its speed', 'nic', 'Speed: 10000', 'Speed: 1000', '포트 속도 저하'],
  ['a port without link', 'nic', 'detected: yes', 'detected: no', '포트 연결 끊김'],
  ['media errors on a passing disk', 'smart', 'Errors: 0', 'Errors: 1,204', '디스크 읽기 오류'],
  ['a failed SAS disk', 'smart', 'Status: OK', 'Status: FAILURE', '디스크 자체 진단 실패'],
  ['uncorrectable memory errors', 'memoryEcc', 'END:', '1 | Memory | Uncorrectable ECC | Asserted\nEND:', '메모리 정정 불가 오류(ECC)'],
  ['a power module delivering nothing', 'power', 'END:', 'PS1 Input Power | D1h | ok | 10.1 | 0 Watts\nEND:', '전원 모듈 출력 없음'],
  ['a worn disk', 'smart', 'Used: 1%', 'Used: 100%', '디스크 수명 또는 경고'],
  ['a failed PSU', 'power', 'Presence detected', 'Presence detected, Failure detected', '전원 모듈 고장'],
] as const)('finds %s', async (_name, surface, from, to, title) => {
  const node = await check({ ...healthy, [surface]: healthy[surface].replace(from, to) });
  expect(node.findings.map(f => f.title)).toEqual([title]);
});

it('lists a node fault as urgent work even when the console could not be read', async () => {
  const node = await check({ ...healthy, smart: lab.smart.replaceAll('nvme1n1', '<img>') });
  const device = { ...notChecked({ id: 'hci', name: 'HCI' }, 'UNREACHABLE', now), nodes: [node] };
  expect(verdictOf(device)).toBe('action');
  const html = report(node);
  expect(html).toContain('<strong>디스크 자체 진단 실패</strong><p>node-a · &lt;img&gt;');
  expect(html).not.toContain('<img>');
  expect(html).toContain('장비에 연결할 수 없음');
});
