import { constants, generateKeyPairSync, privateDecrypt, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assertBindSafety } from '../packages/shared/src/http-exposure.js';
import { HciConsoleError, withHciConsole } from '@sangfor/hci-client';
import * as transport from '../packages/sangfor-hci-client/src/http.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const modulus = Buffer.from(publicKey.export({ format: 'jwk' }).n ?? '', 'base64url').toString('hex');
const username = 'reader+test&ops';
const password = randomBytes(16).toString('hex');
const secret = randomBytes(32).toString('hex');
const token = randomBytes(16).toString('hex');
const cookie = randomBytes(16).toString('base64');
const sensitive = [password, secret, token, cookie];
const failure = JSON.stringify({ success: 0, message: sensitive.join(' ') });
const ticket = 'POST /vapi/extjs/access/ticket';
const logout = 'POST /vapi/extjs/access/logout';

async function fakeConsole() {
  const paths: string[] = [];
  const state = {
    status: 200, body: JSON.stringify({ success: 1, data: { version: '6.11' } }),
    refusal: 200, dropLogout: false, loggedOut: false,
    ticketData: { CSRFPreventionToken: token, password_remain_days: 17 } as unknown,
  };
  const server = createServer(async (req, res) => {
    const path = `${req.method} ${req.url}`;
    paths.push(path);
    const ok = (data: unknown) => res.end(JSON.stringify({ success: 1, data }));
    if (path === 'GET /login') return res.end(`<script>var config={RSAModulus : "${modulus}"}</script>`);
    if (path === 'GET /vapi/json/access/secret') return ok({ secret });
    const form = new URLSearchParams(await text(req));
    const isForm = req.headers['content-type']?.startsWith('application/x-www-form-urlencoded');
    if (path === ticket) {
      const ciphertext = form.get('password') ?? '';
      if (!isForm || form.get('username') !== username || form.get('hardware') !== ''
        || form.get('certinfo') !== '' || form.get('secret') !== secret || !/^[a-f0-9]{512}$/i.test(ciphertext)) {
        return res.writeHead(400).end(failure);
      }
      const decrypted = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(ciphertext, 'hex'));
      if (decrypted.toString() !== password + secret) return res.writeHead(state.refusal).end(failure);
      res.setHeader('Set-Cookie', ['other=ignored', `LoginAuthCookie=${cookie}; Secure; HttpOnly; Path=/`]);
      return ok(state.ticketData ?? undefined);
    }
    if (req.headers.cookie !== `LoginAuthCookie=${cookie}` || req.headers.csrfpreventiontoken !== token
      || req.headers['x-requested-with'] !== 'XMLHttpRequest' || req.headers['accept-language'] !== 'en_US') {
      return res.writeHead(401).end(failure);
    }
    if (path === logout) {
      state.loggedOut = Boolean(isForm && form.get('userid') === username);
      if (state.dropLogout) return res.destroy();
      return ok(null);
    }
    return res.writeHead(state.status).end(state.body);
  });
  assertBindSafety('127.0.0.1', undefined);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new TypeError('Expected TCP listener');
  const config = { baseUrl: `http://127.0.0.1:${address.port}`, username, password };
  return { config, paths, state, server };
}

let fake: Awaited<ReturnType<typeof fakeConsole>>;
beforeEach(async () => { fake = await fakeConsole(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>(resolve => fake.server.close(() => resolve()));
});

it('encrypts password plus challenge and reads authenticated data with password lifetime', async () => {
  const result = await withHciConsole(fake.config, async reader => ({
    days: reader.passwordRemainDays, data: await reader.read('version'),
  }));
  expect(result).toEqual({ days: 17, data: { version: '6.11' } });
});

it.each([200, 401])('never retries a refused password (HTTP %i)', async status => {
  fake.state.refusal = status;
  const result = withHciConsole({ ...fake.config, password: password + 'wrong' }, async () => 'unexpected');
  await expect(result).rejects.toMatchObject({ code: 'AUTH_REFUSED' });
  expect(fake.paths).toEqual(['GET /login', 'GET /vapi/json/access/secret', ticket]);
});

it('attempts authenticated logout even on callback failure and preserves the original error', async () => {
  fake.state.dropLogout = true;
  const original = new RangeError('callback failed');
  await expect(withHciConsole(fake.config, async () => { throw original; })).rejects.toBe(original);
  expect(fake.state.loggedOut).toBe(true);
});

it('logs out of a session whose login response is unusable', async () => {
  fake.state.ticketData = null;
  await expect(withHciConsole(fake.config, async () => 0)).rejects.toMatchObject({ code: 'SCHEMA_CHANGED' });
  expect(fake.paths.filter(path => path === ticket)).toHaveLength(1);
  expect(fake.paths).toContain(logout);
});

it('keeps the callback result when logout disconnects', async () => {
  fake.state.dropLogout = true;
  await expect(withHciConsole(fake.config, async () => 42)).resolves.toBe(42);
  expect(fake.state.loggedOut).toBe(true);
});

it.each([
  [403, failure, 'FORBIDDEN'],
  [200, failure, 'HTTP_ERROR'],
  [200, `<html>${sensitive.join(' ')}</html>`, 'SCHEMA_CHANGED'],
] as const)('maps HTTP %i to a typed failure without exposing response secrets (case %#)', async (status, body, code) => {
  Object.assign(fake.state, { status, body });
  const error: unknown = await withHciConsole(fake.config, reader => reader.read('licenses')).catch(e => e);
  expect(error).toBeInstanceOf(HciConsoleError);
  expect(error).toMatchObject({ code });
  for (const value of sensitive) expect(String(error)).not.toContain(value);
});

it('only contacts the fixed console paths and never marks alerts read', async () => {
  await withHciConsole({ ...fake.config, baseUrl: `${fake.config.baseUrl}/ignored?query` }, async reader => {
    await reader.read('alertsMerged');
    await reader.read('alertsRaw', { start: 400, limit: 100 });
    await reader.read('licenses');
    await reader.read('clusterStatus');
    await reader.read('version');
    await expect(Reflect.apply(reader.read, reader, ['/vapi/extjs/other'])).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  expect(fake.paths).toEqual([
    'GET /login', 'GET /vapi/json/access/secret', ticket,
    'GET /vapi/extjs/log/alert/all?mark_read=0&distinct=1&order_filed=urgent_type&direct=DESC&start=0&limit=200',
    'GET /vapi/extjs/log/alert/all?mark_read=0&distinct=0&order_filed=start&direct=DESC&start=400&limit=100',
    'GET /vapi/extjs/cluster/sn?is_all=1', 'GET /vapi/extjs/cluster/status', 'GET /vapi/extjs/version', logout,
  ]);
});

it('refuses non-loopback plaintext before transport dispatch', async () => {
  const dispatch = vi.spyOn(transport, 'httpJson').mockRejectedValue(new TypeError('network prohibited'));
  const config = { ...fake.config, baseUrl: 'http://127.0.0.1.example.invalid' };
  await expect(withHciConsole(config, async () => 0)).rejects.toMatchObject({ code: 'PLAINTEXT_REFUSED' });
  expect(dispatch).not.toHaveBeenCalled();
});

it('does not include credentials reflected in ticket refusal messages', async () => {
  const config = { ...fake.config, password: password + 'wrong' };
  const error: unknown = await withHciConsole(config, async () => 0).catch(e => e);
  expect(error).toBeInstanceOf(HciConsoleError);
  for (const value of sensitive) expect(String(error)).not.toContain(value);
});
