/**
 * /joingate — owner panel for the force-join gate.
 *
 * Everything is done from inside Telegram:
 *   - toggle on/off
 *   - add a chat by forwarding a message from it (or by @username / -100id)
 *   - remove a chat
 *   - recheck your own membership
 *
 * The "add by forwarded message" path is the important one: it means the owner
 * never has to copy an id, and it works for private groups that have no public
 * username. The bot must be an admin in that chat for getChat to succeed.
 */
const config = require('../config');
const { readState, writeState, normalizeChatId } = require('../services/joinGateStore');
const {
  checkMembership,
  clearCache,
  buildGateMessage,
  buildGateKeyboard,
  SOFT_CHAT_LIMIT,
} = require('../services/joinGateService');
const { escapeHtml } = require('../utils/helpers');

function isOwner(userId) {
  return userId != null && Number(userId) === Number(config.ownerTelegramId);
}

/** Pending "send me a chat" prompts, keyed by owner id. */
const pending = new Map();

const TYPE_LABEL = { group: '👥', channel: '📢' };

function stateText(ctx, state) {
  const t = ctx.t.bind(ctx);
  const lines = [];

  lines.push(
    state.enabled ? t('joingate.status_on') : t('joingate.status_off')
  );

  if (!state.chats.length) {
    lines.push('');
    lines.push(t('joingate.empty'));
  } else {
    lines.push('');
    lines.push(t('joingate.list_title'));
    state.chats.forEach((c, i) => {
      const icon = TYPE_LABEL[c.type] || '•';
      const link = c.username
        ? ` (@${escapeHtml(c.username)})`
        : c.inviteLink
          ? ` — ${escapeHtml(c.inviteLink)}`
          : '';
      lines.push(`${i + 1}. ${icon} ${escapeHtml(c.title)}${link}`);
    });
  }

  if (state.enabled && state.chats.length > SOFT_CHAT_LIMIT) {
    lines.push('');
    lines.push(t('joingate.too_many', { limit: SOFT_CHAT_LIMIT }));
  }

  return lines.join('\n');
}

function mainKeyboard(ctx, state) {
  const t = ctx.t.bind(ctx);
  const rows = [
    [
      {
        text: state.enabled ? t('joingate.btn_disable') : t('joingate.btn_enable'),
        callback_data: 'jg:toggle',
      },
    ],
    [{ text: t('joingate.btn_add'), callback_data: 'jg:add' }],
  ];

  if (state.chats.length) {
    rows.push([{ text: t('joingate.btn_remove'), callback_data: 'jg:remove' }]);
  }
  rows.push([{ text: t('joingate.btn_check'), callback_data: 'jg:check' }]);

  return { inline_keyboard: rows };
}

function removeKeyboard(ctx, state) {
  const rows = state.chats.map((c, i) => [
    {
      text: `${i + 1}. ${c.title.slice(0, 40)}`,
      callback_data: `jg:del:${c.id}`,
    },
  ]);
  rows.push([{ text: ctx.t('joingate.btn_back'), callback_data: 'jg:home' }]);
  return { inline_keyboard: rows };
}

function addKeyboard(ctx) {
  return {
    inline_keyboard: [
      [{ text: ctx.t('joingate.btn_back'), callback_data: 'jg:home' }],
    ],
  };
}

async function sendPanel(ctx, { edit = false } = {}) {
  const state = readState();
  const text = stateText(ctx, state);
  const keyboard = mainKeyboard(ctx, state);
  const opts = { parse_mode: 'HTML', reply_markup: keyboard, disable_web_page_preview: true };

  if (edit && ctx.callbackQuery?.message) {
    try {
      return await ctx.editMessageText(text, opts);
    } catch (_) {}
  }
  return ctx.reply(text, opts);
}

/** Resolve a user-supplied string into a chat descriptor via getChat. */
async function resolveChatInput(ctx, raw) {
  let chatId = null;
  let username = null;

  const text = String(raw || '').trim();
  if (/^@[A-Za-z0-9_]{4,}$/.test(text)) {
    username = text;
  } else {
    chatId = normalizeChatId(text);
    if (!chatId) return { error: 'bad_input' };
  }

  let info;
  try {
    info = await ctx.telegram.callApi('getChat', {
      chat_id: username || chatId,
    });
  } catch (err) {
    const desc = String(err?.description || err?.message || '');
    console.warn('[/joingate] getChat failed:', desc.slice(0, 120));
    if (/chat not found/i.test(desc)) return { error: 'not_found' };
    if (/not enough rights|member list is inaccessible/i.test(desc)) {
      return { error: 'no_rights' };
    }
    return { error: 'api', message: desc.slice(0, 120) };
  }

  const type = info?.type;
  if (type !== 'group' && type !== 'supergroup' && type !== 'channel') {
    return { error: 'not_a_chat' };
  }

  const chat = {
    id: String(info.id),
    type: type === 'channel' ? 'channel' : 'group',
    title: info.title || String(info.id),
    username: info.username || null,
    inviteLink: null,
  };

  // A private channel needs an invite link for the button to be tappable.
  if (!chat.username) {
    try {
      const link = await ctx.telegram.callApi('exportChatInviteLink', {
        chat_id: chat.id,
      });
      if (typeof link === 'string' && /^https:\/\/t\.me\//.test(link)) {
        chat.inviteLink = link;
      }
    } catch (err) {
      console.warn('[/joingate] exportChatInviteLink failed:', err.message);
    }
  }

  return { chat };
}

async function addChat(ctx, chat) {
  const state = readState();
  if (state.chats.some((c) => c.id === chat.id)) {
    return { added: false, duplicate: true, state };
  }
  const next = writeState({
    ...state,
    chats: [...state.chats, chat],
    updatedBy: ctx.from?.id,
  });
  clearCache();
  return { added: true, state: next };
}

async function removeChat(ctx, chatId) {
  const state = readState();
  const next = writeState({
    ...state,
    chats: state.chats.filter((c) => c.id !== String(chatId)),
    updatedBy: ctx.from?.id,
  });
  clearCache();
  return next;
}

async function joingateCommand(ctx) {
  if (!isOwner(ctx.from?.id)) {
    return ctx.reply(ctx.t('joingate.owner_only'), { parse_mode: 'HTML' });
  }
  pending.delete(ctx.from.id);
  return sendPanel(ctx);
}

/** Handles the "forward me a message from the chat" step. */
async function joingateTextMessage(ctx, next) {
  const userId = ctx.from?.id;
  // Must fall through: this runs before the link-token handler, and swallowing
  // every text update here would break account linking.
  if (!userId || !pending.has(userId)) return next ? next() : undefined;

  const step = pending.get(userId);
  if (step !== 'add') return next ? next() : undefined;

  const t = ctx.t.bind(ctx);

  // A forwarded message carries forward_origin with the source chat.
  const origin =
    ctx.message?.forward_origin?.chat ||
    ctx.message?.forward_from_chat ||
    null;

  let raw;
  if (origin) {
    raw = String(origin.id);
  } else {
    raw = (ctx.message?.text || '').trim();
  }

  pending.delete(userId);

  const resolved = await resolveChatInput(ctx, raw);
  if (resolved.error) {
    const key =
      resolved.error === 'no_rights'
        ? 'joingate.err_no_rights'
        : resolved.error === 'not_a_chat'
          ? 'joingate.err_not_a_chat'
          : resolved.error === 'not_found'
            ? 'joingate.err_not_found'
            : 'joingate.err_generic';
    return ctx.reply(
      t(key, { message: escapeHtml(resolved.message || '') }),
      { parse_mode: 'HTML' }
    );
  }

  const result = await addChat(ctx, resolved.chat);
  const state = result.state;

  const head = result.duplicate
    ? t('joingate.already_added', { title: escapeHtml(resolved.chat.title) })
    : t('joingate.added', { title: escapeHtml(resolved.chat.title) });

  return ctx.reply(`${head}\n\n${stateText(ctx, state)}`, {
    parse_mode: 'HTML',
    reply_markup: mainKeyboard(ctx, state),
    disable_web_page_preview: true,
  });
}

async function joingateAction(ctx) {
  if (!isOwner(ctx.from?.id)) {
    try {
      await ctx.answerCbQuery();
    } catch (_) {}
    return ctx.reply(ctx.t('joingate.owner_only'), { parse_mode: 'HTML' });
  }

  const data = ctx.callbackQuery?.data || '';
  const t = ctx.t.bind(ctx);

  try {
    await ctx.answerCbQuery();
  } catch (_) {}

  if (data === 'jg:recheck') {
    const state = readState();
    if (!state.enabled || !state.chats.length) {
      return ctx.editMessageText(t('joingate.recheck_done'), {
        parse_mode: 'HTML',
      });
    }
    clearCache();
    const res = await checkMembership(ctx.telegram, ctx.from.id, state.chats);
    if (res.ok) {
      return ctx.editMessageText(t('joingate.recheck_done'), {
        parse_mode: 'HTML',
      });
    }
    return ctx.editMessageText(
      `${t('joingate.recheck_fail')}\n\n${buildGateMessage(res.failed, t)}`,
      {
        parse_mode: 'HTML',
        reply_markup: buildGateKeyboard(res.failed),
        disable_web_page_preview: true,
      }
    );
  }

  if (data === 'jg:home' || data === 'jg:cancel') {
    pending.delete(ctx.from.id);
    return sendPanel(ctx, { edit: true });
  }

  if (data === 'jg:toggle') {
    const state = readState();
    const next = writeState({
      ...state,
      enabled: !state.enabled,
      updatedBy: ctx.from.id,
    });
    clearCache();
    return sendPanel(ctx, { edit: true });
  }

  if (data === 'jg:add') {
    pending.set(ctx.from.id, 'add');
    return ctx.editMessageText(t('joingate.add_prompt'), {
      parse_mode: 'HTML',
      reply_markup: addKeyboard(ctx),
      disable_web_page_preview: true,
    });
  }

  if (data === 'jg:remove') {
    const state = readState();
    if (!state.chats.length) return sendPanel(ctx, { edit: true });
    return ctx.editMessageText(t('joingate.remove_prompt'), {
      parse_mode: 'HTML',
      reply_markup: removeKeyboard(ctx, state),
      disable_web_page_preview: true,
    });
  }

  if (data.startsWith('jg:del:')) {
    const chatId = data.slice('jg:del:'.length);
    const next = await removeChat(ctx, chatId);
    return ctx.editMessageText(
      `${t('joingate.removed')}\n\n${stateText(ctx, next)}`,
      {
        parse_mode: 'HTML',
        reply_markup: mainKeyboard(ctx, next),
        disable_web_page_preview: true,
      }
    );
  }

  if (data === 'jg:check') {
    const state = readState();
    if (!state.chats.length) {
      return ctx.editMessageText(t('joingate.empty'), {
        parse_mode: 'HTML',
        reply_markup: mainKeyboard(ctx, state),
      });
    }
    clearCache();
    const result = await checkMembership(ctx.telegram, ctx.from.id, state.chats);
    const lines = [t('joingate.check_title')];
    for (const c of state.chats) {
      const bad = result.failed.some((f) => f.id === c.id);
      const unknown = result.errors.some((e) => e.chat.id === c.id);
      const mark = bad ? '❌' : unknown ? '⚠️' : '✅';
      lines.push(`${mark} ${escapeHtml(c.title)}`);
    }
    if (result.errors.length) {
      lines.push('');
      lines.push(t('joingate.check_errors', { count: result.errors.length }));
    }
    return ctx.editMessageText(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: mainKeyboard(ctx, state),
      disable_web_page_preview: true,
    });
  }

  return sendPanel(ctx, { edit: true });
}

module.exports = joingateCommand;
module.exports.joingateAction = joingateAction;
module.exports.joingateTextMessage = joingateTextMessage;
module.exports.resolveChatInput = resolveChatInput;
module.exports.stateText = stateText;
module.exports.mainKeyboard = mainKeyboard;
module.exports.removeKeyboard = removeKeyboard;
module.exports.pending = pending;
