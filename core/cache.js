'use strict';
// Кэш с TTL и ограничением размера (самые старые вытесняются).
class Cache {
  constructor({ ttlMs = 60_000, max = 1000 } = {}) {
    this.ttlMs = ttlMs; this.max = max;
    this.map = new Map();
    this.hits = 0; this.misses = 0;
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) { this.misses++; return undefined; }
    if (e.exp < Date.now()) { this.map.delete(key); this.misses++; return undefined; }
    this.hits++;
    return e.val;
  }
  set(key, val, ttlMs = this.ttlMs) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { val, exp: Date.now() + ttlMs });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return val;
  }
  del(key) { return this.map.delete(key); }
  delPrefix(prefix) { for (const k of [...this.map.keys()]) if (k.startsWith(prefix)) this.map.delete(k); }
  async getOrLoad(key, loader, ttlMs) {
    const c = this.get(key);
    if (c !== undefined) return c;
    return this.set(key, await loader(), ttlMs);
  }
  sweep() { const now = Date.now(); for (const [k, e] of this.map) if (e.exp < now) this.map.delete(k); }
  stats() { return { size: this.map.size, hits: this.hits, misses: this.misses }; }
}
module.exports = Cache;
