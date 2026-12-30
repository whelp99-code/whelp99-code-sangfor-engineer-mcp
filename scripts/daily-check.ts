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
import { nodeSshReader } from './lib/node-ssh-reader.js';
import {
  collectHci,
  collectNode,
  incomplete,
  notChecked,
  parseDailyRecord,
  renderDailyReport,
  verdictOf,
  type DailyRecord,
  type DeviceCheck,
  type NodeHealth,
} from '../packages/sangfor-daily-check/src/index.js';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]*$/u);
// Both paths reach ssh, which splits on spaces and expands percent tokens.
const sshPath = z.string().regex(/^\/[\w./@+-]+$/u);
const nodeSshSchema = z.object({
  identityFile: sshPath,
  knownHostsFile: sshPath,
  nodes: z.array(z.object({ id: slug, host: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.:-]*$/u) }).strict()).min(1),
}).strict().refine((ssh) => new Set(ssh.nodes.map((n) => n.id)).size === ssh.nodes.length, 'node ids must be unique');
const configSchema = z.object({
  site: slug,
  timeZone: z.string().min(1).default('Asia/Seoul'),
  devices: z.array(z.object({
    id: slug,
    name: z.string().min(1).max(100),
    product: z.literal('HCI'),
    baseUrl: z.string().url(),
    credentialEnv: z.object({ username: envName, password: envName }).strict(),
    nodeSsh: nodeSshSchema.optional(),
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

async function checkNodes(ssh: NonNullable<Device['nodeSsh']>): Promise<NodeHealth[]> {
  const reader = nodeSshReader(ssh);
  const checks: NodeHealth[] = [];
  for (const [index, node] of ssh.nodes.entries()) {
    const clusterWide = index === 0 ? ['gluster' as const] : [];
    checks.push(await collectNode(reader, node.id, ['power', 'memoryEcc', 'smart', 'nic', ...clusterWide], new Date()));
  }
  return checks;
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
  for (const device of config.devices) {
    const check = await checkDevice(device, config.timeZone);
    devices.push(device.nodeSsh ? { ...check, nodes: await checkNodes(device.nodeSsh) } : check);
  }
  const record: DailyRecord = { schema: 'sangfor.daily-check.v1', site: config.site, startedAt, devices };

  writeFileAtomicSync(join(runDir, 'report.html'), renderDailyReport(record, previous, { timeZone: config.timeZone }));
  writeFileAtomicSync(join(runDir, 'record.json'), `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify({
    report: join(runDir, 'report.html'),
    devices: devices.map((d) => ({
      id: d.deviceId, outcome: d.outcome, verdict: verdictOf(d), failure: d.failure,
      ...(d.nodes && { nodes: d.nodes.map((n) => ({ id: n.nodeId, outcome: n.outcome })) }),
    })),
  }, null, 2));
  if (devices.some(incomplete)) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
