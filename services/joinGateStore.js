/**
 * Persistence for the force-join gate.
 *
 * Deliberately a JSON file next to maintenance.json rather than a table: the
 * gate has to answer on *every* update, including ones that arrive while the
 * database is down. A gate that fails because Postgres is unreachable would
 * lock the whole bot out — exactly when the owner needs it to work.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const FILE_PATH = path.join(DATA_DIR, 'joingate.json');

console.log(`[JoinGateStore] state file: ${FILE_PATH}`);

const DEFAULT_STATE = {
  enabled: false,
  chats: [],
  updatedAt: null,
  updatedBy: null,
};

/** Telegram chat ids are negative for groups/channels; keep them as strings. */
function normalizeChatId(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!/^-?\d+$/.test(s)) return null;
  return s;
}

function normalizeChat(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = normalizeChatId(raw.id);
  if (!id) return null;
  const type = raw.type === 'group' || raw.type === 'supergroup'
    ? 'group'
    : raw.type === 'channel'
      ? 'channel'
      : null;
  if (!type) return null;
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim().slice(0, 128)
      : id;
  const username =
    typeof raw.username === 'string' && raw.username.trim()
      ? raw.username.trim().replace(/^@/, '')
      : null;
  const inviteLink =
    typeof raw.inviteLink === 'string' && /^https:\/\/t\.me\//.test(raw.inviteLink)
      ? raw.inviteLink
      : null;
  return { id, type, title, username, inviteLink };
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readState() {
  try {
    if (!fs.existsSync(FILE_PATH)) return { ...DEFAULT_STATE, chats: [] };
    const parsed = JSON.parse(fs.readFileSync(FILE_PATH, 'utf8'));
    const chats = Array.isArray(parsed.chats)
      ? parsed.chats.map(normalizeChat).filter(Boolean)
      : [];
    return {
      enabled: Boolean(parsed.enabled),
      chats,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      updatedBy:
        parsed.updatedBy != null && Number.isFinite(Number(parsed.updatedBy))
          ? Number(parsed.updatedBy)
          : null,
    };
  } catch (err) {
    console.warn('[JoinGateStore] read failed:', err.message);
    return { ...DEFAULT_STATE, chats: [] };
  }
}

function writeState(state) {
  ensureDir();
  const chats = (state.chats || []).map(normalizeChat).filter(Boolean);
  // De-duplicate by id, last write wins — two quick taps must not add twice.
  const seen = new Map();
  for (const c of chats) seen.set(c.id, c);

  const payload = {
    enabled: Boolean(state.enabled),
    chats: [...seen.values()],
    updatedAt: state.updatedAt || new Date().toISOString(),
    updatedBy: state.updatedBy != null ? Number(state.updatedBy) : null,
  };
  const tmp = `${FILE_PATH}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, FILE_PATH);
  return payload;
}

module.exports = {
  readState,
  writeState,
  normalizeChat,
  normalizeChatId,
  DEFAULT_STATE,
  FILE_PATH,
};
