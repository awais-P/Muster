/**
 * Fixed-window counter kept in memory. Fine for one API instance; replace with Redis
 * when Muster runs more than one instance (see IMPORTANT_NOTES §4).
 */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private limit: number, private windowMs: number) {
    const timer = setInterval(() => this.sweep(), Math.min(windowMs, 60_000));
    timer.unref?.();
  }
  /** Returns true when the key is over the limit (without counting this call). */
  isLimited(key: string, now = Date.now()): boolean {
    const e = this.hits.get(key);
    return !!e && e.resetAt > now && e.count >= this.limit;
  }
  hit(key: string, now = Date.now()): void {
    const e = this.hits.get(key);
    if (!e || e.resetAt <= now) this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
    else e.count++;
  }
  reset(key: string): void { this.hits.delete(key); }
  private sweep(now = Date.now()) { for (const [k, e] of this.hits) if (e.resetAt <= now) this.hits.delete(k); }
}
