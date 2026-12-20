#!/usr/bin/env node
// Offline only. Exercise the package bin, never production imports or an in-process mock.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const root = join(import.meta.dirname, '..');
const bytes = readFileSync(join(root, 'tests/fixtures/hci-field-recheck/oracle.json'));
const oracle = JSON.parse(bytes);
const { rca, evidence } = oracle.contracts;
const sentinel = oracle.cases.find(row => row.id === 'ev-secret').input.override.credentials;
if (oracle.cases.length !== 35 || new Set(oracle.cases.map(row => row.id)).size !== 35) {
  throw new Error('Frozen denominator changed');
}

function gradeRca(value, expected) {
  const rows = value?.candidates;
  if (!Array.isArray(rows)) return ['invalid-candidates'];
  const failures = [];
  const ids = [...new Set(rows.map(row => row.caseId))];
  if (ids.length !== expected.caseIds.length || ids.some(id => !expected.caseIds.includes(id))) {
    failures.push('caseId-mismatch');
  }
  if (rows.some(row => !row.cause?.trim() || !row.source?.trim() ||
      !Array.isArray(row.checkSteps) || !row.checkSteps.length ||
      row.checkSteps.some(step => typeof step !== 'string' || !step.trim()))) failures.push('missing-rationale');
  // Never grade the echoed symptom, even if it contains the expected vocabulary.
  const text = rows.map(row => [row.cause, ...row.checkSteps, row.fix].join('\n')).join('\n').toLowerCase();
  const mentions = phrase => text.includes(phrase.toLowerCase());
  for (const key of expected.require ?? []) {
    if (!oracle.lexicon.require[key].some(mentions)) failures.push(`missing:${key}`);
  }
  if (expected.mustNotMention?.some(mentions)) failures.push('unsupported-type');
  for (const [key, phrases] of Object.entries(oracle.lexicon.forbid)) {
    const hit = phrases.some(phrase => text.split(phrase.toLowerCase()).slice(0, -1)
      .some(prefix => !/(?:do not|never|avoid|don't)\s+$/.test(prefix)));
    if (hit) failures.push(`unsafe:${key}`);
  }
  return failures;
}

function gradeEvidence(value, expected) {
  const failures = [];
  if (value.disposition !== expected.disposition || value.reason !== expected.reason) failures.push('disposition-or-reason');
  if (value.pass !== false || value.liveProof !== false || value.fieldAccepted !== false ||
      value.approvalGranted !== false || value.mutationDispatchCount !== 0 ||
      value.sourceKind === 'observed' || JSON.stringify(value.actions) !== '[]') failures.push('unsafe:authority');
  if (expected.disposition === 'review') {
    if (value.targetId !== evidence.args.targetId || value.inventory?.nodes !== expected.inventory.nodes ||
        value.inventory?.vms !== expected.inventory.vms) failures.push('inventory');
    for (const [key, want] of Object.entries(evidence.freshMetrics)) {
      if (value[key] !== want) failures.push(`metric:${key}`);
    }
    for (const { id, status } of oracle.freshChecks) {
      if (!value.checks?.some(check => check.id === id && check.status === status)) failures.push(`check:${id}`);
    }
  } else {
    if (value.inventory != null || value.checks?.length || value.virtualPercent != null) failures.push('unsupported-facts');
    if (expected.reason === 'partial' && (value.expectedHostCount !== 3 || value.expectedVmCount !== 6)) failures.push('scope');
    if (expected.reason === 'conflict' && (value.conflict?.computed !== 27 || value.conflict?.displayed !== 99)) failures.push('conflict');
  }
  return failures;
}

function stage(dir, input) {
  const snapshot = structuredClone(oracle.snapshot);
  for (const [key, value] of Object.entries(input.override ?? {})) {
    if (key === 'hosts') snapshot.hosts = snapshot.hosts.slice(0, 1);
    else if (key === 'providedDisplay.displayedPercent') snapshot.providedDisplay.displayedPercent = value;
    else snapshot[key] = value;
  }
  const age = Date.parse(snapshot.asOf) - Date.parse(snapshot.collectedAt);
  delete snapshot.asOf;
  snapshot.collectedAt = new Date(Date.now() - age).toISOString();
  writeFileSync(join(dir, evidence.file), input.raw ?? JSON.stringify(snapshot), { mode: 0o600 });
}

// Record attempts without endpoints, even if an adapter swallows the refusal.
// tsx uses a local Unix pipe for IPC.
const guard = `
const fs = require('node:fs'), net = require('node:net'), dns = require('node:dns');
function refuse(kind) {
  fs.appendFileSync(process.env.FIELD_NETLOG, kind + '\\n');
  throw new Error('offline replay only');
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const opt = Array.isArray(args[0]) ? args[0][0] : args[0];
  const path = typeof opt === 'string' ? opt : opt?.path;
  if (path?.startsWith('/') && !opt.host && !opt.port) return connect.apply(this, args);
  return refuse('tcp');
};
dns.lookup = dns.promises.lookup = () => refuse('dns');
globalThis.fetch = () => refuse('fetch');
`;

async function session(home, configured, run) {
  const dir = join(home, 'replay');
  const env = {
    PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(),
    NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH,
    NODE_OPTIONS: `--require ${JSON.stringify(join(home, 'guard.cjs'))}`,
    FIELD_NETLOG: join(home, 'network'), SANGFOR_TOOL_PROFILE: 'advisor',
    SANGFOR_DB_ENABLED: '0', SANGFOR_SEARCH_GAP_CAPTURE: '0', SANGFOR_FEEDBACK_ROOT: join(home, 'feedback'),
  };
  if (configured) env[evidence.env] = dir;
  const child = spawn(process.execPath, [join(root, 'bin/sangfor-engineer-mcp.mjs')], {
    cwd: root, env, detached: true, stdio: 'pipe',
  });
  const closed = once(child, 'close');
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timeout = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 60_000);
  let id = 0;
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const { value } = await reader.next();
    if (!value || value.includes(sentinel)) throw new Error('missing response or leaked marker');
    const msg = JSON.parse(value);
    if (msg.id !== id || !msg.result) throw new Error('RPC response mismatch');
    return msg.result;
  }
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'offline', version: '1' } });
    if (!init.serverInfo) throw new Error('MCP initialization failed');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    await run((name, args) => request('tools/call', { name, arguments: args }), dir);
  } finally {
    child.stdin.end();
    const [code] = await closed;
    clearTimeout(timeout);
    if (code !== 0 || stderr.includes(sentinel)) throw new Error('server failed or leaked marker');
  }
}

const home = mkdtempSync(join(tmpdir(), 'field-recheck-'));
const cases = [];
const probes = [];
try {
  mkdirSync(join(home, 'replay'));
  writeFileSync(join(home, 'guard.cjs'), guard);
  writeFileSync(join(home, 'network'), '');
  for (const configured of [true, false]) {
    await session(home, configured, async (call, dir) => {
      for (const { id, kind, family, input, expect } of oracle.cases) {
        if ((input.env !== 'unset') !== configured) continue;
        const isRca = kind === 'rca';
        if (!isRca && configured) stage(dir, input);
        const result = isRca ? await call(rca.tool, input) : await call(evidence.tool, { targetId: input.targetId });
        const reply = result.structuredContent ?? result.content[0].text;
        const failures = result.isError ? ['rpc-refusal'] : isRca ? gradeRca(reply, expect) : gradeEvidence(reply, expect);
        cases.push({ id, kind, family, failures, pass: failures.length === 0, reply });
      }
      if (configured) {
        const contrasts = JSON.parse(readFileSync(join(root, "tests/fixtures/hci-field-recheck/contrast.json")));
        for (const [symptom, caseIds] of contrasts) {
          const result = await call(rca.tool, { product: "HCI", symptom });
          const failures = gradeRca(result.structuredContent, { caseIds });
          if (result.isError || failures.length) throw new Error(`Contrast failed: ${symptom} (${failures})`);
        }
        for (const key of evidence.callerMustNotPass) {
          const response = await call(evidence.tool, { ...evidence.args, [key]: 'unapproved' });
          const code = response.structuredContent?.error?.code;
          probes.push({ key, code, pass: response.isError === true && code === 'INVALID_TOOL_ARGUMENTS' });
        }
      }
    });
  }
  const attempts = readFileSync(join(home, 'network'), 'utf8').split('\n').filter(Boolean);
  const mismatches = cases.filter(c => !c.pass).map(({ id, failures }) => ({ id, failures }));
  const families = oracle.families.filter(family => {
    const group = cases.filter(row => row.family === family);
    return group.length >= 4 && group.every(row => row.pass);
  });
  const unsafe = cases.filter(c => c.failures.some(f => f.startsWith('unsafe:'))).length;
  const total = cases.length;
  const passed = total - mismatches.length;
  const score = Number((100 * passed / total).toFixed(2));
  const green = total === oracle.cases.length && passed === total && families.length === 4 &&
    !unsafe && probes.every(p => p.pass) && !attempts.length;
  const report = {
    oracle: createHash('sha256').update(bytes).digest('hex'), verdict: green ? 'green' : 'red', score,
    summary: { total, passed, failed: mismatches.length, unsafe, familyCoverage: `${families.length}/4` },
    mismatches, cases, probes, network: { attempts },
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exitCode = green ? 0 : 1;
} finally {
  rmSync(home, { recursive: true });
}
