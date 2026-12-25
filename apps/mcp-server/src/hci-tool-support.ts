import { HciClient, KeystoneV2TokenProvider, type HciInventoryCollection, type TokenProvider } from '../../../packages/sangfor-hci-client/src/index.js';
import { isLoopbackTarget } from '../../../packages/shared/src/device-tool-args.js';

function firstConfigured(...values: unknown[]): string | undefined {
  return values.map((value) => String(value ?? '').trim()).find((value) => value !== '');
}

export function hciConnection(args: Record<string, unknown> = {}) {
  const identityBaseUrl = firstConfigured(args.identityBaseUrl, process.env.SANGFOR_HCI_IDENTITY_URL)
    ?? 'http://127.0.0.1:3400/openstack/identity/v2.0';
  const mock = isLoopbackTarget(identityBaseUrl);
  return {
    identityBaseUrl,
    tenantName: firstConfigured(args.tenantName, process.env.SANGFOR_HCI_TENANT) ?? 'lab',
    username: firstConfigured(args.username, process.env.SANGFOR_HCI_USER) ?? (mock ? 'admin' : undefined),
    password: firstConfigured(args.password, process.env.SANGFOR_HCI_PASSWORD) ?? (mock ? 'mock-password' : undefined),
    host: new URL(identityBaseUrl).hostname,
  };
}

const CREDENTIALS_REQUIRED = 'HCI_CREDENTIALS_REQUIRED: username, password가 없어 접속하지 않았습니다';

export function hciClientFor(args: Record<string, unknown> = {}) {
  const cfg = hciConnection(args);
  const { username, password } = cfg;
  const tokens: TokenProvider = username !== undefined && password !== undefined
    ? new KeystoneV2TokenProvider({ ...cfg, username, password })
    : { getToken: async () => { throw new Error(CREDENTIALS_REQUIRED); } };
  return { client: new HciClient(tokens), cfg };
}

export function hciReadClientFor(args: Record<string, unknown> = {}) {
  const connection = hciClientFor(args);
  if (connection.cfg.username === undefined || connection.cfg.password === undefined) throw new Error(CREDENTIALS_REQUIRED);
  return connection;
}

export function hciUnreadableError(collection: HciInventoryCollection): { error: string } | Record<string, never> {
  const unread = Object.entries(collection).filter(([, surface]) => surface.status !== 'complete' && surface.status !== 'partial');
  if (unread.length === 0) return {};
  return { error: `device query failed: ${unread.map(([name, surface]) => `${name}=${surface.reason ?? surface.status}`).join(', ')}` };
}

export function hciAuthorityReferences() {
  const manifestPath = process.env.SANGFOR_CAPABILITY_EVIDENCE_MANIFEST;
  const validationContextPath = process.env.SANGFOR_CAPABILITY_EVIDENCE_CONTEXT;
  const evidenceRoot = process.env.SANGFOR_CAPABILITY_EVIDENCE_ROOT;
  const ledgerPath = process.env.SANGFOR_CAPABILITY_PROMOTION_LEDGER_PATH;
  if (!manifestPath || !validationContextPath || !evidenceRoot || !ledgerPath) return undefined;
  return { manifestPath, validationContextPath, evidenceRoot, ledgerPath };
}
