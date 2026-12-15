'use strict';
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const B = require('./balance');

const kindLabel = k => (k === 'active' ? 'активный' : 'пассивный');
function skillLine(s) {
  const rc = B.resourceCost(s);
  const cost = rc ? `расход: ${rc.amount} ${B.RES_LABEL[rc.resource]}` : 'без расхода';
  return `${s.exec ? '⚙️ ' : ''}**${s.name}** · ${kindLabel(s.kind)} · ${B.RARITY_LABEL[B.rarityOf(s)]} · ${B.MECHANICS[s.mechanic]?.label || s.mechanic}${s.power > 1 ? ` ×${s.power}` : ''} · ${cost} · цена ${s.cost} оч.\n${s.description || '—'}`;
}

// Предложение расы/навыка + кнопки «Принять» и «Отложить» (повтор с точной формулировкой)
function proposalMessage(p, userId, title, { aiOk = true } = {}) {
  const e = new EmbedBuilder().setTitle(title || `🧬 ${p.name || 'Ваша раса'}`).setColor(0x5865f2);
  const head = p.templateId ? `📚 Шаблон сообщества · автор **${p.author || '?'}** · использована ${p.uses || 0} раз` : p.name ? `🆕 Новая раса · автор **${p.author || '?'}**` : '';
  e.setDescription([head, p.summary].filter(Boolean).join('\n') || null);
  const before = p.before || {};
  const statLine = B.STATS.filter(k => p.stats[k]).map(k => `${B.STAT_LABEL[k]}: ${before[k] ?? 10} → **${(before[k] ?? 10) + p.stats[k]}** (${p.stats[k] > 0 ? '+' : ''}${p.stats[k]})`).join('\n');
  e.addFields({ name: 'Что меняется в характеристиках', value: statLine || 'без бонусов' });
  const lines = p.slots.map(s => (s ? skillLine(s) : '⬜ **NULL** — слишком сильная способность, слот пуст (заполнить: `/skill fill`)'));
  e.addFields({ name: 'Навыки и механики', value: (lines.join('\n\n') || 'нет').slice(0, 1020) });
  e.addFields({ name: 'Баланс', value: `Очков: ${p.cost} из ${p.budget}` + (p.notes.length ? '\n⚠️ ' + p.notes.join('\n⚠️ ') : '') });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`skill:accept:${userId}`).setLabel('✅ Принять').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`skill:retry:${userId}`).setLabel(aiOk ? '🔁 Отложить, уточнить' : '🔁 Отложить (ИИ недоступен)').setStyle(ButtonStyle.Danger).setDisabled(!aiOk),
  );
  return { embeds: [e], components: [row] };
}
// Заявка админу в ЛС: ИИ ответил не в формате
function caseMessage(c) {
  const t = (x, n) => String(x ?? '').replace(/```/g, "'''").slice(0, n);
  const e = new EmbedBuilder().setTitle(`⚠️ Заявка #${c.id}: ИИ ответил не в формате`).setColor(0xfaa61a)
    .addFields(
      { name: 'Кто', value: `${c.meta?.username || c.authorName} (${c.userId})`, inline: true },
      { name: 'Где', value: c.meta?.guild ? `${c.meta.guild.name} (${c.meta.guild.id})` : 'не определено', inline: true },
      { name: 'Что', value: c.mode === 'skill' ? `навык, слот ${Number(c.slot) + 1}, бюджет ${c.budget}` : 'раса', inline: true },
      { name: 'Причина', value: `ответ не разобран${c.finish ? ` (finish: ${c.finish})` : ''}${c.finish === 'length' ? ' — обрезан по лимиту токенов' : ''}` },
      { name: 'Текст игрока', value: '```\n' + (t(c.text, 900) || '—') + '\n```' },
      { name: 'Ответ ИИ', value: '```\n' + (t(c.raw, 900) || '(пусто)') + '\n```' })
    .setFooter({ text: 'Заявка действует 24 часа. Решение уйдёт игроку.' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`admin:esc:fix:${c.id}`).setLabel('✏️ Исправить ответ ИИ').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`admin:esc:retry:${c.id}`).setLabel('🔁 Повторить с правкой').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`admin:esc:deny:${c.id}`).setLabel('❌ Отклонить').setStyle(ButtonStyle.Danger));
  return { embeds: [e], components: [row] };
}

// ---------- подробное описание навыка/черты (для кнопки «Описание» в /skill и профиля) ----------
const num = v => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));
function modsText(m) { return Object.entries(m || {}).filter(([, v]) => v).map(([k, v]) => `${B.MOD_LABEL[k] || k}: ${v > 0 ? '+' : ''}${num(v)}`).join(', '); }
function specText(store, sp, power = 1) {
  const eff = id => store.effect(id)?.name || id, tgt = t => (t === 'enemy' ? 'на врага' : 'на себя');
  if (sp.type === 'damage') {
    const base = (sp.base || 0) + (sp.perPower || 0) * power;
    return `${sp.school === 'magic' ? 'магический урон (игнорирует броню)' : 'физический урон'}${sp.weapon ? ' оружием' : ''}${base ? ` +${base}` : ''}${sp.stat ? `, плюс модификатор ${B.STAT_LABEL[sp.stat]}` : ''}${sp.hits > 1 ? ` ×${sp.hits} удара` : ''}`
      + (sp.apply ? `; ${sp.apply.chance ?? 100}% наложить «${eff(sp.apply.effect)}» на ${sp.apply.turns || '?'} х.` : '') + (sp.drain ? `; ${Math.round(sp.drain * 100)}% урона возвращается здоровьем` : '');
  }
  if (sp.type === 'heal') return `лечение ${(sp.base || 0) + (sp.perPower || 0) * power}${sp.stat ? ` плюс модификатор ${B.STAT_LABEL[sp.stat]}` : ''}`;
  if (sp.type === 'restore') return 'восстановление: ' + [sp.hp && `${sp.hp} здоровья`, sp.mana && `${sp.mana} маны`, sp.stamina && `${sp.stamina} выносливости`].filter(Boolean).join(', ');
  if (sp.type === 'effect') return `эффект «${eff(sp.effect)}» ${tgt(sp.target)} на ${sp.turns || store.effect(sp.effect)?.turns || '?'} х.${sp.chance && sp.chance < 100 ? ` (шанс ${sp.chance}%)` : ''}`;
  if (sp.type === 'cleanse') return sp.effects === 'all' ? 'снимает все негативные эффекты' : `снимает: ${[].concat(sp.effects).map(eff).join(', ')}`;
  return sp.type;
}
// Полное описание навыка: что он делает, сколько стоит, как работает в бою
function skillDetails(store, s) {
  const mech = B.MECHANICS[s.mechanic], lines = [];
  lines.push(`**${s.name}** · ${kindLabel(s.kind)} · ${B.RARITY_LABEL[B.rarityOf(s)]} · цена ${s.cost} оч.`);
  lines.push(s.description || '—');
  lines.push(`\n**Механика:** ${mech?.label || s.mechanic}${s.power > 1 ? ` ×${s.power}` : ''}${mech?.desc ? `\n_${mech.desc}_` : ''}`);
  if (s.kind === 'passive') {
    const m = {}; for (const [k, v] of Object.entries(mech?.passive || {})) m[k] = v * (s.power || 1);
    for (const [k, v] of Object.entries(s.mods || {})) m[k] = (m[k] || 0) + v;
    const t = modsText(m) + (s.mechanic === 'stat_boost' ? `${Object.keys(m).length ? ', ' : ''}${B.STAT_LABEL[s.stat] || 'характеристика'}: +${s.power || 1}` : '');
    lines.push(`**Работает сама, постоянно:** ${t || 'без числового эффекта (сюжетная особенность)'}`);
  } else {
    const costs = B.costList(s).map(c => `${c.amount} ${B.RES_LABEL[c.resource]}`).join(', ') || 'без расхода';
    lines.push(`**Используется в бою** (кнопка «✨ Навыки»). Расход: ${costs}`);
    if (s.choose?.tag) lines.push(`Нужен предмет в инвентаре: **${s.choose.label || s.choose.tag}** — эффект зависит от выбранного.`);
    else { const sp = [].concat(s.combat ?? mech?.active ?? []); lines.push(sp.length ? 'В бою: ' + sp.map(x => specText(store, x, s.power || 1)).join('; ') : 'Боевого эффекта нет (сюжетный навык).'); }
  }
  if (s.exec) lines.push('⚙️ Есть сюжетный текст-вставка (exec).');
  return lines.join('\n');
}
const traitText = t => `**${t.name}** — ${t.desc}${modsText(t.mods) || (t.stats && Object.keys(t.stats).length) ? `\n_${[t.stats && Object.keys(t.stats).length ? Object.entries(t.stats).map(([k, v]) => `${B.STAT_LABEL[k]} +${v}`).join(', ') : '', modsText(t.mods)].filter(Boolean).join('; ')}_` : ''}`;
module.exports = { proposalMessage, skillLine, caseMessage, skillDetails, specText, modsText, traitText };
