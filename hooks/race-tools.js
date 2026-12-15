'use strict';
// Инструменты ИИ-агента: каждый — слушатель хука ai:tool:<имя>. Через хуки ИИ «видит» правила игры и БД.
const balance = require('../services/balance');
module.exports = {
  name: 'race-tools',
  register(ctx) {
    const budgetOf = p => p.ctx?.budget ?? balance.BUDGET;
    const slotsOf = p => p.ctx?.maxSlots ?? balance.MAX_SLOTS;

    ctx.hooks.on('ai:tool:list_mechanics', p => {
      p.result = {
        budget: budgetOf(p), max_skills: slotsOf(p), stat_range: [balance.LIM.statMin, balance.LIM.statMax],
        stat_cost: `1 очко за +1; штрафы возвращают до ${balance.LIM.refund} очков`,
        active_extra_cost: 1,
        mechanics: Object.entries(balance.MECHANICS).map(([id, m]) => ({ id, cost_per_power: m.cost, max_power: m.max, label: m.label })),
      };
    }, { name: 'tool-list-mechanics' });

    ctx.hooks.on('ai:tool:list_skills', p => {
      p.result = { examples: ctx.store.listSkills().slice(0, 20).map(x => ({ name: x.name, mechanic: x.mechanic, has_exec: !!x.exec })) };
    }, { name: 'tool-list-skills' });

    ctx.hooks.on('ai:tool:find_similar_races', p => {
      const text = String(p.args.text || p.args.name || '').slice(0, 300);
      p.result = { candidates: ctx.store.findSimilar(text, 0.2).slice(0, 3).map(x => ({ id: x.race.id, name: x.race.name, score: Number(x.score.toFixed(2)), author: x.race.authorName, uses: x.race.uses })) };
    }, { name: 'tool-find-similar' });

    ctx.hooks.on('ai:tool:check_proposal', p => {
      const r = balance.sanitizeProposal({ stats: p.args.stats, skills: p.args.skills }, { budget: budgetOf(p), maxSlots: slotsOf(p) });
      p.result = { cost: r.cost, budget: r.budget, ok: r.nulled.length === 0 && r.notes.length === 0, will_be_removed: r.nulled, notes: r.notes };
    }, { name: 'tool-check-proposal' });
  },
};
