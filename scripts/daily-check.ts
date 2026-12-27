/**
 * Daily equipment check: reads each configured device once, read-only, and writes
 * one report (HTML) plus one record (JSON) per run. See docs/DAILY_CHECK_RUNBOOK.md.
 *
 *   tsx scripts/daily-check.ts --config <file> --out <dir>
 *
 * Exit code: 0 every device fully read, 2 some device not or only partly read
 * (the report is still written), 1 the run itself could not start or finish.
 */
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { HciConsoleError, withHciConsole } from '../packages/sangfor-hci-client/src/index.js';
import { writeFileAtomicSync } from '../packages/shared/src/index.js';
import {
  collectHci,
  notChecked,
  parseDailyRecord,
  renderDailyReport,
  verdictOf,
  type DailyRecord,
  type DeviceCheck,
} from '../packages/sangfor-daily-check/src/index.js';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]*$/u);
const configSchema = z.object({
  site: slug,
  timeZone: z.string().min(1).default('Asia/Seoul'),
  devices: z.array(z.object({
    id: slug,
    name: z.string().min(1).max(100),
    product: z.literal('HCI'),
    baseUrl: z.string().url(),
    credentialEnv: z.object({ username: envName, password: envName }).strict(),
  }).strict()).min(1),
}).strict().refine((config) => new Set(config.devices.map((d) => d.id)).size === config.devices.length, 'device ids must be unique');

type Config = z.infer<typeof configSchema>;
type Device = Config['devices'][number];

async function checkDevice(device: Device, timeZone: string): Promise<DeviceCheck> {
  const now = new Date();
  const username = process.env[device.credentialEnv.username]?.trim();
  const password = process.env[device.credentialEnv.password];
  if (!username || !password) return notChecked(device, 'CREDENTIALS_MISSING', now);
  try {
    return await withHciConsole({ baseUrl: device.baseUrl, username, password }, (reader) => collectHci(reader, device, now, timeZone));
  } catch (error) {
    if (error instanceof HciConsoleError) return notChecked(device, error.code, now);
    throw error;
  }
}

/** Newest earlier check of each device whose alert list was read completely. A corrupt record is skipped, not fatal. */
function previousChecks(siteDir: string): Map<string, DeviceCheck> {
  const latest = new Map<string, DeviceCheck>();
  for (const run of readdirSync(siteDir).sort().reverse()) {
    let record: DailyRecord;
    try {
      record = parseDailyRecord(JSON.parse(readFileSync(join(siteDir, run, 'record.json'), 'utf8')));
    } catch (error) {
      console.error(`이전 기록을 비교에서 제외: ${run} (${error instanceof Error ? error.name : 'unknown'})`);
      continue;
    }
    for (const check of record.devices) {
      if (!latest.has(check.deviceId) && check.surfaces.alerts.status === 'complete') latest.set(check.deviceId, check);
    }
  }
  return latest;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { config: { type: 'string' }, out: { type: 'string' } } });
  if (!values.config || !values.out) throw new Error('usage: daily-check --config <file> --out <dir>');
  const config = configSchema.parse(JSON.parse(readFileSync(values.config, 'utf8')));
  const siteDir = join(values.out, config.site);
  mkdirSync(siteDir, { recursive: true, mode: 0o700 });
  const previous = previousChecks(siteDir);

  const startedAt = new Date().toISOString();
  const runDir = join(siteDir, startedAt.replaceAll(/[:.]/gu, '-'));
  mkdirSync(runDir, { mode: 0o700 });

  const devices: DeviceCheck[] = [];
  for (const device of config.devices) devices.push(await checkDevice(device, config.timeZone));
  const record: DailyRecord = { schema: 'sangfor.daily-check.v1', site: config.site, startedAt, devices };

  writeFileAtomicSync(join(runDir, 'report.html'), renderDailyReport(record, previous, { timeZone: config.timeZone }));
  writeFileAtomicSync(join(runDir, 'record.json'), `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify({
    report: join(runDir, 'report.html'),
    devices: devices.map((d) => ({ id: d.deviceId, outcome: d.outcome, verdict: verdictOf(d), failure: d.failure })),
  }, null, 2));
  if (devices.some((d) => d.outcome !== 'checked')) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
