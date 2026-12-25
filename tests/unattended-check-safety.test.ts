import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Registry, type VendorDescriptor } from '../apps/control-tower/src/registry.js';
import type { RunRecord } from '@sangfor/runs';
import { call, observedCall, registryRoot } from './helpers/control-tower-api-fixture.js';
import { testLocalWriteAuthority } from './helpers/local-write-authority.js';

// Importing the MCP server module must NOT start the stdio readline loop.
process.env.MCP_NO_SERVE = '1';

type ToolCallResult = { isError: boolean; structuredContent?: Record<string, any>; content: Array<{ text: string }> };

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
  const { handle } = await import('../apps/mcp-server/src/index.js');
  const response = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return (response as { result: ToolCallResult }).result;
}

afterEach(() => { vi.unstubAllEnvs(); });

async function registerDevice(vendor: VendorDescriptor, host: string, credentialEnv?: Record<string, string>) {
  writeFileSync(join(registryRoot(), 'vendors.json'), JSON.stringify([vendor]));
  const registry = new Registry(registryRoot(), testLocalWriteAuthority('registry_services', registryRoot()));
  return registry.createDevice({ name: 'd1', product: vendor.product, host, tags: [], credentialEnv });
}

const STUB_VENDOR: VendorDescriptor = {
  product: 'STUB_FW', label: 'Stub FW', advisorTools: ['stub.read'],
  credentialFields: ['host', 'username', 'password'], defaultArgs: { specVersion: '1.0' },
};

describe('무인 점검 — 자격 증명이 없으면 실제 장비에 접속하지 않는다', () => {
  it('sweep: 자격 증명 env가 비면 bridge를 호출하지 않고 누락 필드를 실패로 기록한다', async () => {
    await registerDevice(STUB_VENDOR, '192.0.2.10', { username: 'UNATTENDED_USER', password: 'UNATTENDED_PASS' });
    vi.stubEnv('UNATTENDED_USER', 'auditor');
    vi.stubEnv('UNATTENDED_PASS', '');

    const { body } = await call('POST', '/api/sweep', {});

    const [run] = body.runs as RunRecord[];
    expect(run.status).toBe('failed');
    expect(run.error).toContain('password');
    expect(run.error).not.toContain('username');
    expect(observedCall()).toBeNull();
  });

  it('단일 실행: 400으로 거부하고 bridge를 호출하지 않는다', async () => {
    const device = await registerDevice(STUB_VENDOR, 'https://fw.example.test');
    expect((await call('POST', '/api/runs', { toolId: 'stub.read', deviceId: device.id })).status).toBe(400);
    expect(observedCall()).toBeNull();
  });

  it('HCI 도구: 비루프백 대상에 기본 mock 계정으로 로그인하지 않는다', async () => {
    vi.stubEnv('SANGFOR_HCI_USER', '');
    vi.stubEnv('SANGFOR_HCI_PASSWORD', '');
    const result = await callTool('sangfor_hci_health_report', { identityBaseUrl: 'https://192.0.2.10/openstack/identity/v2.0' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('HCI_CREDENTIALS_REQUIRED');
  });
});

describe('무인 점검 — 등록된 HCI 장비를 그 주소로 조회한다', () => {
  it('host를 도구가 받는 identityBaseUrl로 바꿔 전달한다', async () => {
    const { listTools } = await import('../apps/mcp-server/src/index.js');
    const { deviceToolArgs } = await import('../apps/control-tower/src/registry.js');
    const hci = (await import('../apps/control-tower/src/registry.js')).SEED_VENDORS.find((v) => v.product === 'HCI_SCP')!;
    vi.stubEnv('UNATTENDED_USER', 'auditor');
    vi.stubEnv('UNATTENDED_PASS', 'secret-value');
    await registerDevice(hci, '192.0.2.10', { username: 'UNATTENDED_USER', password: 'UNATTENDED_PASS' });
    const registry = new Registry(registryRoot(), testLocalWriteAuthority('registry_services', registryRoot()));
    const tool = listTools().find((t) => t.name === 'sangfor_hci_health_report')!;

    expect(deviceToolArgs(registry, registry.devices()[0].id, {}, tool.inputSchema)).toEqual({
      identityBaseUrl: 'https://192.0.2.10/openstack/identity/v2.0', username: 'auditor', password: 'secret-value',
    });
  });
});

describe('무인 점검 — 장비 질의 실패는 도구 오류다', () => {
  it('연결할 수 없는 장비: isError와 함께 구조화된 오류를 돌려준다', async () => {
    const result = await callTool('sangfor_advisor_fortios', { host: 'http://127.0.0.1:1', username: 'u', password: 'p' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error).toContain('device query failed');
  });

  it('HCI: 어느 항목도 읽지 못하면 판정 불가 보고서와 함께 오류로 표시한다', async () => {
    const result = await callTool('sangfor_hci_health_report', { identityBaseUrl: 'http://127.0.0.1:1/openstack/identity/v2.0' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.summary.verdict).toBe('INDETERMINATE');
  });
});

describe('무인 점검 — 장비 인증서', () => {
  let dir: string;
  let server: https.Server;
  let base: string;
  let authorizationSeen: string[];

  function selfSigned(name: string): { cert: string; key: string } {
    const cert = join(dir, `${name}.crt`);
    const key = join(dir, `${name}.key`);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
    return { cert, key };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'device-tls-'));
    const device = selfSigned('device');
    selfSigned('impostor');
    authorizationSeen = [];
    server = https.createServer({ cert: readFileSync(device.cert), key: readFileSync(device.key) }, (req, res) => {
      authorizationSeen.push(String(req.headers.authorization));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ results: [{ policyid: 1, logtraffic: 'all' }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('신뢰하지 않은 인증서나 다른 장비의 인증서로는 계정을 보내지 않는다', async () => {
    const args = { host: base, username: 'u', password: 'p' };
    expect((await callTool('sangfor_advisor_fortios', args)).isError).toBe(true);
    vi.stubEnv('SANGFOR_DEVICE_CA_FILE', join(dir, 'impostor.crt'));
    expect((await callTool('sangfor_advisor_fortios', args)).isError).toBe(true);
    expect(authorizationSeen).toEqual([]);
  });

  it('장비의 자체 서명 인증서를 등록하면 이름이 달라도 연결한다', async () => {
    vi.stubEnv('SANGFOR_DEVICE_CA_FILE', join(dir, 'device.crt'));
    const result = await callTool('sangfor_advisor_fortios', { host: base, username: 'u', password: 'p' });
    expect(result.isError).toBe(false);
    expect(authorizationSeen).toHaveLength(1);
  });
});

describe('무인 점검 — 도구 권한 표시', () => {
  it('분류하지 않은 도구는 읽기 전용이 아니다', async () => {
    const { annotationsFor } = await import('../apps/mcp-server/src/tool-profile.js');
    expect(annotationsFor('sangfor_brand_new_tool', 'new').readOnlyHint).toBe(false);
  });
});

describe('무인 점검 — 호출자가 넣은 관측값', () => {
  const spec = {
    id: 's', product: 'P', version: '1', items: [{
      id: 'i', label: 'i', observedKey: 'k', op: 'eq', expected: 1, severity: 'must', source: 'manual p.1', maxAgeSec: 60,
    }],
  };
  const observed = () => ({ k: { value: 1, source: { collectedAt: new Date().toISOString(), collectionStatus: 'complete' } } });

  it('현재 상태 평가에서 PASS가 되지 않고, 값 비교에서는 그대로 비교된다', async () => {
    const current = await callTool('sangfor_evaluate_config', { spec, observed: observed() });
    expect(current.structuredContent?.result.items[0]).toMatchObject({ verdict: 'INDETERMINATE', actionableReason: { code: 'COLLECTION_UNPROVEN' } });
    const comparison = await callTool('sangfor_evaluate_config', { spec, observed: observed(), assessmentMode: 'comparison' });
    expect(comparison.structuredContent?.result.items[0].verdict).toBe('PASS');
  });
});

describe('승인자 신원', () => {
  async function pendingRun(): Promise<string> {
    const { body } = await call('POST', '/api/runs', { toolId: 'stub.write', args: { customer: 'acme' } });
    return String(body.runId);
  }

  it('승인자 토큰이 없거나 틀리면 승인·민팅을 거부하고 run은 대기 상태로 남는다', async () => {
    const runId = await pendingRun();
    for (const token of ['', 'wrong-token']) {
      expect((await call('POST', `/api/runs/${runId}/approve`, {}, undefined, undefined, token)).status).toBe(403);
      expect((await call('POST', '/api/approvals/mint', { actionType: 'a', changeTicketId: 'c', rollbackPlanId: 'r', authorityEpoch: 0 }, undefined, undefined, token)).status).toBe(403);
    }
    expect((await call('GET', `/api/runs/${runId}`)).body.status).toBe('pending_approval');
    expect(observedCall()).toBeNull();
  });

  it('승인자 이름은 토큰에서 정해지고, 본문에 다른 이름을 쓰면 거부한다', async () => {
    const runId = await pendingRun();
    expect((await call('POST', `/api/runs/${runId}/approve`, { approvedBy: 'someone-else' })).status).toBe(403);
    const approved = await call('POST', `/api/runs/${runId}/approve`, {});
    expect((approved.body as unknown as RunRecord).approval?.approvedBy).toBe('jmpark');
  });
});
