'use strict';
// Агент: ИИ отвечает JSON-ом. {"tool":..,"args":..} — вызов инструмента через хуки, {"final":..} — готовый ответ.
// Инструмент = слушатель хука 'ai:tool:<имя>', который записывает payload.result.
// Достраивает обрезанный JSON: закрывает строку и скобки, при необходимости откатывается к последней запятой.
function repair(src) {
  let s = src;
  for (let tries = 0; tries < 80; tries++) {
    const stack = []; let inStr = false, esc = false, lastComma = -1;
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{') stack.push('}'); else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ']') stack.pop();
      else if (ch === ',') lastComma = k;
    }
    const cand = (s + (inStr ? '"' : '')).replace(/[,:\s]+$/, '') + [...stack].reverse().join('');
    try { return JSON.parse(cand); } catch { /* режем дальше */ }
    if (lastComma < 0) return null;
    s = s.slice(0, lastComma);
  }
  return null;
}

// -> { obj, repaired } ; obj = null, если разобрать не удалось
function parseDetailed(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const a = t.indexOf('{');
  if (a < 0) return { obj: null, repaired: false };
  const b = t.lastIndexOf('}');
  if (b > a) { try { return { obj: JSON.parse(t.slice(a, b + 1)), repaired: false }; } catch { /* пробуем починить */ } }
  const fixed = repair(t.slice(a));
  return fixed && typeof fixed === 'object' ? { obj: fixed, repaired: true } : { obj: null, repaired: false };
}
const parseJson = text => parseDetailed(text).obj;

function createAgent({ ai, hooks, logger }) {
  const log = logger.scope('agent');
  async function run({ system, user, ctx = {}, maxSteps = 5, opts = {} }) {
    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const toolsUsed = [];
    for (let step = 0; step < maxSteps; step++) {
      if (step === maxSteps - 1) messages.push({ role: 'user', content: 'Инструментов больше нет. Верни {"final": ...} сейчас.' });
      const r = await ai.chat(messages, { maxTokens: 2048, temperature: 0.7, ...opts });
      const obj = parseJson(r.text);
      messages.push({ role: 'assistant', content: r.text.slice(0, 4000) });
      if (!obj) { messages.push({ role: 'user', content: 'Ответ должен быть ОДНИМ JSON-объектом без текста вокруг.' }); continue; }
      if (obj.final !== undefined) { await hooks.emit('agent:done', { steps: step + 1, tools: toolsUsed, variant: r.variant }); return { final: obj.final, steps: step + 1, tools: toolsUsed, variant: r.variant }; }
      if (typeof obj.tool === 'string') {
        const name = /^[a-z_]{1,32}$/.test(obj.tool) ? obj.tool : null;
        const payload = { name, args: obj.args && typeof obj.args === 'object' ? obj.args : {}, ctx, result: undefined };
        if (name) { toolsUsed.push(name); await hooks.emit('ai:tool', payload); await hooks.emit('ai:tool:' + name, payload); }
        const result = payload.result ?? { error: 'неизвестный инструмент' };
        messages.push({ role: 'user', content: 'TOOL_RESULT ' + JSON.stringify(result).slice(0, 3000) });
        continue;
      }
      messages.push({ role: 'user', content: 'В JSON нужен ключ "tool" или "final".' });
    }
    log.warn('агент не завершил за отведённые шаги');
    throw Object.assign(new Error('ИИ не смог составить ответ'), { code: 'AGENT_FAILED' });
  }
  // Вызов инструмента кодом (без участия ИИ): слушатели хука ai:tool:<имя> заполняют payload.result
  async function tool(name, args = {}, ctx = {}) {
    const payload = { name, args, ctx, result: undefined };
    await hooks.emit('ai:tool', payload); await hooks.emit('ai:tool:' + name, payload);
    return payload.result ?? { error: 'неизвестный инструмент' };
  }
  return { run, tool };
}
module.exports = createAgent;
module.exports.parseJson = parseJson;
module.exports.parseDetailed = parseDetailed;
