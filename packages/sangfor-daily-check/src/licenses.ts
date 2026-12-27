import { z } from 'zod';
import type { LicenseItem } from './model.js';

const date = z.string().transform(s => s.slice(0, 10)).pipe(z.string().date());
const days = z.number().int().nullish();
const entry = z.object({
  activated: z.number().int().optional(),
  never_expired: z.union([z.literal(0), z.literal(1), z.boolean()]).optional(),
  remain_days: days, last_days: days,
  end_time: z.number().int().max(253402300799).optional(),
  date: date.optional(), soft_expire_date: date.optional(), upgrade_expire_date: date.optional(),
  upgrade_remain_days: z.union([days, z.literal('Never expire')]),
});
const payload = z.object({
  asv: entry.optional(), anet: entry.optional(), asan: entry.optional(), agpu: entry.optional(),
  cdp: entry.optional(), ahm: entry.optional(), asec: entry.optional(), vnet_info: z.record(z.string().min(1), entry).optional(), cross_data: entry.optional(),
});

export function readLicenses(raw: unknown, now: Date, timeZone: string): LicenseItem[] {
  const data = payload.parse(raw);
  const today = Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone }).format(now));
  const items: LicenseItem[] = [];
  function add(name: string, source: z.infer<typeof entry> | undefined,
    field: 'date' | 'soft_expire_date' | 'upgrade_expire_date' | 'end_time') {
    if (!source || source.activated === 0) return;
    const value = source[field];
    if (value === undefined && !source.never_expired) return;
    const iso = typeof value === 'number' ? new Date(value * 1000).toISOString().slice(0, 10) : value;
    const expiresOn = !source.never_expired && iso && iso >= '2000-01-01' ? iso : null;
    const remaining = field === 'upgrade_expire_date' ? source.upgrade_remain_days
      : source.remain_days ?? source.last_days;
    items.push({
      name, expiresOn, deviceRemainDays: typeof remaining === 'number' ? remaining : null,
      daysLeft: expiresOn ? (Date.parse(expiresOn) - today) / 86400000 : null,
    });
  }
  add('aSV', data.asv, 'date');
  add('aNET', data.anet, 'end_time');
  add('aSAN', data.asan, 'end_time');
  add('aGPU', data.agpu, 'end_time');
  add('aHM', data.ahm, 'end_time');
  add('CDP', data.cdp, 'end_time');
  add('aSEC', data.asec, 'soft_expire_date');
  for (const [name, source] of Object.entries(data.vnet_info ?? {})) add(name, source, 'soft_expire_date');
  add('소프트웨어 업그레이드 서비스', data.cross_data, 'upgrade_expire_date');
  if (!items.length) throw Object.assign(new TypeError('License dates missing'), { code: 'SCHEMA_CHANGED' });
  return items;
}
