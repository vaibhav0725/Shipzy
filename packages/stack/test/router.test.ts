import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The router runs in the CloudFront Functions runtime, which provides the `cloudfront` module. Load the shipped file
// as it is, with that import replaced by a stand-in KeyValueStore backed by a plain object.
const source = readFileSync(fileURLToPath(new URL('../edge/router.js', import.meta.url)), 'utf8');

type Store = Record<string, string>;
type Handler = (event: unknown) => Promise<any>;

function routerWith(store: Store): Handler {
  const body = source.replace(/^import cf from 'cloudfront';$/m, '');
  if (body === source) throw new Error('router.js no longer starts with the expected cloudfront import');
  const cf = {
    kvs: () => ({
      get: async (key: string) => {
        if (!(key in store)) throw new Error(`Key ${key} not found`);
        return store[key];
      },
    }),
  };
  return new Function('cf', `${body}\nreturn handler;`)(cf) as Handler;
}

const request = (uri: string, host = 'app.example.com', querystring: Record<string, unknown> = {}) => ({
  request: { uri, querystring, headers: { host: { value: host } } },
});

const TARGET = 'demo/d-20261028T213343-f4abfb';

describe('edge router', () => {
  describe('single-page app (no mode)', () => {
    const handler = routerWith({ 'host:app.example.com': TARGET });

    it.each([
      ['/', '/index.html'],
      ['/about', '/index.html'],
      ['/users/42/edit', '/index.html'],
      ['/about/', '/index.html'],
    ])('serves index.html for the client-side route %s', async (uri, file) => {
      expect((await handler(request(uri))).uri).toBe(`/${TARGET}${file}`);
    });

    it.each(['/assets/app.js', '/favicon.ico', '/static/css/main.3f2a.css'])('keeps the real file %s', async (uri) => {
      expect((await handler(request(uri))).uri).toBe(`/${TARGET}${uri}`);
    });

    it('matches the host case-insensitively', async () => {
      expect((await handler(request('/', 'APP.Example.COM'))).uri).toBe(`/${TARGET}/index.html`);
    });
  });

  it('returns a plain-text 404 for a host with no route', async () => {
    const res = await routerWith({})(request('/', 'nobody.example.com'));
    expect(res.statusCode).toBe(404);
    expect(res.body).toBe('No deployment is live for nobody.example.com');
    expect(res.headers['content-type'].value).toMatch(/^text\/plain/);
  });

  describe('multi-page export, "html" mode', () => {
    const handler = routerWith({ 'host:app.example.com': TARGET, [`mode:${TARGET}`]: 'html' });

    it.each([
      ['/', '/index.html'],
      ['/about', '/about.html'],
      ['/blog/first-post', '/blog/first-post.html'],
      ['/_next/static/chunk.js', '/_next/static/chunk.js'],
    ])('maps %s to %s', async (uri, file) => {
      expect((await handler(request(uri))).uri).toBe(`/${TARGET}${file}`);
    });

    it('redirects a trailing slash away, keeping the query string', async () => {
      const res = await handler(
        request('/about/', 'app.example.com', { a: { value: '1' }, b: { value: 'x', multiValue: [{ value: 'x' }, { value: 'y' }] } }),
      );
      expect(res.statusCode).toBe(308);
      expect(res.headers.location.value).toBe('/about?a=1&b=x&b=y');
    });
  });

  describe('multi-page export with trailingSlash, "dir" mode', () => {
    const handler = routerWith({ 'host:app.example.com': TARGET, [`mode:${TARGET}`]: 'dir' });

    it.each([
      ['/', '/index.html'],
      ['/about/', '/about/index.html'],
      ['/robots.txt', '/robots.txt'],
    ])('maps %s to %s', async (uri, file) => {
      expect((await handler(request(uri))).uri).toBe(`/${TARGET}${file}`);
    });

    it('redirects a path without a slash to the one with it', async () => {
      const res = await handler(request('/about'));
      expect(res.statusCode).toBe(308);
      expect(res.headers.location.value).toBe('/about/');
    });
  });

  it('treats an unknown mode like a single-page app', async () => {
    const handler = routerWith({ 'host:app.example.com': TARGET, [`mode:${TARGET}`]: 'something-new' });
    expect((await handler(request('/about'))).uri).toBe(`/${TARGET}/index.html`);
  });
});
