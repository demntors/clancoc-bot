const config = require('../config');
const { getCurrentWar } = require('../api/clash');
const { findOurCwlWar } = require('./cwlService');
const { getCapitalRaidSeasons } = require('../api/clash');
const {
  parseClashTime,
  stripEmojis,
  formatTag,
  normalizeTag,
  warStateLabel,
  formatWarTime,
  getAttacksPerMember,
} = require('../utils/helpers');
const { extractMembers, countAttacks } = require('./warHtml');
const {
  getNotifySettings,
  toggleNotifySetting,
  NOTIFY_KEYS,
  CAPITAL_NOTIFY_KEYS,
} = require('./settingsService');
const { memberAttackCount } = require('./capitalNotify');

function summarizeWar(war, isCwl, meta, lang) {
  if (!war || !war.state || war.state === 'notInWar') {
    return {
      active: false,
      isCwl: false,
      state: 'notInWar',
      stateLabel: warStateLabel('notInWar', lang),
      opponent: null,
      ourStars: null,
      theirStars: null,
      ourDestruction: null,
      theirDestruction: null,
      attacksUsed: null,
      attacksMax: null,
      startLabel: null,
      endLabel: null,
      cwlDay: null,
      cwlTotalDays: null,
    };
  }

  const members = extractMembers(war);
  const atkPer = getAttacksPerMember(war, isCwl);
  const teamSize = war.teamSize || members.length || 0;
  const start = parseClashTime(war.startTime);
  const end = parseClashTime(war.endTime);

  return {
    active: true,
    isCwl: Boolean(isCwl),
    state: war.state,
    stateLabel: warStateLabel(war.state, lang),
    opponent: stripEmojis(war.opponent?.name || '') || war.opponent?.tag || '—',
    opponentTag: formatTag(war.opponent?.tag),
    ourStars: war.clan?.stars ?? 0,
    theirStars: war.opponent?.stars ?? 0,
    ourDestruction: Number(war.clan?.destructionPercentage) || 0,
    theirDestruction: Number(war.opponent?.destructionPercentage) || 0,
    attacksUsed: countAttacks(members),
    attacksMax: teamSize * atkPer,
    teamSize,
    startLabel: start ? formatWarTime(start, lang) : null,
    endLabel: end ? formatWarTime(end, lang) : null,
    cwlDay: meta?.cwlDay || null,
    cwlTotalDays: meta?.cwlTotalDays || null,
  };
}

function summarizeRaid(season, lang) {
  if (!season) {
    return { active: false, state: null, stateLabel: '—' };
  }
  const members = season.members || [];
  const pending = members.filter((m) => memberAttackCount(m) <= 0).length;
  const start = parseClashTime(season.startTime);
  const end = parseClashTime(season.endTime);
  const state = season.state || 'unknown';
  const stateLabel =
    state === 'ongoing'
      ? lang === 'en'
        ? 'Ongoing'
        : 'در جریان'
      : state === 'ended'
        ? lang === 'en'
          ? 'Ended'
          : 'پایان‌یافته'
        : state;

  return {
    active: state === 'ongoing',
    state,
    stateLabel,
    loot: season.capitalTotalLoot ?? 0,
    raidsCompleted: season.raidsCompleted ?? 0,
    totalAttacks: season.totalAttacks ?? 0,
    districtsDestroyed: season.enemyDistrictsDestroyed ?? 0,
    memberCount: members.length,
    pendingAttacks: members.length ? pending : null,
    startLabel: start ? formatWarTime(start, lang) : null,
    endLabel: end ? formatWarTime(end, lang) : null,
  };
}

async function buildDashboard({ lang = 'fa' } = {}) {
  let warSummary;
  let cwlFound = null;

  try {
    cwlFound = await findOurCwlWar();
  } catch (err) {
    console.warn('[MiniApp] CWL lookup:', err.message);
  }

  if (cwlFound?.war && cwlFound.war.state !== 'notInWar') {
    warSummary = summarizeWar(
      cwlFound.war,
      true,
      {
        cwlDay: cwlFound.cwlDay,
        cwlTotalDays: cwlFound.cwlTotalDays,
      },
      lang
    );
  } else {
    let war = null;
    try {
      war = await getCurrentWar();
    } catch (err) {
      if (err.isNotFound) war = { state: 'notInWar' };
      else throw err;
    }
    warSummary = summarizeWar(war, false, null, lang);
  }

  let raidSummary;
  try {
    const data = await getCapitalRaidSeasons(config.clanTag, 1);
    raidSummary = summarizeRaid(data?.items?.[0] || null, lang);
  } catch (err) {
    console.warn('[MiniApp] raid lookup:', err.message);
    raidSummary = { active: false, state: null, stateLabel: '—', error: true };
  }

  let notify = null;
  if (config.telegramGroupId) {
    try {
      notify = await getNotifySettings(config.telegramGroupId);
    } catch (err) {
      console.warn('[MiniApp] notify settings:', err.message);
    }
  }

  return {
    clanTag: formatTag(config.clanTag),
    groupConfigured: Boolean(config.telegramGroupId),
    war: warSummary,
    raid: raidSummary,
    notify,
    notifyKeys: {
      war: NOTIFY_KEYS,
      cwl: NOTIFY_KEYS,
      capital: CAPITAL_NOTIFY_KEYS,
    },
    generatedAt: new Date().toISOString(),
  };
}

async function toggleGroupNotify(scope, key, userId) {
  if (!config.telegramGroupId) {
    const err = new Error('group_not_configured');
    err.code = 'group_not_configured';
    throw err;
  }
  if (Number(userId) !== Number(config.ownerTelegramId)) {
    const err = new Error('owner_only');
    err.code = 'owner_only';
    throw err;
  }
  return toggleNotifySetting(config.telegramGroupId, scope, key);
}

module.exports = {
  buildDashboard,
  toggleGroupNotify,
  summarizeWar,
  summarizeRaid,
};
