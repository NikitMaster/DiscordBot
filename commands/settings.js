'use strict';
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  MessageFlags,
} = require('discord.js');
const EPH = MessageFlags.Ephemeral;

const onoff = v => (v ? '🟢 вкл' : '⚪ выкл');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('settings')
    .setDescription('Настройки бота (только для админов)')
    .setDefaultMemberPermissions(0),

  async execute(i, ctx) {
    if (!ctx.config.isAdmin(i.user.id)) return i.reply({ content: 'Только для админов (ADMIN_IDS).', flags: EPH });
    await i.deferReply({ flags: EPH });

    const settings = ctx.settings;
    const ch = settings.channel();

    const e = new EmbedBuilder()
      .setTitle('⚙️ Настройки бота')
      .setColor(0x5865f2)
      .addFields(
        { name: 'Канал уведомлений', value: ch ? `<#${ch}> (\`${ch}\`)` : '**не задан** — ничего не отправляет', inline: true },
        { name: 'Сообщение о запуске', value: onoff(settings.get('notifyStart')), inline: true },
        { name: 'Сообщение о выключении', value: onoff(settings.get('notifyStop')), inline: true },
        { name: 'Тревоги ИИ', value: onoff(settings.get('alerts')), inline: true },
      );

    const comps = [
      row(
        btn('settings:tstart', `Запуск: ${onoff(settings.get('notifyStart'))}`),
        btn('settings:tstop', `Выключение: ${onoff(settings.get('notifyStop'))}`),
        btn('settings:talerts', `Тревоги: ${onoff(settings.get('alerts'))}`),
        btn('settings:channel', '📍 Канал'),
      ),
    ];

    return i.editReply({ content: '', embeds: [e], components: comps });
  },

  async handleComponent(i, ctx) {
    if (!ctx.config.isAdmin(i.user.id)) return i.reply({ content: 'Только для админов (ADMIN_IDS).', flags: EPH });

    const parts = i.customId.split(':'); const kind = parts[1];

    if (kind === 'do') {
      const act = parts[2];
      if (act === 'tstart' || act === 'tstop' || act === 'talerts') {
        const keyMap = { tstart: 'notifyStart', tstop: 'notifyStop', talerts: 'alerts' };
        ctx.settings.set(keyMap[act], !ctx.settings.get(keyMap[act]));
        return i.update(await this.execute(i, ctx));
      }
      if (act === 'channel') {
        const modal = new ModalBuilder().setCustomId(`admin:m:channel`).setTitle('Канал уведомлений');
        modal.addComponents(
          row(new TextInputBuilder()
            .setCustomId('id')
            .setLabel('ID канала (пусто=выкл, env=из .env)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setValue(String(ctx.settings.channel() || ''))
        ));
        return i.showModal(modal);
      }
    }

    if (kind === 'modal') {
      const field = i.fields.getTextInputValue('id');
      if (!field) {
        ctx.settings.set('channel', null);
      } else {
        const id = parseInt(field, 10);
        if (isNaN(id)) return i.reply({ content: 'Некорректный ID канала.', flags: EPH });
        ctx.settings.set('channel', id);
      }
      return i.update(await this.execute(i, ctx));
    }

    return i.reply({ content: 'Неизвестное действие.', flags: EPH });
  },
};