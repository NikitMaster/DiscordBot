'use strict';
// ИИ-слой: словарь провайдеров -> варианты (модель × ключ), проверка живых, цепочка запасных.
// Все провайдеры говорят по OpenAI-совместимому API (POST <endpoint>/chat/completions).
// Порядок вариантов: провайдер -> модель -> ключ. Пока ключ не упрётся в лимит, берём его; потом следующий ключ той же модели.
function createAi({ config, hooks, logger, retryDelayMs = 1500 }) {
  const log = logger.scope('ai');
  let variants = [];
  const state = new Map();       // id -> { alive: null|true|false, until, err, ms }
  const disabled = new Set();    // отключённые провайдеры (управление в /admin)
  const downProviders = new Set();
  let last = null;
  let ready = false;

  const now = () => Date.now();
  const brief = msgs => msgs.map(m => ({ role: m.role, content: String(m.content).slice(0, 1500) }));

  function build() {
    const out = [];
    for (const [name, p] of Object.entries(config.providers)) {
      for (const model of p.models) {
        const keys = p.keys.length ? p.keys : [null];
        keys.forEach((key, i) => out.push({ id: `${name}/${model}#${key === null ? 'nokey' : 'k' + (i + 1)}`, provider: name, model, key, endpoint: p.endpoint }));
      }
    }
    variants = out;
    for (const v of out) if (!state.has(v.id)) state.set(v.id, { alive: null, until: 0, err: null, ms: null });
    for (const id of [...state.keys()]) if (!out.some(v => v.id === id)) state.delete(id);
  }

  function redact(text) {
    let t = String(text ?? '');
    for (const p of Object.values(config.providers)) for (const k of p.keys) if (k.length > 6) t = t.split(k).join('***');
    return t;
  }

  const usable = v => !disabled.has(v.provider) && state.get(v.id).until <= now();

  function fail(kind, message, cooldownMs, status) {
    return Object.assign(new Error(message), { kind, cooldownMs, status });
  }

  async function call(v, messages, { maxTokens = 1024, temperature = 0.8, timeoutMs = 60_000, allowEmpty = false } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (v.key) headers.Authorization = `Bearer ${v.key}`;
    const t0 = now();
    let res;
    try {
      res = await fetch(v.endpoint + '/chat/completions', {
        method: 'POST', headers,
        body: JSON.stringify({ ...(config.providers[v.provider]?.extra || {}), model: v.model, messages, max_tokens: maxTokens, temperature }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw fail('network', e.name === 'TimeoutError' ? 'таймаут' : redact(e.message), 30_000);
    }
    const raw = await res.text();
    let json; try { json = JSON.parse(raw); } catch {}
    if (!res.ok) {
      const msg = redact(json?.error?.message || (Array.isArray(json) && json[0]?.error?.message) || raw.slice(0, 200) || `HTTP ${res.status}`);
      const st = res.status;
      if (st === 429) {
        const ra = Number(res.headers.get('retry-after'));
        const daily = /per day|daily|quota/i.test(msg);
        throw fail('limit', msg, ra > 0 ? ra * 1000 : daily ? 60 * 60_000 : 60_000, st);
      }
      if (st === 401 || st === 403 || (st === 400 && /api key/i.test(msg))) throw fail('auth', msg, 30 * 60_000, st);
      if (st === 404) throw fail('model', msg, 30 * 60_000, st);
      if (st === 400) throw fail('bad_request', msg, 0, st); // вина запроса, а не провайдера
      throw fail('server', msg, 30_000, st);
    }
    const text = json?.choices?.[0]?.message?.content;
    if (!json?.choices?.length) throw fail('server', 'пустой ответ без choices', 30_000, res.status);
    if (!allowEmpty && !(typeof text === 'string' && text.trim())) throw fail('empty', 'модель вернула пустой текст', 30_000, res.status);
    return { text: text || '', ms: now() - t0, usage: json.usage || null, finish: json.choices?.[0]?.finish_reason || null };
  }

  async function markOk(v, ms) {
    const st = state.get(v.id);
    st.alive = true; st.until = 0; st.err = null; st.ms = ms;
    if (downProviders.delete(v.provider)) await hooks.emit('provider:up', { provider: v.provider, variant: v.id });
  }

  async function markFail(v, err) {
    const st = state.get(v.id);
    st.alive = false; st.until = now() + (err.cooldownMs || 30_000); st.err = `${err.kind}${err.status ? ' ' + err.status : ''}: ${err.message}`.slice(0, 200);
    await hooks.emit('ai:error', { variant: v.id, kind: err.kind, status: err.status, error: new Error(st.err) });
    const p = v.provider;
    if (!downProviders.has(p) && !variants.some(x => x.provider === p && usable(x))) {
      downProviders.add(p);
      await hooks.emit('provider:down', { provider: p, reason: st.err });
    }
  }

  // Проверка: короткий запрос каждому варианту. only: 'unknown' — только не проверенные.
  async function check({ only } = {}) {
    for (const v of variants) {
      if (disabled.has(v.provider)) continue;
      if (only === 'unknown' && state.get(v.id).alive !== null) continue;
      try { const r = await call(v, [{ role: 'user', content: 'Reply with OK' }], { maxTokens: 32, timeoutMs: 20_000, allowEmpty: true }); await markOk(v, r.ms); }
      catch (err) { await markFail(v, err); }
    }
    const alive = variants.filter(v => state.get(v.id).alive === true).length;
    log.info(`check: живых ${alive} из ${variants.length}`);
    return { alive, total: variants.length };
  }

  async function init() {
    build();
    if (config.providersError) log.warn(config.providersError);
    if (!variants.length) { log.warn('ИИ не настроен: PROVIDERS пуст'); ready = true; return; }
    const r = await check();
    ready = true;
    await hooks.emit('ai:ready', r);
  }

  async function reload() { build(); if (variants.length) await check({ only: 'unknown' }); }

  async function chat(messages, opts = {}) {
    if (!variants.length) throw Object.assign(new Error('ИИ не настроен (PROVIDERS пуст)'), { code: 'AI_UNAVAILABLE' });
    let list = variants.filter(usable);
    if (!list.length) { await check(); list = variants.filter(usable); } // всё лежит: одна перепроверка
    const errors = [];
    for (const v of list) {
      if (!usable(v)) continue;
      await hooks.emit('ai:request', { variant: v.id, messages: messages.length });
      try {
        let r;
        try { r = await call(v, messages, opts); }
        catch (e1) { // 503/сеть часто разовые: одна быстрая повторная попытка до того, как менять модель
          if (e1.kind !== 'server' && e1.kind !== 'network') throw e1;
          await new Promise(res => setTimeout(res, retryDelayMs)); r = await call(v, messages, opts);
        }
        await markOk(v, r.ms);
        if (last && last !== v.id) await hooks.emit('ai:switched', { from: last, to: v.id });
        last = v.id;
        await hooks.emit('ai:response', { variant: v.id, ms: r.ms, usage: r.usage });
        log.info(`запрос ${opts.tag || ''} → ${v.id} ок · ${r.ms} мс · токенов ${r.usage?.total_tokens ?? '?'}`, { variant: v.id, ms: r.ms, usage: r.usage, finish: r.finish, tag: opts.tag, prompt: brief(messages), response: String(r.text).slice(0, 1500) });
        return { text: r.text, variant: v.id, ms: r.ms, usage: r.usage, finish: r.finish };
      } catch (err) {
        if (err.kind === 'bad_request') throw err;
        errors.push(`${v.id}: ${err.kind}`);
        log.warn(`запрос ${opts.tag || ''} → ${v.id} ОШИБКА ${err.kind}${err.status ? ' ' + err.status : ''}: ${String(err.message).slice(0, 150)}`, { variant: v.id, kind: err.kind, status: err.status, tag: opts.tag, error: redact(err.message), prompt: brief(messages) });
        await markFail(v, err);
      }
    }
    await hooks.emit('ai:unavailable', { errors });
    throw Object.assign(new Error('Нет доступных ИИ-моделей: ' + (errors.join('; ') || 'все на паузе')), { code: 'AI_UNAVAILABLE' });
  }

  function status() {
    return variants.map(v => {
      const st = state.get(v.id);
      const s = disabled.has(v.provider) ? 'disabled' : st.alive === null ? 'unknown' : st.alive && st.until <= now() ? 'ok' : st.until > now() ? 'down' : 'recheck';
      return { id: v.id, provider: v.provider, model: v.model, state: s, cooldownSec: Math.max(0, Math.ceil((st.until - now()) / 1000)), err: st.err, ms: st.ms };
    });
  }

  const available = () => variants.some(usable);
  return { init, reload, chat, check, status, available, enable: p => disabled.delete(p), disable: p => disabled.add(p),
    get ready() { return ready; }, get current() { return last; } };
}
module.exports = createAi;
