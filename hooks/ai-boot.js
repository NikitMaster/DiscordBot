'use strict';
// Запуск ИИ-слоя после старта бота (не блокирует остальные хуки bot:ready).
module.exports = {
  name: 'ai-boot',
  register(ctx) {
    ctx.hooks.on('bot:ready', () => { ctx.ai.init().catch(e => ctx.logger.scope('ai').error('init failed', e)); }, { name: 'ai-boot', priority: 300 });
  },
};
