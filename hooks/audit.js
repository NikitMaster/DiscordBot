'use strict';
// Пишет все события шины хуков в лог (кроме шумных).
const NOISY = new Set(['interaction', 'command:before', 'command:after']);
module.exports = {
  name: 'audit',
  register(ctx) {
    const log = ctx.logger.scope('event');
    ctx.hooks.on('*', (payload, event) => {
      if (NOISY.has(event)) return;
      const brief = {};
      for (const [k, v] of Object.entries(payload || {})) {
        if (v == null || typeof v === 'function') continue;
        if (k === 'error') brief.error = String(v.message || v).slice(0, 200);
        else if (['string', 'number', 'boolean'].includes(typeof v)) brief[k] = typeof v === 'string' ? v.slice(0, 120) : v;
      }
      const tail = Object.entries(brief).map(([k, v]) => `${k}=${v}`).join(' ');
      (event.includes('error') || event.endsWith(':down') || event === 'ai:unavailable' ? log.warn : log.info)(tail ? `${event} · ${tail}`.slice(0, 220) : event, Object.keys(brief).length ? brief : undefined);
    }, { name: 'audit', priority: 0 });
  },
};
