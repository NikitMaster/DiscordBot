'use strict';
// Логгер: консоль + файл logs/bot.log + кольцевой буфер для /admin logs.
const fs = require('fs');
const path = require('path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const DIR = path.join(__dirname, '..', 'logs');
const FILE = path.join(DIR, 'bot.log');
const MAX_FILE = 5 * 1024 * 1024;
const RING = 500;

const ring = [];
let seq = 0;
let level = 'info';

try { fs.mkdirSync(DIR, { recursive: true }); } catch {}

function rotate() {
  try {
    if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX_FILE) fs.renameSync(FILE, FILE + '.old');
  } catch {}
}

function write(lvl, scope, msg, meta) {
  if (LEVELS[lvl] < LEVELS[level]) return;
  const entry = { id: ++seq, t: new Date().toISOString(), lvl, scope, msg: String(msg) };
  if (meta !== undefined) entry.meta = meta instanceof Error ? { error: meta.message, stack: meta.stack } : meta;
  ring.push(entry);
  if (ring.length > RING) ring.shift();
  const line = JSON.stringify(entry);
  (lvl === 'error' ? console.error : console.log)(`${entry.t.slice(11, 19)} ${lvl.toUpperCase().padEnd(5)} [${scope}] ${entry.msg}`);
  try { fs.appendFile(FILE, line + '\n', () => {}); } catch {}
}

const logger = {
  setLevel(l) { if (LEVELS[l]) level = l; },
  scope(scope) {
    return {
      debug: (m, x) => write('debug', scope, m, x),
      info: (m, x) => write('info', scope, m, x),
      warn: (m, x) => write('warn', scope, m, x),
      error: (m, x) => write('error', scope, m, x),
    };
  },
  get: id => ring.find(e => e.id === Number(id)) || null,
  // последние записи, опционально фильтр по уровню/области
  tail(n = 20, { level: lv, scope } = {}) {
    let r = ring;
    if (lv) r = r.filter(e => LEVELS[e.lvl] >= LEVELS[lv]);
    if (scope) r = r.filter(e => e.scope === scope);
    return r.slice(-n);
  },
};

rotate();
module.exports = logger;
