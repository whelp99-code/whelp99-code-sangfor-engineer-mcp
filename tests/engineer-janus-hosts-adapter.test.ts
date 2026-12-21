import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { buildHciCollectionSnapshot } from '../packages/sangfor-config-state/src/index.js';
import {
  collectInventory,
  collectOfficialJanusHostExtras,
  createScpJanusHostsCaptureGrant,
  isJanusHostsCaptureGrant,
  JANUS_HOSTS_PATH,
  janusHostsCollectRefusal,
  OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
  type HciClient,
  type HttpJsonResult,
  type JanusHostsCaptureGrant,
} from '@sangfor/hci-client';

const WHEN = '2026-09-10T00:00:00.000Z';
const volume = { id: 'v1', name: 'data', status: 'available', size: 1, description: null };
const response = (json: unknown, status = 200): HttpJsonResult => ({ json, status, text: JSON.stringify(json) });

const SINGLE_HOSTS = JSON.parse(
  readFileSync('tests/fixtures/engineer-workflow/official-scp-janus-hosts-single.json', 'utf8'),
) as unknown;
const MULTI_HOSTS = JSON.parse(
  readFileSync('tests/fixtures/engineer-workflow/official-scp-janus-hosts-multi.json', 'utf8'),
) as unknown;

function keystoneClient(paths: string[]): Pick<HciClient, 'request'> {
  return {
    async request(service, path, init) {
      expect(init?.method ?? 'GET').toBe('GET');
      expect(path.includes('janus')).toBe(false);
      expect(String(service)).not.toBe('janus');
      paths.push(`${service}:${path}`);
      if (service === 'volume') return response({ volumes: [volume] });
      if (service === 'compute') return response({ servers: [{ id: 's1' }] });
      return response({ images: [] });
    },
  };
}

function captureGrant(payload: unknown, counter: { get: number }, status = 200): JanusHostsCaptureGrant {
  return {
    kind: 'explicit_janus_hosts_capture',
    client: {
      async getOfficialHosts(request) {
        expect(request.method).toBe('GET');
        expect(request.path).toBe(JANUS_HOSTS_PATH);
        expect(request.endpoint).toBe(OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT);
        counter.get += 1;
        return { status, json: payload, latencyMs: 5 };
      },
    },
  };
}

describe('Janus hosts child adapter', () => {
  it.each(['WRONG_TARGET', 'TARGET_UNVERIFIED'] as const)('does not GET either REST or Janus after %s', async (reason) => {
    const paths: string[] = [];
    const counter = { get: 0 };
    const base = keystoneClient(paths);
    const client = reason === 'WRONG_TARGET'
      ? { ...base, endpointFor: async () => 'https://other.invalid/identity' }
      : base;
    const inventory = await collectInventory(client, {
      collectedAt: WHEN, request: { target: 'https://approved.invalid' },
      janusHostsCapture: captureGrant(SINGLE_HOSTS, counter),
    });
    expect(paths).toEqual([]);
    expect(counter.get).toBe(0);
    expect(inventory.readRequests).toEqual([]);
    expect(Object.values(inventory.collection).every((surface) => surface.status === 'failed' && surface.reason === reason)).toBe(true);
    expect(inventory.janusHostsCollect).toEqual(janusHostsCollectRefusal());
    expect(inventory.originalPresentSurfaces).toBeUndefined();
    expect(inventory.fields.find((field) => field.id === 'host_cpu')?.sourceKind).toBe('unknown');
    expect(inventory.fields.find((field) => field.id === 'host_ram')?.sourceKind).toBe('unknown');
    expect(inventory.mutationDispatchCount).toBe(0);
    expect(inventory.guideReadyGranted).toBe(false);
  });

  it('retains REST inventory and unknown Janus fields on one failed capture without exposing its exception', async () => {
    const paths: string[] = [];
    let attempts = 0;
    const inventory = await collectInventory(keystoneClient(paths), {
      collectedAt: WHEN,
      janusHostsCapture: {
        kind: 'explicit_janus_hosts_capture',
        client: { async getOfficialHosts() {
          attempts += 1;
          throw new Error('fixture-private-error-do-not-return');
        } },
      },
    });
    expect(attempts).toBe(1);
    expect(paths).toHaveLength(3);
    expect(inventory.volumes).toEqual([volume]);
    expect(inventory.servers).toEqual([{ id: 's1' }]);
    expect(Object.values(inventory.collection).every((surface) => surface.status === 'complete')).toBe(true);
    expect(inventory.janusHostsCollect).toEqual({
      status: 'capture_failed', getCount: 1, reason: 'JANUS_CAPTURE_FAILED',
      endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
    });
    expect(inventory.originalPresentSurfaces).toBeUndefined();
    expect(inventory.fields.find((field) => field.id === 'host_cpu')?.sourceKind).toBe('unknown');
    expect(inventory.fields.find((field) => field.id === 'host_ram')?.sourceKind).toBe('unknown');
    expect(JSON.stringify(inventory)).not.toContain('fixture-private-error-do-not-return');
    expect(inventory.mutationDispatchCount).toBe(0);
    expect(inventory.guideReadyGranted).toBe(false);
    const snapshot = buildHciCollectionSnapshot(inventory, {
      caseId: 'fixture-partial-janus', projectId: 'fixture-project',
      environmentKind: 'fixture', originalPresent: false,
    });
    expect(snapshot.observations.every((observation) => observation.sourceKind !== 'observed')).toBe(true);
    expect(snapshot.guideReadyGranted).toBe(false);
    expect(snapshot.mutationDispatchCount).toBe(0);
  });

  it.each([401, 403, 500])('does not turn captured HTTP %i into observed extras', async (status) => {
    const counter = { get: 0 };
    const result = await collectOfficialJanusHostExtras({
      grant: captureGrant(SINGLE_HOSTS, counter, status), collectedAt: WHEN,
    });
    expect(counter.get).toBe(1);
    expect(result.report).toEqual({ status: 'captured', getCount: 1, endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT });
    expect(result.extras).toEqual([]);
  });

  it('refuses an invalid grant and does not GET', async () => {
    const counter = { get: 0 };
    expect(isJanusHostsCaptureGrant(undefined)).toBe(false);
    expect(isJanusHostsCaptureGrant({ kind: 'please_get_janus' })).toBe(false);
    expect(janusHostsCollectRefusal()).toEqual({
      status: 'capture_gated',
      getCount: 0,
      reason: 'JANUS_CAPTURE_GATED',
      endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
    });

    const refused = await collectOfficialJanusHostExtras({
      grant: { kind: 'please_get_janus', client: { getOfficialHosts: async () => { counter.get += 1; return { status: 200, json: SINGLE_HOSTS }; } } },
      collectedAt: WHEN,
    });
    expect(refused.report.status).toBe('capture_gated');
    expect(refused.report.getCount).toBe(0);
    expect(refused.extras).toEqual([]);
    expect(counter.get).toBe(0);
  });

  it('maps a PDF-shaped single-host fixture and refuses multi-host sums', async () => {
    const singleCounter = { get: 0 };
    const single = await collectOfficialJanusHostExtras({
      grant: captureGrant(SINGLE_HOSTS, singleCounter),
      collectedAt: WHEN,
    });
    expect(singleCounter.get).toBe(1);
    expect(single.report).toEqual({
      status: 'captured',
      getCount: 1,
      endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
    });
    expect(single.extras.map((item) => item.surfaceId).sort()).toEqual(['host_cpu', 'host_ram']);
    expect(single.extras.find((item) => item.surfaceId === 'host_cpu')?.payload).toEqual({
      presence: 'known',
      data: { kind: 'integer', integer: 4, unit: 'cores' },
    });
    expect(single.extras.find((item) => item.surfaceId === 'host_ram')?.payload).toEqual({
      presence: 'known',
      data: { kind: 'integer', integer: 32768, unit: 'MB' },
    });
    expect(single.extras.some((item) => item.surfaceId === 'storage_usable_capacity')).toBe(false);
    expect(single.extras.some((item) => item.surfaceId === 'ha_status')).toBe(false);

    const multiCounter = { get: 0 };
    const multi = await collectOfficialJanusHostExtras({
      grant: captureGrant(MULTI_HOSTS, multiCounter),
      collectedAt: WHEN,
    });
    expect(multiCounter.get).toBe(1);
    expect(multi.extras).toEqual([]);
  });

  it('keeps production collectInventory gated off so Keystone never GETs Janus', async () => {
    const paths: string[] = [];

    const inventory = await collectInventory(keystoneClient(paths), { collectedAt: WHEN });
    expect(inventory.janusHostsCollect).toEqual({
      status: 'capture_gated',
      getCount: 0,
      reason: 'JANUS_CAPTURE_GATED',
      endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
    });
    expect(paths).toEqual([
      'volume:/volumes/detail',
      'compute:/servers',
      'image:/v2/images',
    ]);
    expect(inventory.readRequests).toEqual([
      { method: 'GET', service: 'volume', path: '/volumes/detail' },
      { method: 'GET', service: 'compute', path: '/servers' },
      { method: 'GET', service: 'image', path: '/v2/images' },
    ]);
    expect(inventory.originalPresentSurfaces).toBeUndefined();
    expect(inventory.fields.find((field) => field.id === 'host_cpu')?.sourceKind).toBe('unknown');
    expect(inventory.fields.find((field) => field.id === 'host_ram')?.sourceKind).toBe('unknown');
    expect(inventory.fields.find((field) => field.id === 'ha_status')?.sourceKind).toBe('unknown');
  });

  it('unwraps official SCP 6.11.1 Janus single-host envelope and fails closed on paginated, multi-host, or non-zero code envelopes', async () => {
    const singleEnvelope = {
      message: '',
      code: 0,
      data: {
        total_size: 1,
        next_page_num: '',
        page_num: 0,
        page_size: 100,
        data: [
          {
            id: 'host-single-scp611',
            cpu: { core_count: 32, cores_per_socket: 32, socket_count: 1, total_mhz: 243236.29 },
            memory: { total_mb: 262144, used_mb: 81264.64 },
            storage: { total_mb: 4578556.0078125 },
          },
        ],
      },
    };
    const counter = { get: 0 };
    const single = await collectOfficialJanusHostExtras({
      grant: captureGrant(singleEnvelope, counter),
      collectedAt: WHEN,
    });
    expect(counter.get).toBe(1);
    expect(single.extras.map((item) => item.surfaceId).sort()).toEqual(['host_cpu', 'host_ram']);
    expect(single.extras.find((item) => item.surfaceId === 'host_cpu')?.payload).toEqual({
      presence: 'known',
      data: { kind: 'integer', integer: 32, unit: 'cores' },
    });
    expect(single.extras.find((item) => item.surfaceId === 'host_ram')?.payload).toEqual({
      presence: 'known',
      data: { kind: 'integer', integer: 262144, unit: 'MB' },
    });
    expect(single.extras.some((item) => item.surfaceId === 'storage_usable_capacity')).toBe(false);

    // Fail closed when total_size disagrees with page length (e.g., paginated 3-host cluster)
    const paginated = await collectOfficialJanusHostExtras({
      grant: captureGrant({
        ...singleEnvelope,
        data: { ...singleEnvelope.data, total_size: 3 },
      }, counter),
      collectedAt: WHEN,
    });
    expect(paginated.extras).toEqual([]);

    // Fail closed when next_page_num is non-empty string, number, or boolean
    for (const badNextPage of ['2', 2, true, {}]) {
      const nextPage = await collectOfficialJanusHostExtras({
        grant: captureGrant({
          ...singleEnvelope,
          data: { ...singleEnvelope.data, next_page_num: badNextPage },
        }, counter),
        collectedAt: WHEN,
      });
      expect(nextPage.extras).toEqual([]);
    }

    // Fail closed on invalid or omitted total_size, omitted code, non-zero page_num, or non-record item
    const badEnvelopes: unknown[] = [
      { ...singleEnvelope, data: { ...singleEnvelope.data, total_size: undefined } },
      { ...singleEnvelope, data: { ...singleEnvelope.data, total_size: null } },
      { ...singleEnvelope, data: { ...singleEnvelope.data, total_size: '1' } },
      { ...singleEnvelope, data: { ...singleEnvelope.data, total_size: Number.NaN } },
      { message: '', data: singleEnvelope.data },
      { ...singleEnvelope, data: { ...singleEnvelope.data, page_num: 1 } },
      { ...singleEnvelope, data: { ...singleEnvelope.data, page_num: '0' } },
      { ...singleEnvelope, data: { ...singleEnvelope.data, data: [null] } },
    ];
    for (const bad of badEnvelopes) {
      const res = await collectOfficialJanusHostExtras({
        grant: captureGrant(bad, counter),
        collectedAt: WHEN,
      });
      expect(res.extras).toEqual([]);
    }

    // Fail closed on non-zero Janus code
    const errorCode = await collectOfficialJanusHostExtras({
      grant: captureGrant({
        ...singleEnvelope,
        code: -1,
      }, counter),
      collectedAt: WHEN,
    });
    expect(errorCode.extras).toEqual([]);

    // Fail closed on multi-host envelope (no cluster sum)
    const multiEnvelope = await collectOfficialJanusHostExtras({
      grant: captureGrant({
        message: '',
        code: 0,
        data: { total_size: 2, next_page_num: '', data: MULTI_HOSTS },
      }, counter),
      collectedAt: WHEN,
    });
    expect(multiEnvelope.extras).toEqual([]);
  });

  it('createScpJanusHostsCaptureGrant sends GET /janus/20180725/hosts with TokenAuth header and refuses bad origins, methods, paths, and empty tokens', async () => {
    const leakSentinel = 'DO_NOT_ECHO_EMBEDDED_SECRET_99';
    let caughtInvalid = '';
    try {
      createScpJanusHostsCaptureGrant({
        scpOrigin: `not-a-url-${leakSentinel}`,
        tokenProvider: { async getToken() { throw new Error('unused'); } },
      });
    } catch (err) {
      caughtInvalid = err instanceof Error ? err.message : String(err);
    }
    expect(caughtInvalid).toMatch(/Invalid scpOrigin/);
    expect(caughtInvalid).not.toContain(leakSentinel);

    expect(() => createScpJanusHostsCaptureGrant({
      scpOrigin: 'ftp://example.invalid',
      tokenProvider: { async getToken() { throw new Error('unused'); } },
    })).toThrow(/Unsupported scpOrigin protocol/);

    let caughtCred = '';
    try {
      createScpJanusHostsCaptureGrant({
        scpOrigin: `https://user:${leakSentinel}@example.invalid/?q=${leakSentinel}`,
        tokenProvider: { async getToken() { throw new Error('unused'); } },
      });
    } catch (err) {
      caughtCred = err instanceof Error ? err.message : String(err);
    }
    expect(caughtCred).toMatch(/embedded credentials/);
    expect(caughtCred).not.toContain(leakSentinel);

    let requestsSeen = 0;
    const observed: { method?: string; url?: string; auth?: string } = {};
    const server = createServer((req, res) => {
      requestsSeen += 1;
      observed.method = req.method;
      observed.url = req.url;
      observed.auth = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        message: '',
        code: 0,
        data: {
          total_size: 1,
          page_num: 0,
          next_page_num: '',
          data: [{ id: 'h1', cpu: { core_count: 16 }, memory: { total_mb: 65536 } }],
        },
      }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;

      // Empty/whitespace token fails closed before any network I/O
      const emptyTokGrant = createScpJanusHostsCaptureGrant({
        scpOrigin: `http://127.0.0.1:${port}`,
        tokenProvider: {
          async getToken() {
            return { tokenId: '   ', tenantId: 't1', expiresAt: '', serviceCatalog: [] };
          },
        },
      });
      await expect(emptyTokGrant.client.getOfficialHosts({
        method: 'GET',
        endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
        path: JANUS_HOSTS_PATH,
      })).rejects.toThrow(/Empty Keystone token/);
      expect(requestsSeen).toBe(0);

      const grant = createScpJanusHostsCaptureGrant({
        scpOrigin: `http://127.0.0.1:${port}/ignored/path?foo=bar`,
        tokenProvider: {
          async getToken() {
            return { tokenId: 'tok-live-test', tenantId: 't1', expiresAt: '', serviceCatalog: [] };
          },
        },
      });
      expect(isJanusHostsCaptureGrant(grant)).toBe(true);

      // Non-GET method or unexpected path refuses before any network I/O
      await expect(grant.client.getOfficialHosts({
        method: 'POST' as 'GET',
        endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
        path: JANUS_HOSTS_PATH,
      })).rejects.toThrow(/Refused non-GET/);
      await expect(grant.client.getOfficialHosts({
        method: 'GET',
        endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
        path: '/janus/20180725/clusters' as typeof JANUS_HOSTS_PATH,
      })).rejects.toThrow(/Refused non-GET/);
      expect(requestsSeen).toBe(0);

      const res = await collectOfficialJanusHostExtras({ grant, collectedAt: WHEN });
      expect(requestsSeen).toBe(1);
      expect(observed).toEqual({
        method: 'GET',
        url: JANUS_HOSTS_PATH,
        auth: 'Token tok-live-test',
      });
      expect(res.report).toEqual({
        status: 'captured',
        getCount: 1,
        endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
      });
      expect(res.extras.find((e) => e.surfaceId === 'host_cpu')?.payload).toEqual({
        presence: 'known',
        data: { kind: 'integer', integer: 16, unit: 'cores' },
      });
      expect(res.extras.find((e) => e.surfaceId === 'host_ram')?.payload).toEqual({
        presence: 'known',
        data: { kind: 'integer', integer: 65536, unit: 'MB' },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
