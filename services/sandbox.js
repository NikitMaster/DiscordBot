'use strict';
// Исполнение exec-навыков в изолированном процессе (Node permission model, пустое окружение, жёсткий таймаут).
const { spawn } = require('child_process');
const path = require('path');
const RUNNER = path.join(__dirname, 'skill-runner.js');

function run(code, api, { timeoutMs = 2000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${RUNNER}`, RUNNER], {
      env: {}, stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL',
    });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; if (out.length > 20_000) child.kill('SIGKILL'); });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => resolve({ ok: false, error: e.message }));
    child.on('close', () => {
      try { const j = JSON.parse(out); resolve(j.error ? { ok: false, error: j.error } : { ok: true, text: j.text }); }
      catch { resolve({ ok: false, error: (err.split('\n').find(l => /Error|denied|timed/i.test(l)) || 'нет результата (таймаут или сбой)').slice(0, 200) }); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ code, api }));
  });
}
module.exports = { run };
