const config = require('../config');
const { getCurrentWar, getCapitalRaidSeasons } = require('../api/clash');
const { findOurCwlWar } = require('./cwlService');
const {
  parseClashTime,
  stripEmojis,
  formatTag,
  warStateLabel,
  formatWarTime,
  getAttacksPerMember,
} = require('../utils/helpers');
const { extractMembers, countAttacks } = require('./warHtml');
const {
  getNotifySettings,
  toggleNotifySetting,
  getChatLanguage,
  NOTIFY_KEYS,
  CWL_EXTRA_NOTIFY_KEYS,
  CAPITAL_NOTIFY_KEYS,
} = require('./settingsService');
const { memberAttackCount } = require('./capitalNotify');

function toIso(date) {
  if (!date || !(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function warTitle(isCwl, state, meta, lang) {
  const fa = lang !== 'en';
  if (!state || state === 'notInWar') {
    return fa ? '⚔️ وار' : '⚔️ War';
  }
  if (isCwl) {
    if (meta?.cwlDay && meta?.cwlTotalDays) {
      return fa
        ? `🏟 لیگ · روز ${meta.cwlDay}/${meta.cwlTotalDays}`
        : `🏟 CWL · Day ${meta.cwlDay}/${meta.cwlTotalDays}`;
    }
    return fa ? '🏟 لیگ کلن‌ها' : '🏟 CWL';
  }
  return fa ? '⚔️ وار' : '⚔️ War';
}

function summarizeWar(war, isCwl, meta, lang) {
  if (!war || !war.state || war.state === 'notInWar') {
    return {
      active: false,
      isCwl: false,
      state: 'notInWar',
      stateLabel: warStateLabel('notInWar', lang),
      title: warTitle(false, 'notInWar', null, lang),
      opponent: null,
      ourStars: null,
      theirStars: null,
      ourDestruction: null,
      theirDestruction: null,
      attacksUsed: null,
      attacksMax: null,
      startLabel: null,
      endLabel: null,
      startAt: null,
      endAt: null,
      timerTarget: null,
      timerMode: null,
      cwlDay: null,
      cwlTotalDays: null,
    };
  }

  const members = extractMembers(war);
  const atkPer = getAttacksPerMember(war, isCwl);
  const teamSize = war.teamSize || members.length || 0;
  const start = parseClashTime(war.startTime);
  const end = parseClashTime(war.endTime);

  let timerTarget = null;
  let timerMode = null;
  if (war.state === 'preparation' && start) {
    timerTarget = toIso(start);
    timerMode = 'to_start';
  } else if ((war.state === 'inWar' || war.state === 'warEnded') && end) {
    timerTarget = toIso(end);
    timerMode = war.state === 'inWar' ? 'to_end' : 'ended';
  }

  return {
    active: true,
    isCwl: Boolean(isCwl),
    state: war.state,
    stateLabel: warStateLabel(war.state, lang),
    title: warTitle(isCwl, war.state, meta, lang),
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
    startAt: toIso(start),
    endAt: toIso(end),
    timerTarget,
    timerMode,
    cwlDay: meta?.cwlDay || null,
    cwlTotalDays: meta?.cwlTotalDays || null,
  };
}

function summarizeRaid(season, lang) {
  if (!season) {
    return {
      active: false,
      state: null,
      stateLabel: '—',
      title: lang === 'en' ? '🏛 Capital Raid' : '🏛 رید کپیتال',
      startAt: null,
      endAt: null,
      timerTarget: null,
      timerMode: null,
    };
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

  let timerTarget = null;
  let timerMode = null;
  if (state === 'ongoing' && end) {
    timerTarget = toIso(end);
    timerMode = 'to_end';
  } else if (state === 'ended' && end) {
    timerTarget = toIso(end);
    timerMode = 'ended';
  }

  return {
    active: state === 'ongoing',
    state,
    stateLabel,
    title: lang === 'en' ? '🏛 Capital Raid' : '🏛 رید کپیتال',
    loot: season.capitalTotalLoot ?? 0,
    raidsCompleted: season.raidsCompleted ?? 0,
    totalAttacks: season.totalAttacks ?? 0,
    districtsDestroyed: season.enemyDistrictsDestroyed ?? 0,
    memberCount: members.length,
    pendingAttacks: members.length ? pending : null,
    startLabel: start ? formatWarTime(start, lang) : null,
    endLabel: end ? formatWarTime(end, lang) : null,
    startAt: toIso(start),
    endAt: toIso(end),
    timerTarget,
    timerMode,
  };
}

async function resolveDashboardLang(preferred) {
  if (preferred === 'fa' || preferred === 'en') return preferred;
  if (config.telegramGroupId) {
    try {
      const g = await getChatLanguage(config.telegramGroupId);
      if (g === 'en' || g === 'fa') return g;
    } catch (_) {}
  }
  return 'fa';
}

async function buildDashboard({ lang = 'fa' } = {}) {
  const resolvedLang = await resolveDashboardLang(lang);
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
      resolvedLang
    );
  } else {
    let war = null;
    try {
      war = await getCurrentWar();
    } catch (err) {
      if (err.isNotFound) war = { state: 'notInWar' };
      else throw err;
    }
    warSummary = summarizeWar(war, false, null, resolvedLang);
  }

  let raidSummary;
  try {
    const data = await getCapitalRaidSeasons(config.clanTag, 1);
    raidSummary = summarizeRaid(data?.items?.[0] || null, resolvedLang);
  } catch (err) {
    console.warn('[MiniApp] raid lookup:', err.message);
    raidSummary = {
      active: false,
      state: null,
      stateLabel: '—',
      title: resolvedLang === 'en' ? '🏛 Capital Raid' : '🏛 رید کپیتال',
      error: true,
      timerTarget: null,
      timerMode: null,
    };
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
    lang: resolvedLang,
    war: warSummary,
    raid: raidSummary,
    notify,
    notifyKeys: {
      war: NOTIFY_KEYS,
      cwl: [...NOTIFY_KEYS, ...CWL_EXTRA_NOTIFY_KEYS],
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
