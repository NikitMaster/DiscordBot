'use strict';
// Настройки, которыми админ управляет из /admin: data/settings.json
const fs = require('fs');
const path = require('path');
const DEFAULTS = { notifyStart: true, notifyStop: true, alerts: true, channelId: null, admins: [] }; // channelId: null = брать из PANEL_CHANNEL_ID, '' = выключено

function createSettings({ dir, config, logger }) {
  const log = logger.scope('settings');
  const file = path.join(dir, 'settings.json');
  let data = { ...DEFAULTS };
  try { data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* нет файла — значения по умолчанию */ }
  const save = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2)); fs.renameSync(file + '.tmp', file); } catch (e) { log.error('save failed', e); } };
  config.extraAdmins = () => data.admins || [];
  return {
    get: k => data[k],
    admins: () => [...(data.admins || [])],
    addAdmin(id) { if (!(data.admins || []).includes(String(id))) { data.admins = [...(data.admins || []), String(id)]; save(); } },
    removeAdmin(id) { data.admins = (data.admins || []).filter(x => x !== String(id)); save(); },
    set(k, v) { data[k] = v; save(); },
    // канал для уведомлений; пусто = ничего не отправлять
    channel: () => (data.channelId === null ? config.panelChannelId : data.channelId) || '',
    all: () => ({ ...data }),
  };
}
module.exports = createSettings;
