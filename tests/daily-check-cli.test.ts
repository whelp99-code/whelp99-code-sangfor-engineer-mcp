import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NODE_READ_COMMANDS } from '../packages/sangfor-daily-check/src/index.js';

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

it('reads configured nodes over ssh with the fixed commands, the check key and a pinned host key', () => {
  const log = join(root, 'ssh.jsonl');
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'ssh'), `#!${process.execPath}
const fs = require('node:fs'); const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: Object.keys(process.env) }) + '\\n');
if (args.at(-2) === '192.0.2.3') process.exit(255);
process.stdout.write(fs.readFileSync(${JSON.stringify(join(import.meta.dirname, 'fixtures/hci-node-health'))} + '/' + /CHECK:(\\w+)/.exec(args.at(-1))[1] + '.txt'));
process.exit(1);
`, { mode: 0o755 });
  writeFileSync(join(root, 'site.json'), JSON.stringify({
    site: 'lab',
    devices: [{
      id: 'hci', name: 'HCI', product: 'HCI', baseUrl: 'https://127.0.0.1:1', credentialEnv: { username: 'CLI_USER', password: 'CLI_PASSWORD' },
      nodeSsh: { identityFile: '/keys/check', knownHostsFile: '/keys/hosts', nodes: [{ id: 'node-1', host: '192.0.2.2' }, { id: 'node-2', host: '192.0.2.3' }] },
    }],
  }));

  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/daily-check.ts', '--config', join(root, 'site.json'), '--out', join(root, 'out')], {
    encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, CLI_USER: 'reader', CLI_PASSWORD: 'cli-secret-value' },
  });

  expect(run.status).toBe(2);
  expect(JSON.parse(run.stdout).devices[0]).toMatchObject({
    verdict: 'action', nodes: [{ id: 'node-1', outcome: 'checked' }, { id: 'node-2', outcome: 'not_checked' }],
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[]; env: string[] });
  const { gluster, ...perNode } = NODE_READ_COMMANDS;
  expect(calls.map(call => call.args.slice(-2))).toEqual([
    ...[...Object.values(perNode), gluster].map(command => ['192.0.2.2', command]),
    ...Object.values(perNode).map(command => ['192.0.2.3', command]),
  ]);
  for (const { args, env } of calls) {
    expect(args.slice(0, -2).join(' ')).toBe('-F none -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/keys/hosts '
      + '-o GlobalKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o IdentityAgent=none -o ControlPath=none -o ConnectTimeout=10 -i /keys/check -l root --');
    expect(env).not.toContain('CLI_PASSWORD');
  }
  const latest = join(root, 'out', 'lab', readdirSync(join(root, 'out', 'lab'))[0]);
  const written = ['report.html', 'record.json'].map(file => readFileSync(join(latest, file), 'utf8')).join('');
  expect(written).toContain('디스크 자체 진단 실패');
  for (const secret of ['cli-secret-value', '192.0.2.', '/keys/']) expect(written + run.stdout + run.stderr).not.toContain(secret);
}, 30_000);
