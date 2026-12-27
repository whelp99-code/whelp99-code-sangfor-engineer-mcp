import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'daily-check-cli-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('still reports an unreachable device when an earlier record is corrupt', () => {
  const site = join(root, 'out', 'lab');
  mkdirSync(join(site, '2026-01-01T00-00-00-000Z'), { recursive: true });
  writeFileSync(join(site, '2026-01-01T00-00-00-000Z', 'record.json'), '{"schema":');
  writeFileSync(join(root, 'site.json'), JSON.stringify({
    site: 'lab',
    devices: [{ id: 'hci', name: 'HCI', product: 'HCI', baseUrl: 'https://127.0.0.1:1', credentialEnv: { username: 'CLI_USER', password: 'CLI_PASSWORD' } }],
  }));

  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/daily-check.ts', '--config', join(root, 'site.json'), '--out', join(root, 'out')], {
    encoding: 'utf8', env: { ...process.env, CLI_USER: 'reader', CLI_PASSWORD: 'cli-secret-value' },
  });

  expect(run.status).toBe(2);
  expect(JSON.parse(run.stdout).devices).toEqual([{ id: 'hci', outcome: 'not_checked', verdict: 'not_checked', failure: 'UNREACHABLE' }]);
  expect(run.stderr).toContain('2026-01-01T00-00-00-000Z');
  expect(run.stdout + run.stderr).not.toContain('cli-secret-value');
  const latest = join(site, readdirSync(site).sort().at(-1) ?? '');
  for (const file of ['report.html', 'record.json']) expect(statSync(join(latest, file)).mode & 0o777).toBe(0o600);
}, 30_000);
