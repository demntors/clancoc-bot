const { Telegraf } = require('telegraf');
const config = require('../config');
const { tgLog } = require('../utils/telegramLogger');
const { upsertTelegramUser } = require('../services/linkService');
const i18nContext = require('../middleware/i18nContext');
const maintenanceMiddleware = require('../middleware/maintenance');
const joinGateMiddleware = require('../middleware/joinGate');
const { handleChatMemberUpdate } = require('../services/joinGateService');
const { t } = require('../utils/i18n');
const { isEnabled } = require('../services/maintenanceService');

const startCommand = require('../commands/start');
const helpCommand = require('../commands/help');
const { helpAction } = helpCommand;
const appCommand = require('../commands/app');
const linkCommand = require('../commands/link');
const {
  linkTokenMessage,
  linkConfirmAction,
  linkCancelAction,
} = linkCommand;
const unlinkCommand = require('../commands/unlink');
const unlinkAllCommand = require('../commands/unlinkall');
const {
  unlinkAllConfirmAction,
  unlinkAllCancelAction,
} = unlinkAllCommand;
const myAccountsCommand = require('../commands/myaccounts');
const warCommand = require('../commands/war');
const { warEnemyAction, warHomeAction } = warCommand;
const cwlCommand = require('../commands/cwl');
const {
  cwlEnemyAction,
  cwlHomeAction,
  cwlStandingsAction,
} = cwlCommand;
const clanCommand = require('../commands/clan');
const membersCommand = require('../commands/members');
const { membersPageAction } = membersCommand;
const capitalCommand = require('../commands/capital');
const { raidCommand } = capitalCommand;
const playerCommand = require('../commands/player');
const { playerPickAction, playerBackAction } = playerCommand;
const reportCommand = require('../commands/report');
const statusCommand = require('../commands/status');
const testNotifyCommand = require('../commands/testnotify');
const testLogCommand = require('../commands/testlog');
const testwCommand = require('../commands/testw');
const settingCommand = require('../commands/setting');
const { settingAction } = settingCommand;
const joingateCommand = require('../commands/joingate');
const { joingateAction, joingateTextMessage } = joingateCommand;
const maintenanceCommand = require('../commands/maintenance');
const {
  maintenanceAction,
  maintenanceTextMessage,
} = maintenanceCommand;

function createBot() {
  const bot = new Telegraf(config.botToken);

  bot.use(async (ctx, next) => {
    const user = ctx.from;
    // Skip DB writes while maintenance is on (DB may be unavailable)
    if (user && user.id && !isEnabled()) {
      upsertTelegramUser(user).catch((err) => {
        console.warn('[Bot] upsertTelegramUser failed:', err.message);
      });
    }
    return next();
  });

  bot.use(i18nContext);
  bot.use(joinGateMiddleware);
  bot.use(maintenanceMiddleware);

  bot.start(startCommand);
  bot.help(helpCommand);
  bot.command('help', helpCommand);
  bot.action(/^help:(home|war|clan|capital|accounts|report|settings|owner)$/, helpAction);

  bot.command('app', appCommand);
  bot.command('panel', appCommand);

  bot.command('setting', settingCommand);
  bot.command('settings', settingCommand);
  // home | lang[:code] | notif | notif:war|cwl|capital | notif:scope:key
  bot.action(
    /^set:(g|u):(home|lang|notif)(?::(?:[a-z]{2}|war|cwl|capital))?(?::[a-z_]+)?$/,
    settingAction
  );

  bot.command('joingate', joingateCommand);
  bot.action(/^jg:(home|cancel|toggle|add|remove|check|recheck)$/, joingateAction);
  bot.action(/^jg:del:-?\d+$/, joingateAction);
  bot.command('maintenance', maintenanceCommand);
  bot.action(/^maint:(confirm|cancel|off):\d+$/, maintenanceAction);
  bot.action(/^maint:skip:(reason|endsAt):\d+$/, maintenanceAction);

  bot.command('link', linkCommand);
  bot.action(/^link:confirm:\d+:[0-9A-Z]+$/, linkConfirmAction);
  bot.action(/^link:cancel:\d+$/, linkCancelAction);

  bot.command('unlink', unlinkCommand);
  bot.command('unlinkall', unlinkAllCommand);
  bot.action(/^unlinkall:confirm:\d+$/, unlinkAllConfirmAction);
  bot.action(/^unlinkall:cancel:\d+$/, unlinkAllCancelAction);
  bot.command('myaccounts', myAccountsCommand);
  bot.command('war', warCommand);
  bot.action('war:enemy', warEnemyAction);
  bot.action('war:home', warHomeAction);
  bot.command('cwl', cwlCommand);
  bot.action('cwl:enemy', cwlEnemyAction);
  bot.action('cwl:home', cwlHomeAction);
  bot.action('cwl:standings', cwlStandingsAction);
  bot.command('clan', clanCommand);
  bot.command('members', membersCommand);
  bot.action(/^mem:(all|unlinked|linked|war|nowar|th|noop)(?::[a-z]*)?(?::\d+)?(?::\d+)?$/, membersPageAction);
  bot.command('capital', capitalCommand);
  bot.command('raid', raidCommand);
  bot.command('player', playerCommand);
  bot.action(/^pl:[0-9A-Z]+$/, playerPickAction);
  bot.action('pl:back', playerBackAction);
  bot.command('report', reportCommand);
  bot.command('status', statusCommand);
  bot.command('testnotify', testNotifyCommand);
  bot.command('testlog', testLogCommand);
  bot.command('testw', testwCommand);

  // Maintenance text steps first, then link token handler
  bot.on('text', joingateTextMessage);
  bot.on('text', maintenanceTextMessage);
  bot.on('text', linkTokenMessage);

  // Someone joined/left a chat the bot administers. Drop the cached membership
  // answer so a leave blocks the very next message instead of waiting out the
  // positive TTL. Requires `allowedUpdates` below to include 'chat_member'.
  bot.on('chat_member', (ctx) => {
    const update = ctx.update?.chat_member;
    if (!update) return;
    const relevant = handleChatMemberUpdate(update);
    if (relevant) {
      console.log(
        `[JoinGate] membership changed: user ${update.new_chat_member?.user?.id} ` +
          `in ${update.chat?.id} -> ${update.new_chat_member?.status}`
      );
    }
  });

  bot.catch(async (err, ctx) => {
    console.error(`[Bot] Error for ${ctx.updateType}:`, err.message);
    await tgLog.error(
      `Bot error (${ctx.updateType})`,
      err.stack || err.message,
      {
        module: 'Bot',
        context: {
          updateType: ctx.updateType,
          chatId: ctx.chat?.id,
          userId: ctx.from?.id,
        },
      }
    );
    try {
      const lang = ctx.lang || 'fa';
      await ctx.reply(t('common.generic_error', { lng: lang }));
    } catch (_) {}
  });

  return bot;
}

module.exports = { createBot };
