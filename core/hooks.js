'use strict';
// Шина хуков («паутина»): любой модуль может слушать и порождать события.
// Событие '*' получает все события. Ошибка в одном слушателе не ломает остальных.
const logger = require('./logger').scope('hooks');

class Hooks {
  constructor() { this.listeners = new Map(); }

  // on(event, fn, { name, priority }) -> функция отписки. Меньший priority вызывается раньше.
  on(event, fn, { name = fn.name || 'anon', priority = 100 } = {}) {
    const list = this.listeners.get(event) || [];
    const item = { fn, name, priority };
    list.push(item);
    list.sort((a, b) => a.priority - b.priority);
    this.listeners.set(event, list);
    return () => this.off(event, fn);
  }

  off(event, fn) {
    const list = this.listeners.get(event);
    if (list) this.listeners.set(event, list.filter(i => i.fn !== fn));
  }

  // Последовательно вызывает слушателей. Слушатель может изменить payload.
  // Если слушатель вернёт { cancel: true }, цепочка останавливается, emit вернёт cancelled=true.
  async emit(event, payload = {}) {
    const result = { event, payload, cancelled: false, errors: [] };
    const lists = [...(this.listeners.get(event) || []), ...(event === '*' ? [] : this.listeners.get('*') || [])];
    for (const { fn, name } of lists) {
      try {
        const r = await fn(payload, event);
        if (r && r.cancel) { result.cancelled = true; break; }
      } catch (err) {
        result.errors.push({ name, err });
        logger.error(`listener "${name}" failed on "${event}"`, err);
      }
    }
    return result;
  }

  count() { let n = 0; for (const l of this.listeners.values()) n += l.length; return n; }
  events() { return [...this.listeners.keys()]; }
}
module.exports = Hooks;
