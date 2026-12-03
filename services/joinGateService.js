/**
 * Force-join gate: users must be a member of every configured group/channel
 * before they can use the bot.
 *
 * Design constraints that shaped this:
 *
 * 1. **Fail open on infrastructure errors.** If Telegram's getChatMember
 *    returns a network/API error, the user is allowed through and the error is
 *    logged. A gate that locks everyone out because of a transient 500 is
 *    worse than no gate. Only an explicit "user is not a member" blocks.
 *
 * 2. **Fail closed on the config.** If the gate is enabled with no chats
 *    configured, it does nothing (there is nothing to check) — but that state
 *    is surfaced in /joingate so it is obvious, not silently broken.
 *
 * 3. **Cache the answer briefly.** Membership is checked on every update, and
 *    a chatty group can produce dozens of updates per minute. A 5-minute
 *    positive cache keeps the API happy; a *negative* answer is cached for a
 *    much shorter time so someone who just joined is not stuck waiting.
 *
 * 4. **The owner is never blocked.** Including when the owner is the one who
 *    misconfigured the gate.
 */
const config = require('../config');
const { readState, readStateFresh, prime } = require('./joinGateStore');

const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * A "yes" answer is only trusted for a short while. The gate used to cache a
 * positive result for the full 5 minutes, so a user who joined, was confirmed,
 * and then left kept full access until the entry expired — the reported bug.
 * Leaving a chat produces no update the bot sees (unless it is an admin and
 * receives `chat_member`), so the cache is the only thing that can go stale.
 */
const POSITIVE_TTL_MS = 60 * 1000;
const NEGATIVE_TTL_MS = 30 * 1000;
/** Above this many chats the check gets slow; warn rather than silently lag. */
const SOFT_CHAT_LIMIT = 10;

/** @type {Map<string, { expires: number, ok: boolean }>} */
const memberCache = new Map();

function cacheKey(chatId, userId) {
  return `${chatId}:${userId}`;
}

function cacheGet(chatId, userId) {
  const k = cacheKey(chatId, userId);
  const e = memberCache.get(k);
  if (!e) return null;
  if (Date.now() > e.expires) {
    memberCache.delete(k);
    return null;
  }
  return e.ok;
}

function cacheSet(chatId, userId, ok) {
  memberCache.set(cacheKey(chatId, userId), {
    expires: Date.now() + (ok ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
    ok,
  });
}

/**
 * Drop one user's cached answers. Called when Telegram tells us the user's
 * membership changed (`chat_member` update) so a leave takes effect on the very
 * next message instead of waiting for the TTL.
 */
function invalidateUser(userId) {
  const suffix = `:${userId}`;
  for (const key of memberCache.keys()) {
    if (key.endsWith(suffix)) memberCache.delete(key);
  }
}

/** Drop one (chat, user) pair. */
function invalidate(chatId, userId) {
  memberCache.delete(cacheKey(chatId, userId));
}

function clearCache() {
  memberCache.clear();
}

function getState() {
  return readState();
}

function isEnabled() {
  const state = readState();
  return Boolean(state.enabled) && state.chats.length > 0;
}

/**
 * Re-read the config from the DB before a check. A single indexed row read is
 * cheaper than a wrong gate, and it means a chat added or removed from another
 * instance (or a title change) takes effect on the next update instead of
 * waiting for the file cache to go stale.
 */
async function refreshState() {
  return readStateFresh();
}

/**
 * Telegram reports membership through several statuses. `restricted` counts as
 * a member only when `is_member` is true — a restricted user with
 * is_member=false is effectively banned from the chat.
 */
function statusIsMember(status, isMember) {
  if (status === 'creator' || status === 'administrator' || status === 'member') {
    return true;
  }
  if (status === 'restricted') return isMember === true;
  return false;
}

/**
 * @returns {Promise<{ok: boolean, failed: Array, errors: Array}>}
 *   ok:false means "definitely not a member of at least one chat".
 *   errors lists chats that could not be checked (treated as pass-through).
 */
async function checkMembership(telegram, userId, chats) {
  const failed = [];
  const errors = [];

  for (const chat of chats) {
    const cached = cacheGet(chat.id, userId);
    if (cached === true) continue;
    if (cached === false) {
      failed.push(chat);
      continue;
    }

    try {
      const res = await telegram.callApi('getChatMember', {
        chat_id: chat.id,
        user_id: userId,
      });
      const ok = statusIsMember(res?.status, res?.is_member);
      cacheSet(chat.id, userId, ok);
      if (!ok) failed.push(chat);
    } catch (err) {
      // Distinguish "not a member" from "could not ask". Telegram returns
      // 400 USER_NOT_PARTICIPANT for a non-member of a channel; a 403 means
      // the bot itself is not in the chat, which is a config problem, not a
      // reason to block the user.
      const desc = String(err?.description || err?.message || '');
      if (/USER_NOT_PARTICIPANT|user not found/i.test(desc)) {
        cacheSet(chat.id, userId, false);
        failed.push(chat);
      } else {
        errors.push({ chat, message: desc });
        console.warn(
          `[JoinGate] could not check ${chat.id}: ${desc.slice(0, 120)}`
        );
      }
    }
  }

  return { ok: failed.length === 0, failed, errors };
}

/**
 * Numbered list with the chat kind and, when public, its @username — "test"
 * alone does not tell the user whether they are missing a channel or a group.
 */
function buildGateMessage(failedChats, t) {
  const lines = failedChats.map((c, i) => {
    const kind = c.type === 'channel' ? t('joingate.kind_channel') : t('joingate.kind_group');
    const handle = c.username ? ` — @${c.username}` : '';
    return `${i + 1}. ${kind} ${c.title}${handle}`;
  });
  return t('joingate.blocked', { chats: lines.join('\n') });
}

/**
 * Inline keyboard with one button per missing chat. Uses the public username
 * link when known, otherwise the stored invite link. Chats with neither are
 * listed as text only — the user still sees which one is missing.
 */
function buildGateKeyboard(failedChats, t) {
  const rows = [];
  for (const chat of failedChats) {
    const url = chat.username
      ? `https://t.me/${chat.username}`
      : chat.inviteLink || null;
    if (!url) continue;
    const kind = chat.type === 'channel' ? '📢' : '👥';
    rows.push([
      { text: `${kind} ${chat.title.slice(0, 50)}`, url, style: 'primary' },
    ]);
  }
  if (!rows.length) return undefined;
  // Localised through t, not a hardcoded Persian string — the gate is shown to
  // users whose language may be English.
  const label = t ? t('joingate.btn_joined') : 'I joined';
  rows.push([{ text: `✅ ${label}`, callback_data: 'jg:recheck', style: 'success' }]);
  return { inline_keyboard: rows };
}

function isOwner(userId) {
  return userId != null && Number(userId) === Number(config.ownerTelegramId);
}

/**
 * Telegram sends `chat_member` when someone joins, leaves or is removed from a
 * chat the bot administers. Dropping the cached answer here means a leave takes
 * effect on the user's very next message instead of after the positive TTL.
 *
 * This is an optimisation, not the guarantee: it only fires for chats where the
 * bot is an admin, and Telegram does not deliver these updates unless they are
 * listed in `allowed_updates`. The TTL is what bounds the staleness when this
 * never arrives.
 *
 * @returns {boolean} true when the update was relevant and the cache was cleared
 */
function handleChatMemberUpdate(update) {
  const chatId = update?.chat?.id;
  const user = update?.new_chat_member?.user;
  const userId = user?.id;
  if (!chatId || !userId) return false;
  invalidate(String(chatId), userId);
  return true;
}

module.exports = {
  prime,
  refreshState,
  CACHE_TTL_MS,
  POSITIVE_TTL_MS,
  NEGATIVE_TTL_MS,
  SOFT_CHAT_LIMIT,
  getState,
  isEnabled,
  isOwner,
  checkMembership,
  buildGateMessage,
  buildGateKeyboard,
  statusIsMember,
  handleChatMemberUpdate,
  invalidate,
  invalidateUser,
  clearCache,
};
