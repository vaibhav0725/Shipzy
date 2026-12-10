import { describe, expect, it } from 'vitest';
import { isSignInPath, RateLimiter } from '../src/hosted/rate-limit.js';

describe('RateLimiter', () => {
  it('allows the limit within the window, then refuses with a retry time', () => {
    const limiter = new RateLimiter({ limit: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) expect(limiter.take('1.2.3.4', 1_000 + i).ok).toBe(true);
    const refused = limiter.take('1.2.3.4', 2_000);
    expect(refused).toEqual({ ok: false, retryAfter: 59 });
  });

  it('counts each address on its own', () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 60_000 });
    expect(limiter.take('a', 0).ok).toBe(true);
    expect(limiter.take('b', 0).ok).toBe(true);
    expect(limiter.take('a', 1).ok).toBe(false);
  });

  it('allows requests again once the window has passed', () => {
    const limiter = new RateLimiter({ limit: 2, windowMs: 1_000 });
    limiter.take('a', 0);
    limiter.take('a', 100);
    expect(limiter.take('a', 500).ok).toBe(false);
    expect(limiter.take('a', 1_001).ok).toBe(true);
  });

  it('does not let refused requests extend the block', () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 1_000 });
    limiter.take('a', 0);
    for (let t = 100; t < 1_000; t += 100) expect(limiter.take('a', t).ok).toBe(false);
    expect(limiter.take('a', 1_001).ok).toBe(true);
  });

  it('forgets the least recently seen addresses beyond its size', () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 2 });
    limiter.take('a', 0);
    limiter.take('b', 1);
    limiter.take('c', 2); // a is forgotten
    expect(limiter.take('a', 3).ok).toBe(true);
    expect(limiter.take('c', 4).ok).toBe(false);
  });
});

describe('isSignInPath', () => {
  it('covers only the two OAuth routes', () => {
    expect(isSignInPath('/auth/login')).toBe(true);
    expect(isSignInPath('/auth/callback')).toBe(true);
    for (const path of ['/auth/logout', '/auth/ping', '/', '/api/jobs', '/auth/login/x']) expect(isSignInPath(path)).toBe(false);
  });
});
