'use strict';
// Навыки живут в словаре data/skills.json (через store). Слоты персонажа хранят id; нет такого навыка = NULL.
const balance = require('./balance');
const sandbox = require('./sandbox');

function createSkills({ store, db, config, hooks, logger }) {
  const log = logger.scope('skills');
  const charKey = uid => `char:${uid}`;

  const create = (author, skill) => {
    const { name, description, kind, mechanic, power, cost, exec } = skill;
    const doc = store.addSkill({ name, description, kind, mechanic, power, cost, ...(exec ? { exec } : {}), authorId: String(author.id), authorName: author.name });
    hooks.emit('skill:created', { id: doc.id, authorId: author.id, hasExec: !!exec });
    return doc;
  };
  const get = id => store.getSkill(id);

  // Слоты -> [{slot, id, skill|null}]. Навыка нет в словаре (удалён из data/) = NULL-заглушка: id в персонаже остаётся,
  // поэтому как только навык вернётся в словарь, слот сразу снова рабочий. Явно пустой слот = null без id.
  async function resolveSlots(userId, char) {
    return (char.race?.slots || []).map((id, slot) => {
      const skill = id ? store.getSkill(id) : null;
      if (id && !skill) log.debug(`навык ${id} не найден: слот ${slot + 1} у ${userId} показывается как NULL`);
      return { slot, id: id || null, skill };
    });
  }

  const spent = (char, resolved) => balance.statCost(char.race?.stats || {}) + resolved.reduce((a, r) => a + (r.skill ? r.skill.cost : 0), 0);

  // Применение навыка: exec в песочнице; без exec — просто описание.
  async function use(skill, character) {
    if (!skill.exec) return { ok: true, text: skill.description || skill.name, plain: true };
    if (skill.authorId || skill.generated) { const v = balance.vetExec(skill.exec); if (!v.ok) { log.warn(`exec ${skill.id} не прошёл фильтр: ${v.reason}`); return { ok: false, error: 'код навыка не прошёл проверку' }; } }
    const api = { character: { name: character.name, level: character.level || 1, stats: character.stats || {} } };
    const r = await sandbox.run(skill.exec, api);
    await hooks.emit('skill:used', { skillId: skill.id, ok: r.ok });
    if (!r.ok) log.warn(`exec ${skill.id} упал: ${r.error}`);
    return r.ok ? { ok: true, text: balance.clean(r.text, 300) } : { ok: false, error: 'навык не сработал' };
  }

  return { create, get, resolveSlots, spent, use };
}
module.exports = createSkills;
