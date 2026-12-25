import { httpJson } from './http.js';

// Keystone v2.0 password auth exactly as documented in the official HCI OpenAPI
// guide (auth.tenantName + passwordCredentials -> access.token + serviceCatalog).
// M4 verified this handshake against the real SCP at 10.80.1.104 on 2026-07-02:
// auth + identity/compute/image all worked as documented; the volume service
// was unavailable there (503, cinder/volumev2 backend not deployed on that SCP).
export const HCI_AUTH_CONTRACT_STATUS = 'verified_on_10.80.1.104_2026-07-02';

export interface HciConnectionConfig {
  identityBaseUrl: string;   // e.g. https://{acmp_ip}/openstack/identity/v2.0
  tenantName: string;
  username: string;
  password: string;
  tlsSkipVerify?: boolean;
}

export interface ServiceCatalogEntry { type: string; name: string; publicURL: string; }
export interface TokenState { tokenId: string; tenantId: string; expiresAt: string; serviceCatalog: ServiceCatalogEntry[]; }
export interface TokenProvider { getToken(force?: boolean): Promise<TokenState>; }

const REFRESH_MARGIN_MS = 60_000;

// The session token goes to every catalog endpoint, so the device must not be able
// to redirect it to another host or downgrade it to plaintext. Ports may differ.
function servedByIdentityHost(publicURL: string, identityBaseUrl: string): boolean {
  if (!URL.canParse(publicURL)) return false;
  const service = new URL(publicURL);
  const identity = new URL(identityBaseUrl);
  return service.hostname === identity.hostname && (service.protocol === 'https:' || service.protocol === identity.protocol);
}

export class KeystoneV2TokenProvider implements TokenProvider {
  private cached: TokenState | null = null;
  constructor(private readonly config: HciConnectionConfig) {}

  async getToken(force = false): Promise<TokenState> {
    if (!force && this.cached) {
      const remaining = new Date(this.cached.expiresAt).getTime() - Date.now();
      if (Number.isFinite(remaining) && remaining > REFRESH_MARGIN_MS) return this.cached;
    }
    const res = await httpJson(`${this.config.identityBaseUrl.replace(/\/$/, '')}/tokens`, {
      method: 'POST',
      tlsSkipVerify: this.config.tlsSkipVerify,
      body: { auth: { tenantName: this.config.tenantName, passwordCredentials: { username: this.config.username, password: this.config.password } } },
    });
    if (res.status !== 200) throw new Error(`Keystone auth failed: HTTP ${res.status}`);
    const access = (res.json as { access?: any })?.access;
    const tokenId = access?.token?.id;
    const tenantId = access?.token?.tenant?.id;
    if (typeof tokenId !== 'string' || typeof tenantId !== 'string') {
      throw new Error('Keystone auth response missing token/tenant id (refusing to guess).');
    }
    const catalog: ServiceCatalogEntry[] = Array.isArray(access?.serviceCatalog)
      ? access.serviceCatalog.flatMap((s: any) =>
          Array.isArray(s?.endpoints) && typeof s.endpoints[0]?.publicURL === 'string'
            ? [{ type: String(s.type), name: String(s.name), publicURL: String(s.endpoints[0].publicURL) }]
            : [])
      : [];
    const serviceCatalog = catalog.filter((entry) => servedByIdentityHost(entry.publicURL, this.config.identityBaseUrl));
    this.cached = { tokenId, tenantId, expiresAt: String(access?.token?.expires ?? ''), serviceCatalog };
    return this.cached;
  }
}
