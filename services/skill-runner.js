'use strict';
// Запускается как отдельный процесс: node --permission (нет записи в файлы, нет child_process), пустое окружение.
// Читает JSON {code, api} из stdin, исполняет функцию (api) => ({text}) в vm с таймаутом, печатает JSON.
const vm = require('vm');
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  try {
    const { code, api } = JSON.parse(input);
    const roll = n => 1 + Math.floor(Math.random() * Math.max(1, Math.min(1000, Math.trunc(Number(n)) || 1)));
    const fn = vm.runInNewContext('(' + code + ')', { Math }, { timeout: 1000 });
    const res = vm.runInNewContext('fn(api)', { fn, api: { ...api, roll } }, { timeout: 1000 });
    const out = res && typeof res === 'object' ? res : { text: String(res) };
    process.stdout.write(JSON.stringify({ text: String(out.text ?? '').slice(0, 500) }));
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: String(e && e.message || e).slice(0, 200) }));
  }
});
