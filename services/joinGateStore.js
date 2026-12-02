/**
 * Persistence for the force-join gate.
 *
 * Postgres is the source of truth; a JSON file is the read-through cache so
 * the gate can still answer on updates that arrive while the DB is down.
 *
 * Why not the file alone: on a host with an ephemeral disk (or a DATA_DIR that
 * moves between releases) the config silently vanished, which looked exactly
 * like "the gate turned itself off". Why not the DB alone: the gate runs on
 * *every* update, so a DB round-trip there adds latency to the hot path and
 * would lock everyone out during an outage.
 *
 * Writes go to the DB first, then the file. Reads use memory, then the file,
 * and only touch the DB on an explicit refresh.
 */
const fs = require('fs');
const path = require('path');
const { query } = require('../database');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const FILE_PATH = path.join(DATA_DIR, 'joingate.json');

console.log(`[JoinGateStore] cache file: ${FILE_PATH}`);

const DEFAULT_STATE = {
  enabled: false,
  chats: [],
  updatedAt: null,
  updatedBy: null,
};

/** How long a file read is trusted before re-reading from disk. */
const MEM_TTL_MS = 30 * 1000;

/** @type {{ value: any, expires: number } | null} */
let mem = null;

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
  const type =
    raw.type === 'group' || raw.type === 'supergroup'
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
    typeof raw.inviteLink === 'string' &&
    /^https:\/\/t\.me\//.test(raw.inviteLink)
      ? raw.inviteLink
      : null;
  return { id, type, title, username, inviteLink };
}

function normalizeState(parsed) {
  const chats = Array.isArray(parsed?.chats)
    ? parsed.chats.map(normalizeChat).filter(Boolean)
    : [];
  return {
    enabled: Boolean(parsed?.enabled),
    chats,
    updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    updatedBy:
      parsed?.updatedBy != null && Number.isFinite(Number(parsed.updatedBy))
        ? Number(parsed.updatedBy)
        : null,
  };
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readFileState() {
  try {
    if (!fs.existsSync(FILE_PATH)) return null;
    return normalizeState(JSON.parse(fs.readFileSync(FILE_PATH, 'utf8')));
  } catch (err) {
    console.warn('[JoinGateStore] file read failed:', err.message);
    return null;
  }
}

function writeFileState(state) {
  try {
    ensureDir();
    const tmp = `${FILE_PATH}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, FILE_PATH);
  } catch (err) {
    // A read-only disk must not break the gate; the DB already has the truth.
    console.warn('[JoinGateStore] file write failed:', err.message);
  }
}

async function readDbState() {
  try {
    const res = await query(
      `SELECT enabled, chats_json, updated_at, updated_by
         FROM join_gate WHERE id = 1`
    );
    const row = res.rows[0];
    if (!row) return null;
    return normalizeState({
      enabled: row.enabled,
      chats: row.chats_json,
      updatedAt: row.updated_at
        ? new Date(row.updated_at).toISOString()
        : null,
      updatedBy: row.updated_by,
    });
  } catch (err) {
    console.warn('[JoinGateStore] db read failed:', err.message);
    return null;
  }
}

async function writeDbState(state) {
  try {
    await query(
      `INSERT INTO join_gate (id, enabled, chats_json, updated_at, updated_by)
       VALUES (1, $1, $2::jsonb, NOW(), $3)
       ON CONFLICT (id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         chats_json = EXCLUDED.chats_json,
         updated_at = NOW(),
         updated_by = EXCLUDED.updated_by`,
      [state.enabled, JSON.stringify(state.chats), state.updatedBy]
    );
    return true;
  } catch (err) {
    console.warn('[JoinGateStore] db write failed:', err.message);
    return false;
  }
}

function setMem(state) {
  mem = { value: state, expires: Date.now() + MEM_TTL_MS };
  return state;
}

/**
 * Synchronous read for the middleware hot path. Serves from memory, then the
 * file; never awaits. Returns DEFAULT_STATE (gate off) when nothing is cached
 * yet — `prime()` fills it at boot.
 */
function readState() {
  if (mem && Date.now() < mem.expires) return mem.value;

  const fromFile = readFileState();
  if (fromFile) return setMem(fromFile);

  return { ...DEFAULT_STATE, chats: [] };
}

/** Async read that consults the DB — call at boot and after a write. */
async function readStateFresh() {
  const fromDb = await readDbState();
  if (fromDb) {
    writeFileState(fromDb);
    return setMem(fromDb);
  }
  // DB unavailable or the table is missing: fall back to the file so a DB
  // outage does not silently disable the gate.
  const fromFile = readFileState();
  if (fromFile) return setMem(fromFile);
  return setMem({ ...DEFAULT_STATE, chats: [] });
}

async function writeState(state) {
  const chats = (state.chats || []).map(normalizeChat).filter(Boolean);
  // De-duplicate by id, last write wins — two quick taps must not add twice.
  const seen = new Map();
  for (const c of chats) seen.set(c.id, c);

  const payload = normalizeState({
    enabled: Boolean(state.enabled),
    chats: [...seen.values()],
    updatedAt: new Date().toISOString(),
    updatedBy: state.updatedBy,
  });

  await writeDbState(payload);
  writeFileState(payload);
  return setMem(payload);
}

/** Load the DB copy into memory at boot. */
async function prime() {
  try {
    const state = await readStateFresh();
    if (state.chats.length) {
      console.log(
        `[JoinGateStore] primed: enabled=${state.enabled} chats=${state.chats.length}`
      );
    }
    return state;
  } catch (err) {
    console.warn('[JoinGateStore] prime failed:', err.message);
    return { ...DEFAULT_STATE, chats: [] };
  }
}

function clearMem() {
  mem = null;
}

module.exports = {
  readState,
  readStateFresh,
  writeState,
  prime,
  clearMem,
  normalizeChat,
  normalizeChatId,
  DEFAULT_STATE,
  FILE_PATH,
};
