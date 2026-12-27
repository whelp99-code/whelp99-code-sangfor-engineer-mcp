import { z } from 'zod';
import type { LicenseItem } from './model.js';

const date = z.string().transform(s => s.slice(0, 10)).pipe(z.string().date()).optional();
const days = z.number().int().nullish();
const entry = z.object({
  activated: z.number().int().optional(),
  never_expired: z.union([z.literal(0), z.literal(1), z.boolean()]).optional(),
  remain_days: days, last_days: days,
  end_time: z.number().int().max(253402300799).optional(),
  soft_expire_date: date, upgrade_expire_date: date,
  upgrade_remain_days: z.union([z.number().int(), z.string()]).nullish(),
});
type Entry = z.infer<typeof entry>;
const payload = z.object({ vnet_info: z.record(z.unknown()).optional(), cross_data: entry.optional() }).passthrough();

const names = new Map([
  ['asv', 'aSV'], ['anet', 'aNET'], ['asan', 'aSAN'], ['agpu', 'aGPU'], ['ahm', 'aHM'], ['cdp', 'CDP'],
  ['asec', 'aSEC'], ['acmp', 'aCMP'], ['aapi', 'aAPI'], ['adesk', 'aDesk'],
]);

export function readLicenses(raw: unknown, now: Date, timeZone: string): LicenseItem[] {
  const { vnet_info: network = {}, cross_data: platform, ...components } = payload.parse(raw);
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone });
  const today = Date.parse(calendar.format(now));

  function item(name: string, expiry: string | undefined, neverExpires: boolean, deviceDays: Entry['upgrade_remain_days']): LicenseItem {
    const expiresOn = !neverExpires && expiry && expiry >= '2000-01-01' ? expiry : null;
    return {
      name, expiresOn, deviceRemainDays: typeof deviceDays === 'number' ? deviceDays : null,
      daysLeft: expiresOn ? (Date.parse(expiresOn) - today) / 86400000 : null,
    };
  }

  const items: LicenseItem[] = [];
  let recognized = 0;
  for (const [key, value] of [...Object.entries(components), ...Object.entries(network)]) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const source = entry.parse(value);
    // `date` on asv and adesk is the licence clock, which moves with time; their expiry is only known as last_days.
    if ([source.end_time, source.soft_expire_date, source.last_days].every(field => field === undefined)) continue;
    recognized += 1;
    if (source.activated === 0) continue;
    const ends = source.end_time ? calendar.format(new Date(source.end_time * 1000)) : undefined;
    const remaining = source.remain_days ?? source.last_days;
    const known = typeof remaining === 'number' && remaining >= 0 ? remaining : null;
    const license = item(names.get(key) ?? key, ends ?? source.soft_expire_date, Boolean(source.never_expired), known);
    if (license.expiresOn || source.never_expired || source.activated || known !== null) items.push(license);
  }
  if (platform?.upgrade_expire_date) {
    recognized += 1;
    items.push(item('소프트웨어 업그레이드 서비스', platform.upgrade_expire_date, false, platform.upgrade_remain_days));
  }
  if (!recognized) throw Object.assign(new TypeError('License dates missing'), { code: 'SCHEMA_CHANGED' });
  return items;
}
