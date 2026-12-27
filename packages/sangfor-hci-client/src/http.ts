import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { request as httpRequest } from 'node:http';
import { checkServerIdentity, rootCertificates } from 'node:tls';

// Zero-dependency JSON HTTP helper (no undici/axios). TLS verification is only
// skipped when a caller explicitly opts in. Devices with self-signed certificates
// are trusted by listing their certificates in SANGFOR_DEVICE_CA_FILE (PEM): an
// exact match is accepted even when the certificate names another host, because
// appliance certificates rarely carry the address they are reached at.
function deviceTrust(): RequestOptions {
  const path = process.env.SANGFOR_DEVICE_CA_FILE?.trim();
  if (!path) return {};
  const pems = readFileSync(path, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (!pems) throw new Error(`SANGFOR_DEVICE_CA_FILE contains no certificate: ${path}`);
  const pinned = new Set(pems.map((pem) => new X509Certificate(pem).fingerprint256));
  return {
    ca: [...rootCertificates, ...pems],
    allowPartialTrustChain: true,
    checkServerIdentity: (hostname, certificate) =>
      pinned.has(certificate.fingerprint256) ? undefined : checkServerIdentity(hostname, certificate),
  };
}

export interface HttpJsonResult { status: number; json: unknown; text: string; readonly setCookie?: readonly string[]; }

export function httpJson(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown; form?: URLSearchParams; tlsSkipVerify?: boolean; timeoutMs?: number } = {},
): Promise<HttpJsonResult> {
  const u = new URL(url);
  const isHttps = u.protocol === 'https:';
  const payload = opts.form?.toString() ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  return new Promise((resolve, reject) => {
    const req = (isHttps ? httpsRequest : httpRequest)(
      {
        hostname: u.hostname.replace(/^\[|\]$/g, ''),
        port: u.port ? Number(u.port) : (isHttps ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        method: opts.method ?? 'GET',
        headers: {
          'content-type': opts.form ? 'application/x-www-form-urlencoded' : 'application/json',
          ...(payload !== undefined ? { 'content-length': Buffer.byteLength(payload) } : {}),
          ...opts.headers,
        },
        ...(!isHttps ? {} : opts.tlsSkipVerify ? { rejectUnauthorized: false } : deviceTrust()),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('error', reject);
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = null; }
          resolve({ status: res.statusCode ?? 0, json, text, ...(opts.form && { setCookie: res.headers['set-cookie'] }) });
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(opts.timeoutMs ?? 15_000, () => req.destroy(new Error(`HTTP timeout: ${opts.method ?? 'GET'} ${url}`)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}
