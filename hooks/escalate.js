'use strict';
// ИИ ответил не в формате (после повтора) -> заявка всем админам в личку (services/escalation.js).
module.exports = {
  name: 'escalate',
  register(ctx) {
    ctx.hooks.on('race:format-failed', async (p) => {
      try { await require('../services/escalation').open(ctx, p); }
      catch (e) { ctx.logger.scope('escalate').error('не удалось создать заявку', e); }
    }, { name: 'escalate' });
  },
};
