/**
 * Blocks updates from users who are not in every required chat.
 *
 * Ordering matters: this runs *after* i18nContext (so ctx.t works) and before
 * maintenance, because maintenance already exempts the owner and this needs to
 * see ctx.from for every other user.
 */
const {
  isEnabled,
  isOwner,
  checkMembership,
  buildGateMessage,
  buildGateKeyboard,
  getState,
} = require('../services/joinGateService');

module.exports = async function joinGateMiddleware(ctx, next) {
  if (!isEnabled()) return next();

  const userId = ctx.from?.id;
  if (!userId) return next();
  if (isOwner(userId)) return next();

  // Never gate the owner-facing setup command or the recheck button itself.
  const text = ctx.message?.text || '';
  if (/^\/joingate\b/i.test(text)) return next();
  if (ctx.callbackQuery?.data === 'jg:recheck') return next();

  // readState() is synchronous and served from memory (30s TTL) — this runs on
  // every update, so a DB round-trip here would be paid by every message. The
  // DB is loaded once at boot via prime() and written on every config change.
  const state = getState();
  const chats = state.chats;
  if (!state.enabled || !chats.length) return next();

  let result;
  try {
    result = await checkMembership(ctx.telegram, userId, chats);
  } catch (err) {
    // checkMembership already swallows per-chat errors; this is a last resort
    // so a bug in the gate cannot take the whole bot down.
    console.error('[JoinGate] unexpected error, allowing through:', err.message);
    return next();
  }

  if (result.ok) return next();

  const t = ctx.t.bind(ctx);
  const message = buildGateMessage(result.failed, t);
  const keyboard = buildGateKeyboard(result.failed, t);

  if (ctx.callbackQuery) {
    try {
      await ctx.answerCbQuery();
    } catch (_) {}
  }

  const opts = {
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: keyboard } : {}),
  };

  if (ctx.callbackQuery?.message) {
    try {
      return await ctx.editMessageText(message, opts);
    } catch (_) {
      // edit fails when the content is unchanged; fall through to a fresh send
    }
  }
  return ctx.reply(message, opts);
};

module.exports.__test__ = { buildGateKeyboard: require('../services/joinGateService').buildGateKeyboard };
