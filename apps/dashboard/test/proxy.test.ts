import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSession, SESSION_COOKIE } from '../lib/auth';
import { COOKIE, proxy } from '../proxy';

const TOKEN = 'launch-token-1234567890';

function req(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const host = new URL(url).host;
  return new NextRequest(url, { method: init.method ?? 'GET', headers: { host, ...init.headers } });
}

afterEach(() => vi.unstubAllEnvs());

describe('local dashboard', () => {
  beforeEach(() => {
    vi.stubEnv('SHIPZY_HOSTED', '');
    vi.stubEnv('SHIPZY_DASH_TOKEN', TOKEN);
    vi.stubEnv('PORT', '4173');
  });

  it('refuses everything when it was not started by the CLI', () => {
    vi.stubEnv('SHIPZY_DASH_TOKEN', '');
    expect(proxy(req('http://127.0.0.1:4173/')).status).toBe(503);
  });

  it('exchanges the launch token for a cookie and drops it from the address', () => {
    const res = proxy(req(`http://127.0.0.1:4173/projects?token=${TOKEN}&tab=domains`));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://127.0.0.1:4173/projects?tab=domains');
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain(`${COOKIE}=${TOKEN}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=strict/i);
  });

  it('lets a request with the cookie through', () => {
    const res = proxy(req('http://127.0.0.1:4173/api/projects', { headers: { cookie: `${COOKIE}=${TOKEN}` } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it.each([
    ['no token or cookie', {}],
    ['a wrong cookie', { cookie: `${COOKIE}=nope` }],
  ])('refuses %s', (_label, headers) => {
    expect(proxy(req('http://127.0.0.1:4173/api/projects', { headers })).status).toBe(401);
  });

  it('refuses a wrong token', () => {
    expect(proxy(req('http://127.0.0.1:4173/?token=wrong')).status).toBe(401);
  });

  it('refuses another Host, so a rebinding DNS name cannot reach it', () => {
    const res = proxy(
      new NextRequest('http://127.0.0.1:4173/api/projects', { headers: { host: 'evil.example.com:4173', cookie: `${COOKIE}=${TOKEN}` } }),
    );
    expect(res.status).toBe(403);
  });

  it('refuses a write from another origin, even with the cookie', () => {
    const headers = { cookie: `${COOKIE}=${TOKEN}`, origin: 'https://evil.example.com' };
    expect(proxy(req('http://127.0.0.1:4173/api/jobs', { method: 'POST', headers })).status).toBe(403);
    expect(proxy(req('http://127.0.0.1:4173/api/jobs', { method: 'POST', headers: { cookie: `${COOKIE}=${TOKEN}` } })).status).toBe(403);
  });

  it('allows a same-origin write', () => {
    const headers = { cookie: `${COOKIE}=${TOKEN}`, origin: 'http://127.0.0.1:4173' };
    expect(proxy(req('http://127.0.0.1:4173/api/jobs', { method: 'POST', headers })).status).toBe(200);
  });
});

describe('hosted dashboard', () => {
  const HOST = 'abc123def.lambda-url.us-east-1.on.aws';
  const url = (path: string) => `https://${HOST}${path}`;

  beforeEach(() => {
    vi.stubEnv('SHIPZY_HOSTED', '1');
    vi.stubEnv('SHIPZY_SESSION_SECRET', 'session-secret');
    vi.stubEnv('SHIPZY_ALLOWED_USERS', 'Octocat, hubot');
  });

  it('sends a signed-out visitor to sign in, and refuses the API', () => {
    const page = proxy(req(url('/projects')));
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toBe(url('/auth/login'));
    expect(proxy(req(url('/api/projects'))).status).toBe(401);
  });

  it('lets an allowed user with a valid session through, with protective headers', () => {
    const res = proxy(req(url('/api/projects'), { headers: { cookie: `${SESSION_COOKIE}=${makeSession('octocat')}` } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses a session for someone no longer on the list', () => {
    const cookie = `${SESSION_COOKIE}=${makeSession('mallory')}`;
    expect(proxy(req(url('/api/projects'), { headers: { cookie } })).status).toBe(401);
  });

  it('refuses a tampered session', () => {
    const [payload, mac] = makeSession('octocat').split('.');
    const forged = Buffer.from(JSON.stringify({ u: 'octocat', exp: Date.now() + 1e12 })).toString('base64url');
    expect(payload).not.toBe(forged);
    const cookie = `${SESSION_COOKIE}=${forged}.${mac}`;
    expect(proxy(req(url('/api/projects'), { headers: { cookie } })).status).toBe(401);
  });

  it('refuses an expired session', () => {
    const now = Date.now();
    const cookie = `${SESSION_COOKIE}=${makeSession('octocat')}`;
    vi.spyOn(Date, 'now').mockReturnValue(now + 13 * 3600_000);
    expect(proxy(req(url('/api/projects'), { headers: { cookie } })).status).toBe(401);
  });

  it('refuses every session when no session secret is loaded', () => {
    const cookie = `${SESSION_COOKIE}=${makeSession('octocat')}`;
    vi.stubEnv('SHIPZY_SESSION_SECRET', '');
    expect(proxy(req(url('/api/projects'), { headers: { cookie } })).status).toBe(401);
  });

  it('refuses an unexpected Host, and allows the owner\'s custom domain', () => {
    expect(proxy(req('https://evil.example.com/auth/login')).status).toBe(403);
    vi.stubEnv('SHIPZY_PUBLIC_HOST', 'dash.example.com');
    expect(proxy(req('https://dash.example.com/auth/login')).status).toBe(200);
  });

  it('does not offer the local-only routes', () => {
    const cookie = `${SESSION_COOKIE}=${makeSession('octocat')}`;
    expect(proxy(req(url('/api/fs?path=/'), { headers: { cookie } })).status).toBe(404);
    expect(proxy(req(url('/api/github/session'), { headers: { cookie } })).status).toBe(404);
  });

  it('refuses a cross-origin write', () => {
    const headers = { cookie: `${SESSION_COOKIE}=${makeSession('octocat')}`, origin: 'https://evil.example.com' };
    expect(proxy(req(url('/api/jobs'), { method: 'POST', headers })).status).toBe(403);
  });
});
