'use strict';
// Периодический пинг БД. Смена состояния порождает db:up / db:down (их будет ловить ИИ-слой и админ-оповещения).
let timer = null;
module.exports = {
  name: 'health',
  register(ctx) {
    if (timer) clearInterval(timer);
    timer = setInterval(() => ctx.db.ping().catch(() => {}), 60_000);
    timer.unref();
    ctx.hooks.on('bot:ready', () => ctx.db.ping(), { name: 'health-initial' });
  },
};
