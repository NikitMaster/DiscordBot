'use strict';
// Конфиг читается из process.env. reload() перечитывает .env без перезапуска.
const fs = require('fs');
const path = require('path');

const ENV_PATH = path.join(__dirname, '..', '.env');

function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

function reload() {
  if (!fs.existsSync(ENV_PATH)) return 0;
  const parsed = parseEnv(fs.readFileSync(ENV_PATH, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) process.env[k] = v;
  return Object.keys(parsed).length;
}

// PROVIDERS={"gemini":{"endpoint":"...","keys":["k1","k2"],"models":["m1"]},"local":{"endpoint":"...","keys":[],"models":["m"]}}
// Порядок в словаре = приоритет. Пустой keys = без ключа (локальная модель).
function parseProviders(raw) {
  let obj;
  try { obj = JSON.parse((raw || '').trim() || '{}'); } catch (e) { return { providers: {}, error: `PROVIDERS: ${e.message}` }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { providers: {}, error: 'PROVIDERS должен быть объектом' };
  const providers = {}, bad = [];
  for (const [name, p] of Object.entries(obj)) {
    const models = Array.isArray(p?.models) ? p.models.map(String).filter(Boolean) : [];
    if (!p || typeof p.endpoint !== 'string' || !p.endpoint || !models.length) { bad.push(name); continue; }
    providers[name] = {
      endpoint: p.endpoint.trim().replace(/\/+$/, ''),
      keys: Array.isArray(p.keys) ? p.keys.map(k => String(k).trim()).filter(Boolean) : [],
      models,
      extra: p.extra && typeof p.extra === 'object' && !Array.isArray(p.extra) ? p.extra : {},
    };
  }
  return { providers, error: bad.length ? `PROVIDERS: пропущены без endpoint/models: ${bad.join(', ')}` : null };
}

const str = (k, d = '') => (process.env[k] ?? d).toString();

const config = {
  reload,
  get token() { return str('DISCORD_TOKEN'); },
  get clientId() { return str('CLIENT_ID'); },
  // SERVERS=[] — все серверы по очереди; SERVERS=["id1","id2"] — только эти
  get servers() {
    const raw = str('SERVERS', '[]').trim();
    try { const a = JSON.parse(raw); if (Array.isArray(a)) return a.map(String); } catch {}
    return raw.replace(/[\[\]"']/g, '').split(',').map(s => s.trim()).filter(Boolean);
  },
  get panelChannelId() { return str('PANEL_CHANNEL_ID'); },
  get adminIds() { return str('ADMIN_IDS').split(',').map(s => s.trim()).filter(Boolean); },
  get dbUrl() { return str('DB_API_URL', 'http://localhost:7532').replace(/\/+$/, ''); },
  get dbToken() { return str('DB_API_TOKEN'); },
  get skillsCollection() { return str('DB_COLLECTION_SKILLS', 'skills'); },
  get charCollection() { return str('DB_COLLECTION_CHARACTERS', 'characters'); },
  get providers() { return parseProviders(str('PROVIDERS', '{}')).providers; },
  get providersError() { return parseProviders(str('PROVIDERS', '{}')).error; },
  // Тонкие настройки баланса и ИИ (все в .env)
  get limits() {
    const n = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && process.env[k] !== '' && process.env[k] !== undefined ? v : d; };
    return {
      budget: n('RACE_BUDGET', 12), maxSlots: n('RACE_MAX_SKILLS', 4), statMin: n('RACE_STAT_MIN', -10), statMax: n('RACE_STAT_MAX', 10),
      refund: n('RACE_PENALTY_REFUND', 4), textMax: n('RACE_TEXT_MAX', 500), hpCostFrom: n('HP_COST_FROM', 5),
      nullFillRarity: str('NULL_FILL_MAX_RARITY', 'rare'), maxCodeSkills: n('MAX_CODE_SKILLS', 2), cooldownSec: n('RACE_COOLDOWN_SEC', 30),
    };
  },
  get uiTimeoutMs() { const v = Number(process.env.UI_TIMEOUT_SEC); return (Number.isFinite(v) && process.env.UI_TIMEOUT_SEC !== '' && process.env.UI_TIMEOUT_SEC !== undefined ? v : 180) * 1000; },
  get aiMaxTokens() { const v = Number(process.env.AI_MAX_TOKENS); return v > 0 ? v : 4096; },
  get regenSec() { const v = Number(process.env.REGEN_SEC); return v > 0 ? v : 60; },
  get promptRace() { return str('PROMPT_RACE').replace(/\\n/g, '\n'); },
  get promptItem() { return str('PROMPT_ITEM').replace(/\\n/g, '\n'); },
  get promptSkill() { return str('PROMPT_SKILL').replace(/\\n/g, '\n'); },
  get logLevel() { return str('LOG_LEVEL', 'info'); },
  extraAdmins: () => [],   // подменяется settings.js: админы, добавленные из панели
  get allAdmins() { return [...new Set([...this.adminIds, ...this.extraAdmins().map(String)])]; },
  isOwner(id) { return this.adminIds.includes(String(id)); },
  isAdmin(id) { return this.allAdmins.includes(String(id)); },
};

reload();
module.exports = config;
