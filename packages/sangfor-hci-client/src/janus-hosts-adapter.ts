import {
  extractOfficialJanusHostExtrasFromPages,
  janusExtrasLiveCollectRefusal,
  OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
  SCP_JANUS_EXTRAS_COLLECT_STATUS,
  type HciInventoryOriginalPresentSurface,
} from './collect-extras.js';
import { httpJson } from './http.js';
import type { TokenProvider } from './token-provider.js';

/**
 * Child adapter for official SCP Janus hosts extras.
 *
 * This is not Keystone and is not added to `HciServiceType`. It does not
 * implement `/janus/v2/public-key` or `/janus/v2/login`. Production
 * `collectInventory` omits the capture grant, so it never GETs Janus.
 * A future authorized read may pass an explicit grant with an injected
 * client (test double or a later captured session).
 */
export const JANUS_HOSTS_PATH = '/janus/20180725/hosts' as const;

export type JanusHostsCaptureRequest = {
  readonly method: 'GET';
  readonly endpoint: typeof OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT;
  readonly path: typeof JANUS_HOSTS_PATH;
};

export type JanusHostsCaptureClient = {
  getOfficialHosts(request: JanusHostsCaptureRequest): Promise<{
    readonly status: number;
    readonly json: unknown;
    readonly latencyMs?: number;
  }>;
};

/** Code-level grant. Not an env flag and not `SANGFOR_ALLOW_REAL_EXECUTION`. */
export type JanusHostsCaptureGrant = {
  readonly kind: 'explicit_janus_hosts_capture';
  readonly client: JanusHostsCaptureClient;
};

export type JanusHostsCollectReport =
  | {
      readonly status: typeof SCP_JANUS_EXTRAS_COLLECT_STATUS;
      readonly getCount: 0;
      readonly reason: 'JANUS_CAPTURE_GATED';
      readonly endpoint: typeof OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT;
    }
  | {
      readonly status: 'captured';
      readonly getCount: number;
      readonly endpoint: typeof OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT;
    }
  | {
      readonly status: 'capture_failed';
      /** Injected GET port attempt count, not proof of network dispatch. */
      readonly getCount: 1;
      readonly reason: 'JANUS_CAPTURE_FAILED';
      readonly endpoint: typeof OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT;
    };

const CAPTURE_REQUEST: JanusHostsCaptureRequest = {
  method: 'GET',
  endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
  path: JANUS_HOSTS_PATH,
};

export function isJanusHostsCaptureGrant(value: unknown): value is JanusHostsCaptureGrant {
  if (typeof value !== 'object' || value === null) return false;
  const grant = value as Partial<JanusHostsCaptureGrant>;
  return grant.kind === 'explicit_janus_hosts_capture'
    && typeof grant.client?.getOfficialHosts === 'function';
}

export function janusHostsCollectRefusal(): Extract<JanusHostsCollectReport, { status: 'capture_gated' }> {
  return { ...janusExtrasLiveCollectRefusal(), getCount: 0 };
}

export interface ScpJanusHostsCaptureOptions {
  /** SCP origin or identity URL (only protocol + host[:port] is used; path/query/userinfo are rejected or stripped). */
  readonly scpOrigin: string;
  readonly tokenProvider: TokenProvider;
  readonly tlsSkipVerify?: boolean;
  readonly timeoutMs?: number;
}

const SCP_TOKEN_AUTH_HEADER = 'Authorization' as const;

/**
 * Construct an explicit, read-only code-level capture grant for official SCP
 * `GET /janus/20180725/hosts` using the SCP `TokenAuth` header scheme.
 *
 * Production `collectInventory` remains `capture_gated` unless the caller
 * explicitly constructs and passes this grant.
 */
export function createScpJanusHostsCaptureGrant(
  options: ScpJanusHostsCaptureOptions,
): JanusHostsCaptureGrant {
  let parsed: URL;
  try {
    parsed = new URL(options.scpOrigin);
  } catch {
    throw new Error('Invalid scpOrigin URL for Janus hosts capture grant.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported scpOrigin protocol for Janus hosts capture grant: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('scpOrigin must not contain embedded credentials.');
  }
  const targetUrl = `${parsed.origin}${JANUS_HOSTS_PATH}`;

  return {
    kind: 'explicit_janus_hosts_capture',
    client: {
      async getOfficialHosts(request: JanusHostsCaptureRequest) {
        if (request.method !== 'GET' || request.path !== JANUS_HOSTS_PATH) {
          throw new Error('Refused non-GET or unexpected path in Janus hosts capture client.');
        }
        const started = performance.now();
        const { tokenId } = await options.tokenProvider.getToken();
        if (typeof tokenId !== 'string' || tokenId.trim().length === 0) {
          throw new Error('Empty Keystone token returned for Janus hosts capture.');
        }
        const headers: Record<string, string> = {
          [SCP_TOKEN_AUTH_HEADER]: `Token ${tokenId.trim()}`,
        };
        const result = await httpJson(targetUrl, {
          method: 'GET',
          headers,
          tlsSkipVerify: options.tlsSkipVerify,
          timeoutMs: options.timeoutMs,
        });
        return {
          status: result.status,
          json: result.json,
          latencyMs: Math.max(1, Math.round(performance.now() - started)),
        };
      },
    },
  };
}

/**
 * GET official hosts only when an explicit capture grant is present.
 * Missing/invalid grant → capture_gated, getCount 0, no client call.
 * `hosts.length !== 1` stays empty extras (no cluster sum).
 */
export async function collectOfficialJanusHostExtras(input: {
  readonly grant?: unknown;
  readonly collectedAt: string;
}): Promise<{
  readonly extras: readonly HciInventoryOriginalPresentSurface[];
  readonly report: JanusHostsCollectReport;
}> {
  if (!isJanusHostsCaptureGrant(input.grant)) {
    return { extras: [], report: janusHostsCollectRefusal() };
  }

  try {
    const result = await input.grant.client.getOfficialHosts(CAPTURE_REQUEST);
    const extras = result.status === 200
      ? extractOfficialJanusHostExtrasFromPages([{
          endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
          payload: result.json,
          latencyMs: typeof result.latencyMs === 'number' && result.latencyMs > 0 ? result.latencyMs : 0,
          collectedAt: input.collectedAt,
        }])
      : [];

    return {
      extras,
      report: {
        status: 'captured',
        getCount: 1,
        endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
      },
    };
  } catch {
    // Preserve successful sibling REST reads; never expose raw transport errors
    // (which may contain credentials), infer extras, or automatically retry.
    return {
      extras: [],
      report: {
        status: 'capture_failed',
        getCount: 1,
        reason: 'JANUS_CAPTURE_FAILED',
        endpoint: OFFICIAL_SCP_JANUS_HOSTS_ENDPOINT,
      },
    };
  }
}
