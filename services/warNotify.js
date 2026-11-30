const config = require('../config');
const { tgLog } = require('../utils/telegramLogger');
const { withTelegramRetry } = require('../utils/telegramSafe');
const {
  escapeHtml,
  resultLabel,
  parseClashTime,
  stripEmojis,
  getAttacksPerMember,
  formatTag,
  tgUserLink,
  normalizeTag,
} = require('../utils/helpers');
const { t, isRtl } = require('../utils/i18n');
const { getChatLanguage, isNotifyEnabled } = require('./settingsService');
const { formatCwlDayLabel, buildCwlLeagueKey } = require('./cwlService');
const {
  claimNotification,
  releaseNotification,
  buildWarKey,
  buildWarKeyFromSaved,
} = require('./warState');
const {
  extractMembers,
  countAttacks,
  getPendingAttackers,
  buildPendingAttackersHtml,
  buildWarRichHtml,
} = require('./warHtml');
const { getLinksForTags } = require('./linkService');

async function groupLang() {
  if (!config.telegramGroupId) return 'fa';
  try {
    return await getChatLanguage(config.telegramGroupId);
  } catch {
    return 'fa';
  }
}

async function groupNotifyEnabled(scope, key) {
  if (!config.telegramGroupId) return true;
  try {
    return await isNotifyEnabled(config.telegramGroupId, scope, key);
  } catch {
    returnreturn true;
  }
}

/** Strip rich HTML to a readable plain-text fallback (#18). */
function htmlToPlain(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function sendToGroup(bot, html, lang = 'fa') {
  if (!config.telegramGroupId) {
    console.warn('[WarMonitor] TELEGRAM_GROUP_ID not set, skipping notification');
    await tgLog.warn(
      'TELEGRAM_GROUP_ID not set; group notification skipped',
      null,
      { module: 'WarMonitor' }
    );
    return false;
  }
  try {
    await withTelegramRetry(
      () =>
        bot.telegram.callApi('sendRichMessage', {
          chat_id: config.telegramGroupId,
          rich_message: { html, is_rtl: isRtl(lang) },
        }),
      { maxRetries: config.telegramMaxRetries }
    );
    return true;
  } catch (err) {
    console.error('[WarMonitor] Failed to send rich message:', err.message);
    await tgLog.error('Failed to send rich message to group', err.message, {
      module: 'WarMonitor',
    });
    const plain =
      htmlToPlain(html) || t('notify.fallback_plain', { lng: lang });
    try {
      await withTelegramRetry(
        () =>
          bot.telegram.sendMessage(config.telegramGroupId, plain, {
            disable_web_page_preview: true,
          }),
        { maxRetries: config.telegramMaxRetries }
      );
      return true;
    } catch (e2) {
      console.error('[WarMonitor] Fallback also failed:', e2.message);
      await tgLog.error('Fallback group message also failed', e2.message, {
        module: 'WarMonitor',
      });
      return false;
    }
  }
}

async function sendClaimed(bot, html, lang, warKey, event) {
  const sent = await sendToGroup(bot, html, lang);
  if (!sent) {
    try {
      await releaseNotification(warKey, event);
      console.warn(
        `[WarMonitor] Released claim after send failure: ${event} (${warKey})`
      );
    } catch (err) {
      console.warn('[WarMonitor] releaseNotification failed:', err.message);
    }
  }
  return sent;
}

/** Claim → build → send; release claim if build throws (#16). */
async function claimBuildSend(bot, warKey, event, buildFn) {
  if (!(await claimNotification(warKey, event))) return false;
  let html;
  try {
    html = await buildFn();
  } catch (err) {
    console.error(
      `[WarMonitor] notify build failed (${event}):`,
      err?.message || err
    );
    try {
      await releaseNotification(warKey, event);
    } catch (_) {}
    await tgLog
      .error('notify build failed', err?.stack || String(err), {
        module: 'WarMonitor',
        context: { event, warKey },
      })
      .catch(() => {});
    return false;
  }
  if (!html) {
    try {
      await releaseNotification(warKey, event);
    } catch (_) {}
    return false;
  }
  const lang = await groupLang();
  return sendClaimed(bot, html, lang, warKey, event);
}

async function notifyPreparation(bot, war) {
  if (!(await groupNotifyEnabled('war', 'preparation'))) return;
  const warKey = buildWarKey(war);
  const event = 'preparation';
  const sent = await claimBuildSend(bot, warKey, event, async () => {
    const lang = await groupLang();
    const title = t('notify.prep_title', { lng: lang });
    return buildWarRichHtml(war, title, '', null, lang);
  });
  if (sent) {
    await tgLog.info('Notification sent: preparation started', null, {
      module: 'WarMonitor',
    });
  }
}

async function notifyCwlLeagueStart(bot, war, meta) {
  if (!meta || meta.cwlDay !== 1) return;
  if (!war || war.state !== 'preparation') return;
  if (!(await groupNotifyEnabled('cwl', 'preparation'))) return;
  const leagueKey = buildCwlLeagueKey(meta.cwlSeason);
  const event = 'cwl_league_preparation';
  const sent = await claimBuildSend(bot, leagueKey, event, async () => {
    const lang = await groupLang();
    const title = t('notify.cwl_league_start', { lng: lang });
    return buildWarRichHtml(war, title, '', meta, lang);
  });
  if (sent) {
    await tgLog.info(
      'Notification sent: CWL league start (day 1 preparation)',
      null,
      { module: 'WarMonitor' }
    );
  }
}

async function notifyBattleStart(bot, war, isCwl = false) {
  const scope = isCwl ? 'cwl' : 'war';
  if (!(await groupNotifyEnabled(scope, 'battle_start'))) return;
  const warKey = buildWarKey(war);
  const event = isCwl ? 'cwl_battle_start' : 'battle_start';
  const sent = await claimBuildSend(bot, warKey, event, async () => {
    const lang = await groupLang();
    const members = extractMembers(war);
    const attacksUsed = countAttacks(members);
    const maxAttacks =
      (war.teamSize || members.length) * getAttacksPerMember(war, isCwl);
    const extra = `<p>${t('war.attacks_line', {
      lng: lang,
      used: attacksUsed,
      max: maxAttacks,
    })}</p>`;
    const title = isCwl
      ? t('notify.battle_start_cwl', { lng: lang })
      : t('notify.battle_start', { lng: lang });
    return buildWarRichHtml(
      war,
      title,
      extra,
      war.__cwlMeta || null,
      lang
    );
  });
  if (sent) {
    await tgLog.info(
      'Notification sent: battle started' + (isCwl ? ' (CWL)' : ''),
      null,
      { module: 'WarMonitor' }
    );
  }
}

async function notifyOneHourLeft(bot, war, isCwl = false) {
  const scope = isCwl ? 'cwl' : 'war';
  if (!(await groupNotifyEnabled(scope, 'one_hour_left'))) return;
  const warKey = buildWarKey(war);
  const event = isCwl ? 'cwl_one_hour_left' : 'one_hour_left';

  const end = parseClashTime(war.endTime);
  if (!end) return;

  const msLeft = end.getTime() - Date.now();
  if (msLeft < 50 * 60 * 1000 || msLeft > 70 * 60 * 1000) return;

  const sent = await claimBuildSend(bot, warKey, event, async () => {
    const lang = await groupLang();
    const our = war.clan || {};
    const their = war.opponent || {};
    const ourName = stripEmojis(our.name || '—') || '—';
    const oppName = stripEmojis(their.name || '—') || '—';
    const members = extractMembers(war);
    const atkPer = getAttacksPerMember(war, isCwl);
    const attacksUsed = countAttacks(members);
    const teamSize = war.teamSize || members.length || 0;
    const maxAttacks = teamSize * atkPer;
    const ourStars = our.stars ?? 0;
    const maxStars = teamSize * 3;

    let pendingHtml;
    let pendingCount = 0;
    if (!isCwl && teamSize > 0 && ourStars >= maxStars) {
      pendingHtml = `<p>${t('notify.pending_all_stars', { lng: lang })}</p>`;
    } else {
      pendingHtml = await buildPendingAttackersHtml(members, atkPer, lang);
      pendingCount = getPendingAttackers(members, atkPer).length;
    }

    const dayLine =
      war.__cwlMeta && war.__cwlMeta.cwlDay
        ? `<p>📅 ${formatCwlDayLabel(
            war.__cwlMeta.cwlDay,
            war.__cwlMeta.cwlTotalDays,
            lang
          )} CWL</p>`
        : '';

    const footer =
      pendingCount > 0
        ? `<p>${t('notify.pending_footer', { lng: lang })}</p>`
        : '';

    const title = isCwl
      ? t('notify.one_hour_cwl', { lng: lang })
      : t('notify.one_hour', { lng: lang });

    return `<h2>${title}</h2>
${dayLine}
<table bordered striped compact>
<tr><th>${t('common.clan', { lng: lang })}</th><th>${t('common.stars', { lng: lang })}</th><th>${t('common.destruction', { lng: lang })}</th></tr>
<tr><td>🏰 ${escapeHtml(ourName)}</td><td>${ourStars} ⭐</td><td>${(our.destructionPercentage ?? 0).toFixed(1)}%</td></tr>
<tr><td>⚡ ${escapeHtml(oppName)}</td><td>${their.stars ?? 0} ⭐</td><td>${(their.destructionPercentage ?? 0).toFixed(1)}%</td></tr>
</table>
<p>${t('war.attacks_line', { lng: lang, used: attacksUsed, max: maxAttacks })}</p>
${pendingHtml}
${footer}`.trim();
  });

  if (sent) {
    await tgLog.info(
      'Notification sent: 1 hour left' + (isCwl ? ' (CWL)' : ''),
      null,
      { module: 'WarMonitor' }
    );
  }
}

async function notifyWarEndedFromSaved(bot, last, isCwl = false) {
  if (!last || !last.opponent_tag) return;
  const scope = isCwl ? 'cwl' : 'war';
  if (!(await groupNotifyEnabled(scope, 'war_ended'))) return;
  const warKey = buildWarKeyFromSaved(last);
  if (!warKey) return;
  const event = isCwl ? 'cwl_war_ended' : 'war_ended';
  const sent = await claimBuildSend(bot, warKey, event, async () => {
    const lang = await groupLang();
    const ourStars = last.our_stars ?? 0;
    const theirStars = last.their_stars ?? 0;
    const ourDest = Number(last.our_destruction ?? 0);
    const theirDest = Number(last.their_destruction ?? 0);
    let result = 'tie';
    if (ourStars > theirStars) result = 'win';
    else if (ourStars < theirStars) result = 'lose';
    else if (ourDest > theirDest) result = 'win';
    else if (ourDest < theirDest) result = 'lose';
    const title = isCwl
      ? t('notify.war_ended_cwl', { lng: lang })
      : t('.notify.war_ended', { lng: lang });
    return `<h2>${title}</h2>
<p><i>${t('notify.offline_note', { lng: lang })}</i></p>
<table bordered striped compact>
<tr><th>${t('common.clan', { lng: lang })}</th><th>${t('common.stars', { lng: lang })}</th><th>${t('common.destruction', { lng: lang })}</th></tr>
<tr><td>🏰 ${t('common.our_clan', { lng: lang })}</td><td>${ourStars} ⭐</td><td>${ourDest.toFixed(1)}%</td></tr>
<tr><td>⚡ ${t('common.opponent', { lng: lang })}</td><td>${theirStars} ⭐</td><td>${theirDest.toFixed(1)}%</td></tr>
</table>
<p>${t('notify.result_line', {
      lng: lang,
      result: resultLabel(result, lang),
    })}</p>`.trim();
  });
  if (sent) {
    await tgLog.info(
      'Notification sent: war ended (from saved state)' +
        (isCwl ? ' (CWL)' : ''),
      null,
      { module: 'WarMonitor' }
    );
  }
}

async function notifyWarEnded(bot, war, isCwl = false) {
  const scope = isCwl ? 'cwl' : 'war';
  if (!(await groupNotifyEnabled(scope, 'war_ended'))) return;
  const warKey = buildWarKey(war);
  const event = isCwl ? 'cwl_war_ended' : 'war_ended';
  const sent = await claimBuildSend(bot, warKey, event, async () => {
    const lang = await groupLang();
    const our = war.clan || {};
    const their = war.opponent || {};
    let result = 'tie';
    if ((our.stars || 0) > (their.stars || 0)) result = 'win';
    else if ((our.stars || 0) < (their.stars || 0)) result = 'lose';
    else if ((our.destructionPercentage || 0) > (their.destructionPercentage || 0))
      result = 'win';
    else if ((our.destructionPercentage || 0) < (their.destructionPercentage || 0))
      result = 'lose';
    const extra = `<p>${t('notify.result_line', {
      lng: lang,
      result: resultLabel(result, lang),
    })}</p>`;
    const title = isCwl
      ? t('notify.war_ended_cwl', { lng: lang })
      : t('notify.war_ended', { lng: lang });
    return buildWarRichHtml(
      war,
      title,
      extra,
      war.__cwlMeta || null,
      lang
    );
  });
  if (sent) {
    await tgLog.info(
      'Notification sent: war ended' + (isCwl ? ' (CWL)' : ''),
      null,
      { module: 'WarMonitor' }
    );
  }
}

/** Diff previous vs current members to find newly landed attacks. */
function findNewAttacks(prevMembers, nextMembers) {
  const prevMap = new Map();
  for (const m of prevMembers || []) {
    if (!m?.tag) continue;
    prevMap.set(m.tag, (m.attacks || []).length);
  }
  const found = [];
  for (const m of nextMembers || []) {
    if (!m?.tag) continue;
    const prevCount = prevMap.get(m.tag) || 0;
    const attacks = m.attacks || [];
    const nowCount = attacks.length;
    if (nowCount <= prevCount) continue;
    for (let i = prevCount; i < nowCount; i++) {
      found.push({
        member: m,
        attack: attacks[i] || {},
        attackIndex: i + 1,
      });
    }
  }
  return found;
}

/** Look up defender (enemy) town hall level from war.opponent.members */
function findDefenderTh(war, defenderTag) {
  if (!defenderTag || !war?.opponent?.members) return null;
  const clean = normalizeTag(defenderTag);
  if (!clean) return null;
  const member = war.opponent.members.find(
    (m) => normalizeTag(m.tag) === clean
  );
  if (!member) return null;
  return member.townhallLevel ?? member.townHallLevel ?? null;
}

async function notifyNewAttacks(bot, war, prevMembers, isCwl = false) {
  const scope = isCwl ? 'cwl' : 'war';
  if (!(await groupNotifyEnabled(scope, 'attack'))) return;
  if (!war || war.state !== 'inWar') return;

  const nextMembers = extractMembers(war);
  const news = findNewAttacks(prevMembers, nextMembers);
  if (news.length === 0) return;

  const warKey = buildWarKey(war);
  const lang = await groupLang();
  const tags = news.map((n) => n.member.tag).filter(Boolean);
  let linksMap = new Map();
  try {
    linksMap = await getLinksForTags(tags);
  } catch (_) {}

  for (const item of news) {
    const tag = item.member.tag;
    const event = `attack:${tag}:${item.attackIndex}`;

    const sent = await claimBuildSend(bot, warKey, event, async () => {
      const stars = item.attack.stars ?? 0;
      const dest =
        item.attack.destructionPercentage != null
          ? Number(item.attack.destructionPercentage).toFixed(1)
          : '—';

      const defenderTh = findDefenderTh(war, item.attack.defenderTag);
      const thDisplay = defenderTh != null ? String(defenderTh) : '—';

      let who = escapeHtml(item.member.name || formatTag(tag));
      const links = linksMap.get(tag) || [];
      if (links.length > 0) {
        who = links
          .map((u) =>
            tgUserLink(
              u.telegram_id,
              item.member.name || formatTag(tag)
            )
          )
          .join(' / ');
      }

      const title = isCwl
        ? t('notify.attack_title_cwl', { lng: lang })
        : t('notify.attack_title', { lng: lang });

      return `<h2>${title}</h2>
<p>${t('notify.attack_player', { lng: lang, name: who })}</p>
<p>${t('notify.attack_stars', { lng: lang, stars })}</p>
<p>${t('notify.attack_dest', { lng: lang, dest })}</p>
<p>${t('notify.attack_enemy_th', { lng: lang, th: thDisplay })}</p>`.trim();
    });

    if (sent) {
      await tgLog.info(
        `Notification sent: attack by ${tag}` + (isCwl ? ' (CWL)' : ''),
        null,
        { module: 'WarMonitor' }
      );
    }
  }
}

module.exports = {
  sendToGroup,
  notifyPreparation,
  notifyCwlLeagueStart,
  notifyBattleStart,
  notifyOneHourLeft,
  notifyWarEndedFromSaved,
  notifyWarEnded,
  notifyNewAttacks,
  findNewAttacks,
  groupLang,
  htmlToPlain,
};
