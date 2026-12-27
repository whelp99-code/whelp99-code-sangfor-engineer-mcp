import { constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { z } from 'zod';
import { httpJson, type HttpJsonResult } from './http.js';

const paths = {
  alertsMerged: '/vapi/extjs/log/alert/all?mark_read=0&distinct=1&order_filed=urgent_type&direct=DESC',
  alertsRaw: '/vapi/extjs/log/alert/all?mark_read=0&distinct=0&order_filed=start&direct=DESC',
  licenses: '/vapi/extjs/cluster/sn?is_all=1',
  clusterStatus: '/vapi/extjs/cluster/status',
  version: '/vapi/extjs/version',
} as const;

export type HciConsoleSurface = keyof typeof paths;
type Page = { readonly start: number; readonly limit: number };
type Config = { readonly baseUrl: string; readonly username: string; readonly password: string };
export interface HciConsoleReader {
  readonly passwordRemainDays: number | null;
  read(surface: HciConsoleSurface, page?: Page): Promise<unknown>;
}

type Code = 'AUTH_REFUSED' | 'TLS_UNTRUSTED' | 'UNREACHABLE' | 'TIMEOUT'
  | 'FORBIDDEN' | 'HTTP_ERROR' | 'SCHEMA_CHANGED' | 'PLAINTEXT_REFUSED';
export class HciConsoleError extends Error {
  readonly name = 'HciConsoleError';
  constructor(readonly code: Code) { super(code); }
}

function consoleOrigin(baseUrl: string): string {
  if (!URL.canParse(baseUrl)) throw new HciConsoleError('UNREACHABLE');
  const url = new URL(baseUrl);
  if (url.username || url.password) throw new HciConsoleError('AUTH_REFUSED');
  if (url.protocol === 'https:') return url.origin;
  // Pin localhost rather than trusting a DNS answer for a plaintext connection.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const loopback = url.hostname === '[::1]' || (isIPv4(url.hostname) && url.hostname.startsWith('127.'));
  if (url.protocol !== 'http:' || !loopback) throw new HciConsoleError('PLAINTEXT_REFUSED');
  return url.origin;
}

async function send(url: string, headers?: Record<string, string>, form?: URLSearchParams) {
  try {
    return await httpJson(url, { method: form ? 'POST' : 'GET', headers, form });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code === 'ETIMEDOUT' || (error instanceof Error && error.message.startsWith('HTTP timeout:'))) {
      throw new HciConsoleError('TIMEOUT');
    }
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|ENOENT|EACCES/.test(code)
      || (error instanceof Error && error.message.startsWith('SANGFOR_DEVICE_CA_FILE'))) {
      throw new HciConsoleError('TLS_UNTRUSTED');
    }
    throw new HciConsoleError('UNREACHABLE');
  }
}

function checkStatus(status: number) {
  if (status === 403) throw new HciConsoleError('FORBIDDEN');
  if (status !== 200) throw new HciConsoleError('HTTP_ERROR');
}

const envelope = z.object({ success: z.number(), data: z.unknown().optional() });
const challenge = z.object({ secret: z.string().regex(/^[a-f0-9]{64}$/i) });
const session = z.object({
  CSRFPreventionToken: z.string().regex(/^[!-~]+$/),
  password_remain_days: z.number().nullish(),
});

function dataOf(response: HttpJsonResult, ticket = false): unknown {
  if (ticket && response.status !== 200) throw new HciConsoleError('AUTH_REFUSED');
  checkStatus(response.status);
  const body = envelope.safeParse(response.json);
  if (!body.success) throw new HciConsoleError('SCHEMA_CHANGED');
  if (body.data.success !== 1) throw new HciConsoleError(ticket ? 'AUTH_REFUSED' : 'HTTP_ERROR');
  if (body.data.data === undefined) throw new HciConsoleError('SCHEMA_CHANGED');
  return body.data.data;
}

function encrypt(modulus: string, plaintext: string): string {
  try {
    const n = Buffer.from(modulus, 'hex').toString('base64url');
    const key = createPublicKey({ format: 'jwk', key: { kty: 'RSA', n, e: 'AQAB' } });
    return publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(plaintext)).toString('hex');
  } catch (error) {
    if (error instanceof Error) throw new HciConsoleError('SCHEMA_CHANGED');
    throw new HciConsoleError('AUTH_REFUSED');
  }
}

function readPath(surface: HciConsoleSurface, page: Page = { start: 0, limit: 200 }): string {
  if (typeof surface !== 'string' || !Object.hasOwn(paths, surface)) throw new HciConsoleError('FORBIDDEN');
  if (surface !== 'alertsMerged' && surface !== 'alertsRaw') return paths[surface];
  const { start, limit } = page;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1) {
    throw new HciConsoleError('FORBIDDEN');
  }
  return `${paths[surface]}&start=${start}&limit=${limit}`;
}

export async function withHciConsole<T>(
  { baseUrl, username, password }: Config, run: (reader: HciConsoleReader) => Promise<T>,
): Promise<T> {
  const origin = consoleOrigin(baseUrl);
  const login = await send(`${origin}/login`);
  checkStatus(login.status);
  const modulus = /\bRSAModulus\s*:\s*["'](?:00)?([89a-f][a-f0-9]{511})["']/i.exec(login.text)?.[1];
  if (!modulus) throw new HciConsoleError('SCHEMA_CHANGED');
  const parsed = challenge.safeParse(dataOf(await send(`${origin}/vapi/json/access/secret`)));
  if (!parsed.success) throw new HciConsoleError('SCHEMA_CHANGED');
  const { secret } = parsed.data;
  const form = new URLSearchParams({
    username, password: encrypt(modulus, password + secret), hardware: '', certinfo: '', secret,
  });
  const ticket = await send(`${origin}/vapi/extjs/access/ticket`, undefined, form);
  const auth = session.safeParse(dataOf(ticket, true));
  const cookie = ticket.setCookie?.find(value => value.startsWith('LoginAuthCookie='))?.split(';')[0];
  const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest', 'Accept-Language': 'en_US' };
  if (cookie) headers.Cookie = cookie;
  if (auth.success) headers.CSRFPreventionToken = auth.data.CSRFPreventionToken;
  try {
    if (!auth.success || !cookie || cookie === 'LoginAuthCookie=') throw new HciConsoleError('SCHEMA_CHANGED');
    return await run({
      passwordRemainDays: auth.data.password_remain_days ?? null,
      async read(surface, page) {
        return dataOf(await send(origin + readPath(surface, page), headers));
      },
    });
  } finally {
    // Cleanup is best effort: even a dropped connection must preserve the callback outcome.
    await Promise.allSettled([send(`${origin}/vapi/extjs/access/logout`, headers, new URLSearchParams({ userid: username }))]);
  }
}
