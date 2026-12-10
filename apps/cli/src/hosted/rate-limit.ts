// A limit on sign-in attempts per address for the hosted dashboard's web function. It is kept in the memory of each
// function instance, so it slows a flood down rather than counting exactly across instances: enough to stop someone
// hammering the OAuth endpoints from one address, with no extra AWS resources.

export interface RateLimitOptions {
  /** requests allowed per address within the window */
  limit: number;
  windowMs: number;
  /** addresses tracked at most; the oldest are forgotten first */
  maxKeys?: number;
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly opts: RateLimitOptions) {}

  /** Records a request and says whether it may go ahead; `retryAfter` is in seconds. */
  take(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfter: number } {
    const since = now - this.opts.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (recent.length >= this.opts.limit) {
      this.hits.set(key, recent);
      return { ok: false, retryAfter: Math.max(1, Math.ceil((recent[0]! + this.opts.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.delete(key); // re-insert so the map stays ordered by last use
    this.hits.set(key, recent);
    const max = this.opts.maxKeys ?? 10_000;
    while (this.hits.size > max) this.hits.delete(this.hits.keys().next().value!);
    return { ok: true };
  }
}

/** The sign-in routes: starting a sign-in, and GitHub's redirect back. */
export const isSignInPath = (path: string): boolean => path === '/auth/login' || path === '/auth/callback';
