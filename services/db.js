'use strict';
// Клиент HTTP API «канал как БД» (см. API.txt) с кэшем, повторами и событиями хуков.
const MAX_DOC = 4096;
const HIST_KEEP = 3;

function createDb({ config, cache, hooks, logger }) {
  const log = logger.scope('db');
  let alive = null; // null = ещё не проверяли

  async function raw(path, body, { retries = 2, timeoutMs = 130_000 } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (config.dbToken) headers.Authorization = `Bearer ${config.dbToken}`;
    let last;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(config.dbUrl + path, {
          method: body ? 'POST' : 'GET',
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
        if (res.status >= 500) throw Object.assign(new Error(json.error || `HTTP ${res.status}`), { retryable: true });
        if (!json.ok) throw Object.assign(new Error(json.error || 'API error'), { retryable: false });
        return json;
      } catch (err) {
        last = err;
        const retryable = err.retryable !== false; // сеть/таймаут/5xx — повторяем
        if (!retryable || attempt === retries) break;
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
      }
    }
    log.error(`${path} failed`, last);
    await hooks.emit('db:error', { path, error: last });
    throw last;
  }

  // Защита от поломки: документ должен влезать в сообщение (~4096 с заголовком).
  function assertSize(data, key) {
    const size = JSON.stringify(data).length + (key ? key.length : 0) + 60;
    if (size > MAX_DOC) throw new Error(`Документ "${key}" слишком большой: ~${size} из ${MAX_DOC}`);
    return size;
  }

  async function get(collection, key) {
    const ck = `db:${collection}:${key}`;
    const hit = cache.get(ck);
    if (hit !== undefined) return hit;
    const r = await raw(`/api/find?collection=${encodeURIComponent(collection)}&q=${encodeURIComponent(key)}`);
    const doc = (r.docs || []).find(d => d.key === key) || null;
    cache.set(ck, doc, 60_000);
    return doc; // { mid, key, data, ... } или null
  }

  // ---- версии и откат -------------------------------------------------------
  // Каждый документ получает _v (счётчик) и _ts. Перед перезаписью предыдущая версия
  // копируется в коллекцию "<имя>_history" под ключом "<key>#<v>"; хранятся последние HIST_KEEP.
  const histCol = c => `${c}_history`;
  const verOf = d => (d && d.data && d.data._v) || 0;

  async function history(collection, key) {
    const docs = await find(histCol(collection), key + '#');
    return docs.filter(d => d.key.startsWith(key + '#'))
      .map(d => ({ v: Number(d.key.slice(key.length + 1)), ts: d.data._ts || 0, key: d.key, data: d.data }))
      .filter(h => Number.isFinite(h.v)).sort((a, b) => b.v - a.v);
  }

  async function snapshot(collection, key, doc) {
    try {
      await raw('/api/insert', { collection: histCol(collection), key: `${key}#${verOf(doc)}`, data: doc.data }, { retries: 1 });
      const all = await history(collection, key);
      for (const h of all.slice(HIST_KEEP)) await raw('/api/remove', { collection: histCol(collection), key: h.key }, { retries: 0 }).catch(() => {});
    } catch (err) {
      log.warn(`snapshot ${collection}/${key} не сохранён, продолжаем без истории`, err);
    }
  }

  // set(collection, key, data, { replace, expectVersion })
  //  - по умолчанию data сливается с существующим документом
  //  - replace: документ заменяется целиком; при сбое записи возвращается прежняя версия
  //  - expectVersion: защита от одновременной правки (иначе ошибка CONFLICT)
  async function set(collection, key, data, { replace = false, expectVersion } = {}) {
    const { _v, _ts, ...clean } = data;
    const existing = await get(collection, key);
    const cur = verOf(existing);
    if (expectVersion !== undefined && expectVersion !== cur) {
      await hooks.emit('db:conflict', { collection, key, expected: expectVersion, actual: cur });
      throw Object.assign(new Error(`Конфликт версий ${collection}/${key}: ожидалась ${expectVersion}, сейчас ${cur}`), { code: 'CONFLICT' });
    }
    const full = { ...(existing && !replace ? existing.data : {}), ...clean, _v: cur + 1, _ts: Date.now() };
    assertSize(full, key);

    if (!existing) {
      await raw('/api/insert', { collection, key, data: full });
    } else {
      await snapshot(collection, key, existing);
      if (replace) {
        await raw('/api/remove', { collection, key });
        try {
          await raw('/api/insert', { collection, key, data: full });
        } catch (err) {
          log.error(`replace ${collection}/${key} не удался, откат`, err);
          try { await raw('/api/insert', { collection, key, data: existing.data }); await hooks.emit('db:rollback', { collection, key, reason: err.message }); }
          catch (e2) { log.error(`ОТКАТ ${collection}/${key} НЕ УДАЛСЯ, версия лежит в ${histCol(collection)}`, e2); await hooks.emit('db:rollback-failed', { collection, key }); }
          cache.del(`db:${collection}:${key}`);
          throw err;
        }
      } else {
        await raw('/api/update', { collection, key, patch: { ...clean, _v: cur + 1, _ts: full._ts } });
      }
    }
    cache.del(`db:${collection}:${key}`);
    await hooks.emit('db:write', { collection, key, created: !existing, version: cur + 1 });
    return { key, version: cur + 1 };
  }

  async function rollback(collection, key, version) {
    const h = await get(histCol(collection), `${key}#${version}`);
    if (!h) throw new Error(`Версия ${version} для ${collection}/${key} не найдена`);
    const r = await set(collection, key, h.data, { replace: true });
    await hooks.emit('db:restored', { collection, key, from: version, to: r.version });
    return r;
  }

  async function remove(collection, key) {
    const r = await raw('/api/remove', { collection, key });
    cache.del(`db:${collection}:${key}`);
    await hooks.emit('db:write', { collection, key, removed: true });
    return r;
  }

  async function find(collection, q = '') {
    const r = await raw(`/api/find?collection=${encodeURIComponent(collection)}&q=${encodeURIComponent(q)}`);
    return r.docs || [];
  }

  // Пинг: /health не требует токена. Событие только при смене состояния.
  async function ping() {
    const t = Date.now();
    let ok = false, error = null;
    try {
      const res = await fetch(config.dbUrl + '/health', { signal: AbortSignal.timeout(8000) });
      ok = res.ok && (await res.json()).ok === true;
    } catch (e) { error = e.message; }
    const ms = Date.now() - t;
    if (alive !== ok) {
      const was = alive; alive = ok;
      await hooks.emit(ok ? 'db:up' : 'db:down', { ms, error, was });
    }
    return { ok, ms, error };
  }

  return { get, set, remove, find, history, rollback, ping, raw, MAX_DOC, get alive() { return alive; } };
}

module.exports = createDb;
