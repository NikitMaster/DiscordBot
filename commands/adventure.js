'use strict';
// /adventure — подземелья и бой. Всё в одной команде: меню, выбор подземелья, обучение (можно пропустить), бой, снаряжение.
// Кнопки боя: ⚔ Бить · ✨ Навыки (только активные) · 🎒 Инвентарь (недоступен, если нечего использовать) · 🏃 Побег (20%, растёт с каждой попыткой).
const {
  MessageFlags, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const B = require('../services/balance');
const S = require('../services/stats');
const inv = require('../services/inventory');

const EPH = MessageFlags.Ephemeral;
const data = new SlashCommandBuilder().setName('adventure').setDescription('Приключения: подземелья, бой, обучение, снаряжение');
const key = id => `char:${id}`;
const btn = (id, label, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style).setDisabled(disabled);
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const bar = (v, max, n = 10) => { const f = max > 0 ? Math.round(Math.max(0, Math.min(1, v / max)) * n) : 0; return '█'.repeat(f) + '░'.repeat(n - f); };
const trunc = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
const rarityIcon = { common: '⚪', uncommon: '🟢', rare: '🔵', epic: '🟣', legendary: '🟠' };
const itemName = (ctx, id) => { const it = ctx.store.item(id); return it ? `${rarityIcon[it.rarity] || ''} ${it.name}` : id; };

// ---------- меню ----------
async function menu(ctx, user, char, note = '') {
  const adv = ctx.adventure, uid = user.id, run = adv.getRun(uid);
  const v = adv.makeView(char), d = S.derive(ctx.store, v), R = ctx.store.rules(), here = ctx.store.city(char.loc || ctx.store.startCity());
  const e = new EmbedBuilder().setTitle(`🗺 Приключения · ${char.name}`).setColor(0x5865f2)
    .setDescription((note ? note + '\n\n' : '') + `📍 ${here ? `${here.icon} ${here.name}` : '—'}\nУровень **${v.level}** · опыт ${v.xp}/${S.xpNeed(v.level, R)} \`${bar(v.xp, S.xpNeed(v.level, R))}\`\n`
      + `❤️ ${v.res.hp}/${d.max.hp} · 💧 ${v.res.mana}/${d.max.mana} · ⚡ ${v.res.stamina}/${d.max.stamina} · 💰 ${v.gold || 0}\n`
      + `⚔ ${d.gear.weapon.name} (${d.gear.weapon.min}–${d.gear.weapon.max}) · 🛡 ${d.gear.armorName || 'без брони'}`
      + (run ? `\n\n▶ **Есть незавершённый забег:** «${run.dungeon.name}», комната ${Math.max(0, run.room) + 1}/${run.dungeon.rooms.length}.` : ''));
  const dungeons = ctx.store.listDungeons().filter(x => (v.level || 1) >= (x.minLevel || 1) && (!x.city || x.city === here?.id));
  const comps = [];
  if (!run && dungeons.length) comps.push(row(new StringSelectMenuBuilder().setCustomId(`adventure:dsel:${uid}`).setPlaceholder('🕳 Выбрать подземелье')
    .addOptions(dungeons.slice(0, 25).map(x => ({ label: x.name.slice(0, 100), description: trunc((x.tutorial ? 'Обучение · ' : '') + (x.desc || ''), 100), value: x.id })))));
  comps.push(row(btn(`adventure:cont:${uid}`, '▶ Продолжить забег', ButtonStyle.Primary, !run), btn(`adventure:eq:${uid}`, '🛡 Снаряжение', ButtonStyle.Secondary, !!run), btn(`town:home:${uid}`, '🏙 Город'), btn('profile:open:0:0', '👤 Профиль')));
  if (!dungeons.length && !run) e.setFooter({ text: 'В этом городе нет подходящих подземелий. Отправляйтесь в другой город: /town → Дорога.' });
  return { content: '', embeds: [e], components: comps };
}

function dungeonIntro(ctx, uid, dg, char) {
  const done = !!(char.adv || {})[dg.id], rw = dg.rewards || {};
  const e = new EmbedBuilder().setTitle(`🕳 ${dg.name}`).setColor(0x2b2d31)
    .setDescription(`${dg.intro || dg.desc || ''}\n\nКомнат: **${dg.rooms.length}**${dg.tutorial ? ' · режим обучения: поражение ничего не стоит' : ''}`)
    .addFields({ name: 'Награда за прохождение', value: (done && rw.once ? '_уже получена_' : `⭐ ${rw.xp || 0} опыта, 💰 ${rw.gold || 0}${(rw.items || []).length ? ', ' + rw.items.map(r => `${ctx.store.item(r.item)?.name || r.item} ×${r.qty || 1}`).join(', ') : ''}${rw.achievement ? '\n🏆 ' + (ctx.store.rules().achievements?.[rw.achievement]?.name || rw.achievement) : ''}`) });
  const buttons = [btn(`adventure:go:${uid}:${dg.id}`, '▶ Начать', ButtonStyle.Success)];
  if (dg.tutorial) buttons.push(btn(`adventure:skip:${uid}:${dg.id}`, '⏭ Пропустить обучение', ButtonStyle.Secondary));
  buttons.push(btn(`adventure:home:${uid}`, '← Назад'));
  return { content: '', embeds: [e], components: [row(...buttons)] };
}

// ---------- бой ----------
function fightPayload(ctx, run) {
  const uid = run.uid, st = run.combat, p = st.player, room = run.dungeon.rooms[run.room], cb = ctx.combat;
  const e = new EmbedBuilder().setColor(0xed4245).setTitle(`⚔ ${run.dungeon.name} · ${room.title} (${run.room + 1}/${run.dungeon.rooms.length})`);
  const head = [];
  if (st.round === 1 && !run.shownIntro?.has(run.room)) { (run.shownIntro = run.shownIntro || new Set()).add(run.room); head.push(`*${room.text || ''}*`); if (run.notes?.length) head.push(run.notes.join('\n')); if (room.hint) head.push(room.hint); if (st.dark) head.push('🌑 **Темно:** без тёмного зрения меткость ниже.'); }
  e.setDescription((head.join('\n\n') || null));
  e.addFields({ name: `🧑 ${p.name} · ур.${p.level}`, value: `❤️ \`${bar(p.hp, p.max.hp)}\` ${p.hp}/${p.max.hp}\n💧 \`${bar(p.mana, p.max.mana)}\` ${p.mana}/${p.max.mana} · ⚡ \`${bar(p.sta, p.max.stamina)}\` ${p.sta}/${p.max.stamina}${cb.effText(p).length ? '\n' + cb.effText(p).join(' · ') : ''}` });
  for (const en of st.enemies) {
    const state = en.fled ? '🏃 сбежал' : en.hp <= 0 ? '☠️ повержен' : `❤️ \`${bar(en.hp, en.max.hp)}\` ${en.hp}/${en.max.hp}${cb.effText(en).length ? '\n' + cb.effText(en).join(' · ') : ''}`;
    e.addFields({ name: `${en.icon} ${en.name} · ур.${en.level}`, value: state, inline: st.enemies.length > 1 });
  }
  e.addFields({ name: 'Ход боя', value: trunc(st.log.slice(-7).join('\n') || '—', 1000) });
  e.setFooter({ text: `Раунд ${st.round} · шанс побега ${cb.fleeChance(st)}%` });

  const skills = cb.activeSkills(run.view), items = cb.usableItems(run.view);
  const menu = run.menu || null; let comps;
  if (menu === 'skills') {
    comps = [row(new StringSelectMenuBuilder().setCustomId(`adventure:sk:${uid}`).setPlaceholder('Выберите навык').addOptions(skills.slice(0, 25).map(s => {
      const chk = cb.skillCostCheck(st, run.view, s), c = chk.costs.map(x => `${x.amount} ${B.RES_LABEL[x.resource]}`).join(', ') || 'бесплатно';
      return { label: s.name.slice(0, 100), description: trunc(`${chk.ok ? '' : '⛔ '}${c} · ${s.description || ''}`, 100), value: s.id };
    }))), row(btn(`adventure:back:${uid}`, '← Назад'))];
  } else if (menu && menu.startsWith('choose:')) {
    const sk = skills.find(s => s.id === menu.slice(7));
    comps = [row(new StringSelectMenuBuilder().setCustomId(`adventure:ch:${uid}:${sk?.id || ''}`).setPlaceholder(sk?.choose?.label || 'Выберите предмет')
      .addOptions(cb.choices(run.view, sk || {}).slice(0, 25).map(x => ({ label: (ctx.store.item(x.id)?.name || x.id).slice(0, 100), description: trunc(ctx.store.item(x.id)?.desc || '', 100), value: x.id })))), row(btn(`adventure:back:${uid}`, '← Назад'))];
  } else if (menu === 'items') {
    comps = [row(new StringSelectMenuBuilder().setCustomId(`adventure:it:${uid}`).setPlaceholder('Выберите предмет').addOptions(items.slice(0, 25).map(x => ({
      label: `${ctx.store.item(x.id).name} ×${x.qty || 1}`.slice(0, 100), description: trunc(ctx.store.item(x.id).desc || '', 100), value: x.id })))), row(btn(`adventure:back:${uid}`, '← Назад'))];
  } else {
    comps = [row(btn(`adventure:atk:${uid}`, '⚔ Бить', ButtonStyle.Danger), btn(`adventure:skl:${uid}`, '✨ Навыки', ButtonStyle.Primary, !skills.length),
      btn(`adventure:inv:${uid}`, '🎒 Инвентарь', ButtonStyle.Secondary, !items.length), btn(`adventure:flee:${uid}`, `🏃 Побег (${cb.fleeChance(st)}%)`, ButtonStyle.Secondary, st.noFlee))];
  }
  return { content: '', embeds: [e], components: comps };
}

function clearedPayload(ctx, run, last) {
  const room = run.dungeon.rooms[run.room], st = run.combat;
  const e = new EmbedBuilder().setColor(0x57f287).setTitle(`✅ Комната пройдена: ${room.title}`).setDescription([...run.last, '', '**Бой:**', trunc(st.log.slice(-5).join('\n'), 900)].join('\n'));
  const p = st.player; e.addFields({ name: 'Состояние', value: `❤️ ${p.hp}/${p.max.hp} · 💧 ${p.mana}/${p.max.mana} · ⚡ ${p.sta}/${p.max.stamina}` });
  return { content: '', embeds: [e], components: [row(btn(`adventure:next:${run.uid}`, '➡ Дальше', ButtonStyle.Success), btn(`adventure:leave:${run.uid}`, '🚪 Выйти из подземелья'))] };
}
function retryPayload(ctx, run) {
  return { content: '', embeds: [new EmbedBuilder().setColor(0xfaa61a).setTitle('💫 Вы без сознания').setDescription(run.last.join('\n'))], components: [row(btn(`adventure:retry:${run.uid}`, '🔁 Попробовать снова', ButtonStyle.Primary), btn(`adventure:leave:${run.uid}`, '🚪 Выйти'))] };
}
function summaryPayload(ctx, uid, res, title) {
  const colors = { complete: 0x57f287, skipped: 0x5865f2, fled: 0xfaa61a, left: 0x99aab5, defeat: 0xed4245 };
  const names = { complete: '🏁 Подземелье пройдено', skipped: '⏭ Обучение пропущено', fled: '🏃 Побег', left: '🚪 Выход', defeat: '☠️ Поражение' };
  const e = new EmbedBuilder().setColor(colors[res.outcome] || 0x5865f2).setTitle(title || names[res.outcome] || 'Итоги').setDescription(res.lines.join('\n') || '—');
  if (res.acc && (res.acc.xp || res.acc.gold)) e.addFields({ name: 'За забег', value: `⭐ ${res.acc.xp} опыта · 💰 ${res.acc.gold} · побеждено врагов: ${res.acc.kills}${Object.keys(res.acc.items).length ? '\n🎁 ' + Object.entries(res.acc.items).map(([id, q]) => `${ctx.store.item(id)?.name || id} ×${q}`).join(', ') : ''}` });
  return { content: '', embeds: [e], components: [row(btn(`adventure:home:${uid}`, '🏠 В меню', ButtonStyle.Primary), btn(`town:home:${uid}`, '🏙 Город'), btn('profile:open:0:0', '👤 Профиль'))] };
}

// Что показать для забега в его текущей фазе
function phasePayload(ctx, run) {
  if (run.phase === 'cleared') return clearedPayload(ctx, run);
  if (run.phase === 'retry') return retryPayload(ctx, run);
  return fightPayload(ctx, run);
}

// ---------- снаряжение ----------
function equipPayload(ctx, uid, char) {
  const it = (slot, label) => {
    const list = (char.inventory || []).filter(x => x.id && ctx.store.item(x.id)?.type === slot);
    const opts = [{ label: '— снять —', value: 'none', description: 'Ничего не надевать' }, ...list.slice(0, 24).map(x => { const i = ctx.store.item(x.id); const st = slot === 'weapon' ? `${i.weapon.min}–${i.weapon.max}, ${i.weapon.stat === 'dex' ? 'Ловкость' : 'Сила'}` : `защита ${i.armor.def}`; return { label: i.name.slice(0, 100), description: trunc(`${st} · ${i.desc || ''}`, 100), value: x.id, default: char.equip?.[slot] === x.id }; })];
    return new StringSelectMenuBuilder().setCustomId(`adventure:eq${slot === 'weapon' ? 'w' : 'a'}:${uid}`).setPlaceholder(label).addOptions(opts);
  };
  const cur = slot => (char.equip?.[slot] ? ctx.store.item(char.equip[slot])?.name : '—');
  const e = new EmbedBuilder().setTitle('🛡 Снаряжение').setDescription(`⚔ Оружие: **${cur('weapon')}**\n🛡 Броня: **${cur('armor')}**\n\nОружие определяет, чем вы бьёте кнопкой «Бить»; броня снижает физический урон.`).setColor(0x5865f2);
  return { content: '', embeds: [e], components: [row(it('weapon', '⚔ Оружие')), row(it('armor', '🛡 Броня')), row(btn(`adventure:home:${uid}`, '← Назад'))] };
}

// ---------- обработчики ----------
async function execute(i, ctx) {
  const doc = await ctx.db.get(ctx.config.charCollection, key(i.user.id));
  if (!doc) return i.reply({ content: 'У вас нет персонажа: /character.', flags: EPH });
  return i.reply({ ...(await menu(ctx, i.user, doc.data)), flags: EPH });
}

async function handleComponent(i, ctx) {
  const [, act, uid, arg] = i.customId.split(':');
  if (i.user.id !== uid) return i.reply({ content: 'Это меню другого игрока. Откройте своё: /adventure.', flags: EPH });
  const adv = ctx.adventure, cb = ctx.combat, col = ctx.config.charCollection;
  await i.deferUpdate();
  const out = payload => i.editReply(payload);
  const warn = text => i.followUp({ content: text, flags: EPH });
  const doc = await ctx.db.get(col, key(uid));
  if (!doc) return out({ content: 'Персонаж не найден: /character.', embeds: [], components: [] });
  const char = doc.data;
  let run = adv.getRun(uid);

  // --- навигация вне боя ---
  if (act === 'home') return out(await menu(ctx, i.user, char));
  if (act === 'dsel') { const dg = ctx.store.dungeon(i.values[0]); return dg ? out(dungeonIntro(ctx, uid, dg, char)) : warn('Подземелье не найдено.'); }
  if (act === 'skip') {
    if (run) return warn('Сначала завершите текущий забег.');
    try { const r = await adv.skip(uid, char, arg); return out(summaryPayload(ctx, uid, r)); } catch (e) { return warn(`⚠️ ${e.message}`); }
  }
  if (act === 'go') {
    if (run) return out(phasePayload(ctx, run));
    try { run = adv.startRun(uid, char, arg); } catch (e) { return warn(`⚠️ ${e.message}`); }
    adv.enterRoom(run, 0); run.menu = null; return out(fightPayload(ctx, run));
  }
  if (act === 'eq') return out(equipPayload(ctx, uid, char));
  if (act === 'eqw' || act === 'eqa') {
    if (run) return warn('Во время забега менять снаряжение нельзя.');
    const slot = act === 'eqw' ? 'weapon' : 'armor', v = i.values[0];
    try { const eq = await adv.equip(uid, char, slot, v === 'none' ? null : v); return out(equipPayload(ctx, uid, { ...char, equip: eq })); } catch (e) { return warn(`⚠️ ${e.message}`); }
  }

  // --- далее нужен активный забег ---
  if (!run) return out({ content: '⌛ Забег не найден (завершён, устарел или бот перезапускался). Откройте /adventure.', embeds: [], components: [] });
  if (run.busy) return warn('Подождите, предыдущее действие ещё обрабатывается.');
  adv.touch(run);
  if (act === 'cont') return out(phasePayload(ctx, run));
  if (run.phase === 'ending') { run.busy = true; try { const r = await adv.finish(run, run.pendingOutcome); return out(summaryPayload(ctx, uid, r)); } catch (e) { return warn('⚠️ БД не отвечает, попробуйте нажать ещё раз.'); } finally { run.busy = false; } }

  run.busy = true;
  try {
    // навигация по забегу
    if (act === 'next') { if (run.phase !== 'cleared') return await out(phasePayload(ctx, run)); adv.enterRoom(run); run.menu = null; return await out(fightPayload(ctx, run)); }
    if (act === 'retry') { if (run.phase !== 'retry') return await out(phasePayload(ctx, run)); adv.enterRoom(run, run.room); run.menu = null; return await out(fightPayload(ctx, run)); }
    if (act === 'leave') return await end(run, 'left');
    if (run.phase !== 'fight' || run.combat.over) return await out(phasePayload(ctx, run));

    // меню боя
    if (act === 'back') { run.menu = null; return await out(fightPayload(ctx, run)); }
    if (act === 'skl') { run.menu = 'skills'; return await out(fightPayload(ctx, run)); }
    if (act === 'inv') { run.menu = 'items'; return await out(fightPayload(ctx, run)); }

    // действия, расходующие ход
    let r;
    if (act === 'atk') r = cb.attack(run.combat);
    else if (act === 'flee') r = cb.flee(run.combat);
    else if (act === 'it') r = cb.useItem(run.combat, run.view, i.values[0]);
    else if (act === 'sk' || act === 'ch') {
      const sid = act === 'sk' ? i.values[0] : arg, sk = cb.activeSkills(run.view).find(s => s.id === sid);
      if (!sk) return warn('Навык недоступен.');
      if (act === 'sk' && sk.choose?.tag) {
        const chk = cb.skillCostCheck(run.combat, run.view, sk); if (!chk.ok) return warn(`⛔ ${sk.name}: ${chk.why}`);
        run.menu = `choose:${sk.id}`; return await out(fightPayload(ctx, run));
      }
      const info = { name: run.view.name, level: run.view.level, stats: S.derive(ctx.store, run.view).final };
      r = await cb.useSkill(run.combat, run.view, sid, act === 'ch' ? i.values[0] : null, s => ctx.skills.use(s, info));
    }
    if (r && !r.ok) { run.menu = act === 'sk' || act === 'ch' || act === 'it' ? run.menu : null; await warn(`⛔ ${r.error}`); return await out(fightPayload(ctx, run)); }
    run.menu = null;
    const res = adv.settle(run);
    if (res === 'complete') return await end(run, 'complete', true);
    if (res === 'fled') return await end(run, 'fled');
    if (res === 'defeat') return await end(run, 'defeat');
    return await out(phasePayload(ctx, run));
  } finally { run.busy = false; }

  // завершение забега с записью в БД
  async function end(run, outcome, showClear = false) {
    try {
      const prev = run.last || [];
      const r = await adv.finish(run, outcome);
      if (showClear) r.lines = [...prev, '', ...r.lines];
      return out(summaryPayload(ctx, uid, r));
    } catch (e) {
      ctx.logger.scope('adventure').error(`не удалось сохранить забег ${uid}: ${e.message}`);
      run.phase = 'ending'; run.pendingOutcome = outcome;
      return out({ content: '⚠️ Не удалось сохранить результат в БД. Нажмите «Повторить» — прогресс забега сохранён в памяти.', embeds: [], components: [row(btn(`adventure:save:${uid}`, '🔁 Повторить', ButtonStyle.Primary))] });
    }
  }
}

module.exports = { data, execute, handleComponent, menu, fightPayload };
