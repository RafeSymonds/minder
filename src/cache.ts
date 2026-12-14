// A small time-based cache for slow lookups (Cloudflare API calls, Homebrew,
// sidecar containers). Concurrent callers share one in-flight request.
export class TtlCache<T> {
  private entries = new Map<string, { value: T; at: number }>();
  private inflight = new Map<string, Promise<T>>();
  private ttlMs: number;
  private now: () => number;

  constructor(ttlMs: number, now: () => number = () => Date.now()) {
    this.ttlMs = ttlMs;
    this.now = now;
  }

  async get(key: string, load: () => Promise<T>, force = false): Promise<T> {
    const hit = this.entries.get(key);
    if (!force && hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = load()
      .then((value) => {
        this.entries.set(key, { value, at: this.now() });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  peek(key: string): T | undefined {
    return this.entries.get(key)?.value;
  }

  clear(): void {
    this.entries.clear();
  }
}
