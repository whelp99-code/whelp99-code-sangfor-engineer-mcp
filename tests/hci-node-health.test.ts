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
  power: 'CHECK:power\nPS1 Status | C8h | ok | 10.88 | Presence detected\nPS2 Status | C9h | ok | 10.87 | Presence detected\nMain Power Fault     : false\n',
  memoryEcc: 'CHECK:memoryEcc\nEntries          : 12\n',
  smart: 'CHECK:smart\n== nvme0n1\nSMART overall-health self-assessment test result: PASSED\nCritical Warning: 0x00\nPercentage Used: 1%\n',
  nic: 'CHECK:nic\n== eth0\n10000baseT/Full\nSpeed: 10000Mb/s\nLink detected: yes\ncrc=0\n',
  gluster: 'CHECK:gluster\n<path>/a</path>\n<status>1</status>\n<path>localhost</path>\n<status>0</status>\n==PEER\nNumber of Peers: 1\nState: Peer in Cluster (Connected)\n',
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

it.each(ALL)('does not call %s healthy when the tool behind it printed nothing', async surface => {
  const node = await check({ ...healthy, [surface]: `CHECK:${surface}\n` });
  expect(node.surfaces[surface]?.status).toBe('partial');
  expect(verdictOfNode(node)).toBe('unknown');
  expect(report(node)).toContain('읽지 못함</p>');
});

it.each([
  ['smart', '== nvme9n1\n', 'nvme9n1'], ['nic', '== eth9\ncrc=0\n', 'eth9'],
] as const)('names the one %s device that could not be read', async (surface, extra, device) => {
  const node = await check({ ...healthy, [surface]: healthy[surface] + extra });
  expect(node.surfaces[surface]).toEqual({ status: 'partial', reason: `${device} 읽지 못함` });
});

it('marks dropped reads not checked', async () => {
  const node = await check({ power: '' }, ALL);
  expect([node.outcome, verdictOfNode(node)]).toEqual(['not_checked', 'not_checked']);
  expect(report(node)).not.toContain('이상 없음');
});

it.each([
  ['a stopped brick', 'gluster', '<status>1</status>', '<status>0</status>', '스토리지 브릭 중단'],
  ['a lost peer', 'gluster', '(Connected)', '(Disconnected)', '스토리지 노드 연결 끊김'],
  ['CRC errors', 'nic', 'crc=0', 'crc=9', '포트 수신 오류'],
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
