import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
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
  const found = new Map<number, Row>();
  const seen = new Set<number>();
  const limit = 1000; // the console serves whole pages only: a start inside a page returns that page again
  // Alerts handled between two requests shift later rows unseen, so only a single response proves the open list.
  const maxPages = surface === 'alertsMerged' ? 1 : 20;
  let firstTotal: number | undefined;
  let invalid = false;
  const partial = (reason: string): ReadRows => ({ rows: [...found.values()], status: { status: 'partial', reason } });
  try {
    for (let start = 0; start < maxPages * limit; start += limit) {
      const { data, total } = page.parse(await reader.read(surface, { start, limit }));
      firstTotal ??= total;
      if (total !== firstTotal) return partial('읽는 중 알림 목록이 바뀜');
      let past = false;
      for (const value of data) {
        const result = row.safeParse(value);
        if (!result.success) {
          invalid = true;
          continue;
        }
        if (seen.has(result.data.id)) return partial('알림 목록에 중복된 행이 있음');
        seen.add(result.data.id);
        if (surface === 'alertsRaw' && result.data.start < cutoff) past = true;
        else found.set(result.data.id, result.data);
      }
      if (past || start + data.length >= total) {
        return invalid ? partial('SCHEMA_CHANGED') : { rows: [...found.values()], status: { status: 'complete' } };
      }
      if (data.length < limit) return partial('페이지 누락');
    }
    return partial(`${limit}건씩 ${maxPages}번 읽어도 끝나지 않음`);
  } catch (error) { // no-excuse-ok: catch — isolate the injected reader at each surface
    if (surface === 'alertsRaw' || found.size) return partial(reason(error));
    return { rows: [], status: { status: 'failed', reason: reason(error) } };
  }
}

const PER_CLUSTER = ['auto_negotiation_rate', 'subhealth_one_power_remaining', 'sn_expire'];

function keyOf(r: Row): string {
  if (PER_CLUSTER.includes(r.alert_type)) return r.alert_type;
  // object_id can be a disk or service serial, so only a fingerprint is kept.
  const id = createHash('sha256').update(r.object_id || r.target).digest('hex').slice(0, 12);
  return `${r.alert_type}:${id}`;
}

// Alert types whose object_id is a display name. For every other type it may be a disk or service serial.
const NAMED = ['auto_negotiation_rate', 'stretch_nic', 'nfv_key_state', 'third_party_key_state'];

function withoutSerials(text: string, r: Row): string {
  let safe = text;
  if (r.object_id && !NAMED.includes(r.alert_type) && !isIPv4(r.object_id)) {
    const id = r.object_id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A short id such as "7" is matched as a whole word, or it would damage unrelated text.
    safe = text.replace(new RegExp(r.object_id.length < 6 ? `(?<![\\w.])${id}(?![\\w.])` : id, 'gi'), '[식별자]');
  }
  return safe.replace(/[A-Za-z0-9_-]{10,}/g, word =>
    ((word.match(/\d/g) ?? []).length >= 3 && !/^\d{4}-\d{2}-\d{2}/.test(word) ? '[식별자]' : word));
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

function summarize(open: Row[], recent: Row[], dayStart: number, complete: boolean): AlertItem {
  const all = [...open, ...recent];
  const latest = all.reduce((a, b) => a.start >= b.start ? a : b);
  const nodes = unique(all.flatMap(r =>
    `${r.target} ${r.description}`.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []));
  const objects = unique(all.map(r => withoutSerials(r.alert_type === 'auto_negotiation_rate'
    ? r.object_id : r.target, r)));
  return {
    key: keyOf(latest), alertType: latest.alert_type, title: withoutSerials(latest.type, latest),
    severity: open.some(r => r.urgent_type === 1) ? 'critical' : 'warning',
    objects, nodes, description: withoutSerials(latest.description, latest), lastSeenAt: new Date(latest.start * 1000).toISOString(),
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
