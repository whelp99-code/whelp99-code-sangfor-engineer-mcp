import { z } from 'zod';
import { reason, type AlertItem, type Reader, type SurfaceStatus } from './model.js';

const row = z.object({
  id: z.number().int(), alert_type: z.string().min(1), type: z.string().min(1), object_id: z.string(),
  target: z.string(), description: z.string(),
  urgent_type: z.union([z.literal(0), z.literal(1), z.enum(['0', '1'])]).transform(Number),
  start: z.number().int().nonnegative().max(253402300799),
  count: z.number().int().nonnegative().nullish(),
});
type Row = z.infer<typeof row>;
const page = z.object({ total: z.number().int().nonnegative(), data: z.array(z.unknown()) });
type ReadRows = { readonly rows: Row[]; readonly status: SurfaceStatus };

async function pages(reader: Reader, surface: 'alertsMerged' | 'alertsRaw', cutoff: number): Promise<ReadRows> {
  const found = new Map<number, Row>(); // offset paging repeats rows when new alerts arrive mid-read
  const limit = 200;
  let start = 0;
  let invalid = false;
  try {
    for (let i = 0; i < 20; i++) {
      const { data, total } = page.parse(await reader.read(surface, { start, limit }));
      let past = false;
      for (const value of data) {
        const result = row.safeParse(value);
        if (!result.success) {
          invalid = true;
          continue;
        }
        if (surface === 'alertsRaw' && result.data.start < cutoff) past = true;
        else found.set(result.data.id, result.data);
      }
      start += data.length;
      if (past || start >= total) {
        return { rows: [...found.values()], status: invalid || start > total
          ? { status: 'partial', reason: 'SCHEMA_CHANGED' } : { status: 'complete' } };
      }
      if (!data.length) return { rows: [...found.values()], status: { status: 'partial', reason: '페이지 누락' } };
    }
    return { rows: [...found.values()], status: { status: 'partial', reason: '20페이지 한도' } };
  } catch (error) { // no-excuse-ok: catch — isolate the injected reader at each surface
    const status = surface === 'alertsRaw' || found.size ? 'partial' : 'failed';
    return { rows: [...found.values()], status: { status, reason: reason(error) } };
  }
}

const PER_CLUSTER = ['auto_negotiation_rate', 'subhealth_one_power_remaining', 'sn_expire'];
const PER_TARGET = ['service_expire', 'nfv_key_state', 'third_party_key_state']; // object_id is a service serial

function keyOf(r: Row): string {
  if (PER_CLUSTER.includes(r.alert_type)) return r.alert_type;
  return JSON.stringify([r.alert_type, PER_TARGET.includes(r.alert_type) ? r.target : r.object_id || r.target]);
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

function summarize(open: Row[], recent: Row[], dayStart: number, complete: boolean): AlertItem {
  const all = [...open, ...recent];
  const latest = all.reduce((a, b) => a.start >= b.start ? a : b);
  const nodes = unique(all.flatMap(r =>
    `${r.target} ${r.description}`.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []));
  const objects = unique(all.map(r => r.alert_type === 'auto_negotiation_rate'
    ? r.object_id : r.target || r.object_id));
  return {
    key: keyOf(latest), alertType: latest.alert_type, title: latest.type,
    severity: open.some(r => r.urgent_type === 1) ? 'critical' : 'warning',
    objects, nodes, description: latest.description, lastSeenAt: new Date(latest.start * 1000).toISOString(),
    occurrences24h: complete ? recent.filter(r => r.start >= dayStart).length : null,
    count: open.some(r => r.count == null) ? null : open.reduce((n, r) => n + (r.count ?? 0), 0),
  };
}

function group(rows: Row[]): Map<string, Row[]> {
  const result = new Map<string, Row[]>();
  for (const r of rows) {
    const key = keyOf(r);
    const bucket = result.get(key);
    if (bucket) bucket.push(r);
    else result.set(key, [r]);
  }
  return result;
}

export async function readAlerts(reader: Reader, now: Date) {
  const end = now.getTime() / 1000;
  // Some alerts fire once a day per node, so a 24 hour history would drop nodes at its edge.
  const historyStart = end - 2 * 86400;
  const merged = await pages(reader, 'alertsMerged', historyStart);
  const raw = await pages(reader, 'alertsRaw', historyStart);
  const targets = group(raw.rows.filter(r => r.start <= end));
  const alerts = [...group(merged.rows)].map(([key, rows]) =>
    summarize(rows, targets.get(key) ?? [], end - 86400, raw.status.status === 'complete'));
  return { alerts, surfaces: { alerts: merged.status, alertTargets: raw.status } };
}
