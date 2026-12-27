import { expect, it } from 'vitest';
import merged from './fixtures/hci-console/alerts-merged.json' with { type: 'json' };
import raw from './fixtures/hci-console/alerts-raw.json' with { type: 'json' };
import licenses from './fixtures/hci-console/licenses.json' with { type: 'json' };
import cluster from './fixtures/hci-console/cluster-status.json' with { type: 'json' };
import version from './fixtures/hci-console/version.json' with { type: 'json' };
import {
  collectHci, compareChecks, notChecked, parseDailyRecord, renderDailyReport, verdictOf,
  type DailyRecord, type DeviceCheck, type Reader,
} from '../packages/sangfor-daily-check/src/index.js';

const now = new Date('2026-12-27T17:10:00Z');
const device = { id: 'hci', name: 'Cluster A' };
const fixtures = {
  alertsMerged: merged.data, alertsRaw: raw.data, licenses: licenses.data,
  clusterStatus: cluster.data, version: version.data,
};
const rows = merged.data.data;
const empty = { total: 0, data: [] };
const quiet = { alertsMerged: empty, alertsRaw: empty, licenses: { anet: { end_time: 0 } } };

// Like the device: a start inside a page returns that page from its beginning.
function servedPage<T>(rows: T[], { start, limit }: { start: number; limit: number }): T[] {
  const from = Math.floor(start / limit) * limit;
  return rows.slice(from, from + limit);
}

function collect(overrides: Partial<Record<keyof typeof fixtures, unknown>> = {}, at = now) {
  const data = { ...fixtures, ...overrides };
  const reader: Reader = {
    passwordRemainDays: 42,
    async read(surface, page) {
      const response = data[surface];
      if (response instanceof Error) throw response;
      if (page && response && typeof response === 'object' && 'data' in response && Array.isArray(response.data))
        return { ...response, data: servedPage(response.data, page) };
      return response;
    },
  };
  return collectHci(reader, device, at, 'Asia/Seoul');
}

function record(d: DeviceCheck): DailyRecord {
  return { schema: 'sangfor.daily-check.v1', site: 'Lab', startedAt: d.checkedAt, devices: [d] };
}
function report(d: DeviceCheck) {
  return renderDailyReport(record(d), new Map(), { timeZone: 'Asia/Seoul' });
}

it('collapses the 17 merged rows to 12 logical objects and finds all nodes in raw history', async () => {
  const d = await collect();
  const nodes = ['192.0.2.2', '192.0.2.3', '192.0.2.4'];
  expect(d.alerts.map(a => a.alertType).sort()).toEqual([
    'auto_negotiation_rate', 'nfv_key_state', 'nfv_key_state', 'nfv_key_state', 'nfv_key_state',
    'service_expire', 'sn_expire', 'storage_offline', 'storage_state', 'stretch_nic',
    'subhealth_one_power_remaining', 'third_party_key_state',
  ]);
  expect(d.alerts.find(a => a.alertType === 'auto_negotiation_rate')).toMatchObject({
    nodes, objects: ['eth0', 'eth0.100', 'eth0.200', 'eth1'], occurrences24h: 12, severity: 'critical',
  });
  expect(d.alerts.find(a => a.alertType === 'subhealth_one_power_remaining')).toMatchObject({
    nodes, occurrences24h: 6, severity: 'warning',
  });
  expect(d.alerts.filter(a => a.alertType === 'nfv_key_state').flatMap(a => a.objects).sort())
    .toEqual(['AD', 'IAM', 'NGAF', 'SSL']);
  expect(d.alerts.find(a => a.alertType === 'storage_offline')?.nodes).toEqual(nodes.slice(1));
  for (const node of nodes) expect(report(d)).toContain(node);
});

it('counts the second page once per event but excludes events older than one day', async () => {
  const event = (id: number) => ({ ...raw.data.data[0], id });
  const data = [...Array.from({ length: 1001 }, (_, i) => event(i)), { ...event(9999), start: 1 }];
  const d = await collect({ alertsRaw: { total: data.length, data } });
  expect(d.alerts.find(a => a.alertType === 'subhealth_one_power_remaining')?.occurrences24h).toBe(1001);
});

it('withholds counts on page cap rather than reporting truncated totals', async () => {
  const data = Array.from({ length: 20001 }, () => raw.data.data[0]);
  const d = await collect({ alertsRaw: { total: data.length, data } });
  expect(d.surfaces.alertTargets.status).toBe('partial');
  expect(d.alerts.find(a => a.alertType === 'subhealth_one_power_remaining')?.occurrences24h).toBeNull();
});

it('preserves device and computed license days independently in the record and table', async () => {
  const d = await collect();
  expect(d.licenses.map(l => l.name).sort()).toEqual(['AD', 'IAM', 'NGAF', 'SSL', 'aNET', 'aSEC', 'aSV',
    expect.any(String)]);
  expect(d.licenses.find(l => l.name === 'aNET')).toMatchObject({
    expiresOn: '2026-12-30', daysLeft: 2, deviceRemainDays: 24, // 2026-12-29T15:59:59Z on the site calendar
  });
  expect(d.licenses.find(l => l.deviceRemainDays === 23)?.expiresOn).toBe('2026-12-29');
  expect(d.licenses.filter(l => l.expiresOn === '2026-12-30')).toHaveLength(6);
  expect(d.licenses.find(l => l.name === 'aSV')).toMatchObject({ expiresOn: null, deviceRemainDays: 24 });
  const row = report(d).split('</tr>').find(s => s.includes('aNET') && s.includes('<td>'));
  expect(row).toMatch(/>2</);
  expect(row).toMatch(/>24\b/);
});

it('treats zero, epoch placeholders and never-expired flags as no expiry', async () => {
  const d = await collect({ ...quiet, licenses: {
    agpu: { end_time: 0 }, asan: { end_time: 1798559999, never_expired: 1 }, asv: { date: '1970-01-01', last_days: -1 },
  } });
  expect(d.licenses).toEqual([{ name: 'aSAN', expiresOn: null, daysLeft: null, deviceRemainDays: null }]);
  expect(verdictOf(d)).toBe('clear');
  expect(report(d)).toContain('점검한 범위에서 이상 없음');
});

it('keeps cluster data but cannot return clear when the license read fails', async () => {
  const d = await collect({ ...quiet, licenses: new Error('offline') });
  expect(d.cluster).toMatchObject({ nodes: 3, vms: 7, runningVms: 4, offlineNodes: 0 });
  expect(d.version).toBe('6.11.1_R1');
  expect(d.surfaces.licenses.status).toBe('failed');
  expect(verdictOf(d)).toBe('unknown');
});

it.each([
  { alertsMerged: new Error('offline') },
  { alertsMerged: { total: 1, data: [] } },
])('does not infer recovery or accept an incomplete baseline for %j', async fault => {
  const prev = await collect();
  const cur = await collect({ ...quiet, ...fault });
  expect(compareChecks(prev, cur).resolved).toEqual([]);
  expect(compareChecks(cur, prev).baseline).toBe('none');
  expect(verdictOf(cur)).toBe('unknown');
});

it('still compares the open list when only the target history is unreadable', async () => {
  const cur = await collect({ ...quiet, alertsRaw: new Error('offline') });
  expect(cur.surfaces.alertTargets.status).toBe('partial');
  expect(compareChecks(await collect(), cur).resolved).toHaveLength(12);
  expect(verdictOf(cur)).toBe('unknown');
});

it('does not call the open list complete when rows shift between pages', async () => {
  const all = Array.from({ length: 1250 }, (_, i) => ({ ...rows[0], id: i, alert_type: `kind_${i}` }));
  const reader: Reader = {
    passwordRemainDays: 42,
    async read(surface, page) {
      if (surface !== 'alertsMerged' || !page) return { ...fixtures, alertsRaw: empty }[surface];
      const current = page.start === 0 ? all : all.slice(5); // five earlier alerts were handled in the console meanwhile
      return { total: current.length, data: servedPage(current, page) };
    },
  };
  const d = await collectHci(reader, device, now, 'Asia/Seoul');
  expect(d.surfaces.alerts.status).toBe('partial');
  expect(compareChecks(await collect(), d).resolved).toEqual([]);
});

it('does not call a list complete when it repeats one row in place of another', async () => {
  const d = await collect({ ...quiet, alertsMerged: { total: 2, data: [rows[0], rows[0]] } });
  expect(d.surfaces.alerts.status).toBe('partial');
  expect(compareChecks(await collect(), d).resolved).toEqual([]);
});

it('accepts a repeated history row when a new alert arrived between pages', async () => {
  const old = Array.from({ length: 1500 }, (_, i) => ({ ...raw.data.data[0], id: i }));
  const grown = [{ ...raw.data.data[0], id: 9999 }, ...old];
  const reader: Reader = {
    passwordRemainDays: 42,
    async read(surface, page) {
      if (surface !== 'alertsRaw' || !page) return fixtures[surface];
      const current = page.start === 0 ? old : grown;
      return { total: current.length, data: servedPage(current, page) };
    },
  };
  expect((await collectHci(reader, device, now, 'Asia/Seoul')).surfaces.alertTargets.status).toBe('complete');
});

it('removes a serial that the device repeats in alert text', async () => {
  const serial = 'S3Z8NX0K512345';
  const row = { ...rows[0], alert_type: 'disk_fault', object_id: serial, target: `Disk ${serial}`, type: `Fault ${serial}`,
    description: `Disk ${serial} (backup 9QK7TT2X881034) failed in VirtualDatastore1 on 192.0.2.3` };
  const d = await collect({ alertsMerged: { total: 1, data: [row] }, alertsRaw: empty });
  for (const output of [JSON.stringify(record(d)), report(d)]) {
    for (const id of [serial, '9QK7TT2X881034']) expect(output).not.toContain(id);
    expect(output).toContain('VirtualDatastore1');
    expect(output).toContain('192.0.2.3');
  }
});

it('keeps naming a node whose once-a-day alert just left the 24 hour count', async () => {
  const seconds = now.getTime() / 1000;
  const event = (id: number, node: string, hoursAgo: number) => ({
    ...rows[0], id, target: `The node (${node}) interface (eth0)`, description: '', start: seconds - hoursAgo * 3600,
  });
  const d = await collect({
    alertsMerged: { total: 1, data: [event(1, '192.0.2.4', 1)] },
    alertsRaw: { total: 3, data: [event(1, '192.0.2.4', 1), event(2, '192.0.2.2', 25), event(3, '192.0.2.3', 49)] },
  });
  expect(d.alerts[0]).toMatchObject({ nodes: ['192.0.2.2', '192.0.2.4'], occurrences24h: 1 });
});

it('names the affected node, not the node that reported the alert', async () => {
  const row = { ...rows[4], description: "The node (192.0.2.3)'s datastore was disconnected.", user: 'admin (192.0.2.4)' };
  const d = await collect({ alertsMerged: { total: 1, data: [row] }, alertsRaw: empty });
  expect(d.alerts[0].nodes).toEqual(['192.0.2.3']);
});

it('skips inactive components and includes every dated one', async () => {
  const d = await collect({ licenses: {
    cdp: { activated: 1, end_time: 1798559999 }, adesk: { date: '2026-12-31 00:07:25', last_days: 8 },
    newthing: { end_time: 1798559999 }, agpu: { activated: 0, end_time: 0 }, vkey_global: { clusterid: 'x' }, use_vad: 'ok',
  } });
  expect(d.licenses.map(l => l.name).sort()).toEqual(['CDP', 'aDesk', 'newthing']);
  expect(verdictOf(await collect({ ...quiet, licenses: { adesk: { last_days: 8 } } }))).toBe('action');
});

it('warns before the check account password expires', async () => {
  const d = await collect(quiet);
  expect(report({ ...d, passwordRemainDays: 14 })).toContain('14일 뒤 만료');
  expect(report({ ...d, passwordRemainDays: 15 })).not.toContain('뒤 만료');
});

it('distinguishes new, continuing and resolved objects despite a changed latest node and count', async () => {
  const before = await collect({ alertsMerged: { total: 2, data: [rows[0], rows[4]] }, alertsRaw: empty },
    new Date('2026-12-26T17:10:00Z'));
  const after = await collect({ alertsMerged: { total: 2, data: [
    { ...rows[3], target: '192.0.2.2', count: 98, start: 1798391000 }, rows[5],
  ] }, alertsRaw: empty });
  const prior = parseDailyRecord(record(before)).devices[0];
  const current = parseDailyRecord(record(after)).devices[0];
  expect(compareChecks(prior, current)).toEqual({
    baseline: 'compared', added: [current.alerts[1].key], continuing: [prior.alerts[0].key],
    resolved: [prior.alerts[1].key],
  });
});

it('preserves unfamiliar alert text while escaping device markup', async () => {
  const row = { ...rows[0], alert_type: 'unmapped_kind', description: 'Diagnostic <script>probe()</script>' };
  const d = await collect({ alertsMerged: { total: 1, data: [row] } });
  const html = report({ ...d, name: '<script>device</script>' });
  expect(html).toContain('unmapped_kind');
  expect(html).toContain('Diagnostic &lt;script&gt;probe()&lt;/script&gt;');
  expect(html).toContain('&lt;script&gt;device&lt;/script&gt;');
  expect(html).not.toContain('<script>');
});

it('excludes serial data before serialization and rejects extra persisted fields', async () => {
  const d = await collect();
  expect(JSON.stringify(record(d))).not.toContain('FIXTURE-SERIAL-MUST-NOT-LEAK');
  expect(report(d)).not.toContain('FIXTURE-SERIAL-MUST-NOT-LEAK');
  for (const id of ['SUSFIXTURE', '36000000000000001', '00000001_vs_vol_rep3']) expect(JSON.stringify(record(d))).not.toContain(id);
  expect(() => parseDailyRecord(record({ ...d, cluster: Object.assign({}, d.cluster, { sn: licenses.data.sn }) })))
    .toThrow();
});

it('prioritizes a known action over incomplete evidence, but not over a missed check', async () => {
  const d = await collect({ ...quiet, licenses: licenses.data, version: new Error('offline') });
  expect(d.outcome).toBe('partial');
  expect(verdictOf(d)).toBe('action');
  expect(verdictOf(notChecked(device, 'TIMEOUT', now))).toBe('not_checked');
});
