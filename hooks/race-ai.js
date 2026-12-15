'use strict';
// Когда создан персонаж со своей расой: ИИ-агент (с инструментами через хуки) предлагает эффекты расы,
// игроку приходит список с кнопками «Принять / Отказать».
module.exports = {
  name: 'race-ai',
  register(ctx) {
    const log = ctx.logger.scope('race-ai');
    const key = id => `char:${id}`;

    ctx.hooks.on('character:created', async ({ userId, character, interaction }) => {
      if (!character.race?.custom || !interaction) return;
      const ui = require('../services/ui');
      let placeholder = null;
      try { placeholder = await interaction.followUp({ content: '⏳ ИИ-мастер изучает вашу расу…' }); } catch {}
      try {
        const p = character.race.templateId
          ? await ctx.race.previewTemplate(userId, character.race.templateId)
          : await ctx.race.proposeRace(userId, character.race.text, { authorName: interaction.user.username, meta: require('../services/escalation').metaOf(interaction) });
        await ctx.db.set(ctx.config.charCollection, key(userId), { race: { ...character.race, name: p.name || character.race.name, status: 'proposed', summary: p.summary } });
        await interaction.followUp(ui.proposalMessage(p, userId, undefined, { aiOk: ctx.ai.available() }));
      } catch (err) {
        let msg0 = null;
        log.warn(`race proposal failed for ${userId}: ${err.message}`);
        if (err.caseId) msg0 = `ИИ ответил не в том формате. Заявка #${err.caseId} передана администратору — подправленный вариант придёт сюда или в личные сообщения.`;
        let msg = 'Не получилось разобрать расу. Попробуйте позже: /skill → «Пересоздать расу»';
        if (err.code === 'INJECTION' || err.code === 'COOLDOWN') msg = err.message;
        if (msg0) msg = msg0;
        if (err.code === 'NOT_FOUND') msg = err.message;
        if (err.code === 'AI_UNAVAILABLE') msg = 'ИИ сейчас недоступен. Повторите позже: /skill → «Пересоздать расу»';
        if (err.code === 'INJECTION') await ctx.db.set(ctx.config.charCollection, key(userId), { race: { ...character.race, status: 'rejected' } }).catch(() => {});
        await interaction.followUp({ content: `⚠️ ${msg}` }).catch(() => {});
      } finally {
        if (placeholder) await interaction.deleteReply(placeholder.id).catch(() => {});
      }
    }, { name: 'race-ai' });
  },
};
