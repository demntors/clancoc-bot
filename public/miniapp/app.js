(function () {
  var tg = window.Telegram && window.Telegram.WebApp;
  var state = {
    data: null,
    scope: 'war',
    isOwner: false,
    lang: 'fa',
    timerId: null,
  };

  var LABELS = {
    fa: {
      preparation: 'آماده‌سازی / پیدا شدن حریف',
      battle_start: 'شروع جنگ',
      one_hour_left: '۱ ساعت باقی‌مانده',
      war_ended: 'پایان جنگ',
      attack: 'حمله جدید',
      league_end: 'پایان لیگ (جدول نهایی)',
      raid_start: 'شروع Raid Weekend',
      raid_ended: 'پایان Raid Weekend',
      reminder: 'یادآوری حمله نزدن‌ها',
      scope_war: 'وار',
      scope_cwl: 'لیگ',
      scope_capital: 'کپیتال',
      notify_title: '🔔 اعلان‌های گروه',
      notify_missing: 'تنظیمات گروه پیکربندی نشده.',
      noWar: 'الان وار فعالی نیست.',
      noRaid: 'اطلاعات رید در دسترس نیست.',
      ownerOnly: 'تغییر سوییچ فقط برای اونر ربات فعال است.',
      loading: 'در حال بارگذاری…',
      outside: 'این صفحه را از منوی ربات داخل تلگرام باز کنید.',
      ended: 'تمام',
      refresh: 'بروزرسانی',
      ourStars: '⭐ ما',
      theirStars: '⭐ حریف',
      ourDest: '💥 ما',
      theirDest: '💥 حریف',
      attacks: '⚔️ حمله‌ها',
      ends: '🏁 پایان',
      loot: '💰 لوت',
      raidsDone: '🏕 رید کامل',
      pending: '⏳ نزده‌ها',
      startEnd: 'شروع',
      endWord: 'پایان',
    },
    en: {
      preparation: 'Preparation / opponent found',
      battle_start: 'Battle start',
      one_hour_left: '1 hour left',
      war_ended: 'War ended',
      attack: 'New attack',
      league_end: 'League ended (final standings)',
      raid_start: 'Raid Weekend start',
      raid_ended: 'Raid Weekend end',
      reminder: 'Missing attacks reminder',
      scope_war: 'War',
      scope_cwl: 'CWL',
      scope_capital: 'Capital',
      notify_title: '🔔 Group notifications',
      notify_missing: 'Group settings are not configured.',
      noWar: 'No active war.',
      noRaid: 'No raid data.',
      ownerOnly: 'Only the bot owner can toggle these.',
      loading: 'Loading…',
      outside: 'Open this page from the bot menu inside Telegram.',
      ended: 'Done',
      refresh: 'Refresh',
      ourStars: '⭐ Us',
      theirStars: '⭐ Enemy',
      ourDest: '💥 Us',
      theirDest: '💥 Enemy',
      attacks: '⚔️ Attacks',
      ends: '🏁 Ends',
      loot: '💰 Loot',
      raidsDone: '🏕 Raids',
      pending: '⏳ Pending',
      startEnd: 'Start',
      endWord: 'End',
    },
  };

  function t(key) {
    var pack = LABELS[state.lang] || LABELS.fa;
    return pack[key] || LABELS.fa[key] || key;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function setErr(msg) {
    var el = $('err');
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.classList.remove('hidden');
    el.textContent = msg;
  }

  function pct(n) {
    var x = Number(n);
    if (!Number.isFinite(x)) return '—';
    return x.toFixed(1) + '%';
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatCountdown(ms) {
    if (ms <= 0) return t('ended');
    var total = Math.floor(ms / 1000);
    var d = Math.floor(total / 86400);
    var h = Math.floor((total % 86400) / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (d > 0) {
      return (
        d +
        (state.lang === 'en' ? 'd ' : 'د ') +
        pad2(h) +
        ':' +
        pad2(m) +
        ':' +
        pad2(s)
      );
    }
    return pad2(h) + ':' + pad2(m) + ':' + pad2(s);
  }

  function tickTimer(el, targetIso, mode) {
    if (!el) return;
    if (!targetIso) {
      el.textContent = '—';
      el.className = 'timer';
      return;
    }
    var target = new Date(targetIso).getTime();
    if (!Number.isFinite(target)) {
      el.textContent = '—';
      el.className = 'timer';
      return;
    }
    var ms = target - Date.now();
    if (mode === 'ended' || ms <= 0) {
      el.textContent = t('ended');
      el.className = 'timer done';
      return;
    }
    el.textContent = formatCountdown(ms);
    el.className = ms <= 60 * 60 * 1000 ? 'timer urgent' : 'timer';
  }

  function refreshTimers() {
    var w = state.data && state.data.war;
    var r = state.data && state.data.raid;
    if (w) tickTimer($('warTimer'), w.timerTarget, w.timerMode);
    else tickTimer($('warTimer'), null, null);
    if (r) tickTimer($('raidTimer'), r.timerTarget, r.timerMode);
    else tickTimer($('raidTimer'), null, null);
  }

  function startTimerLoop() {
    if (state.timerId) clearInterval(state.timerId);
    refreshTimers();
    state.timerId = setInterval(refreshTimers, 1000);
  }

  function applyChromeLang() {
    $('btnRefresh').textContent = t('refresh');
    $('notifyTitle').textContent = t('notify_title');
    $('tabWar').textContent = t('scope_war');
    $('tabCwl').textContent = t('scope_cwl');
    $('tabCapital').textContent = t('scope_capital');
  }

  function renderWar(w) {
    var badge = $('warBadge');
    var body = $('warBody');
    var title = $('warTitle');
    title.textContent =
      (w && w.title) || (state.lang === 'en' ? '⚔️ War' : '⚔️ وار');
    if (!w || !w.active) {
      badge.textContent = w && w.stateLabel ? w.stateLabel : '—';
      badge.className = 'badge';
      body.innerHTML = '<p>' + t('noWar') + '</p>';
      return;
    }
    badge.textContent = w.stateLabel || w.state;
    badge.className = 'badge on';
    body.innerHTML =
      '<p><b>' +
      (w.opponent || '—') +
      '</b> ' +
      (w.opponentTag || '') +
      '</p>' +
      "<div class='grid'>" +
      "<div class='stat'>" +
      t('ourStars') +
      '<b>' +
      w.ourStars +
      '</b></div>' +
      "<div class='stat'>" +
      t('theirStars') +
      '<b>' +
      w.theirStars +
      '</b></div>' +
      "<div class='stat'>" +
      t('ourDest') +
      '<b>' +
      pct(w.ourDestruction) +
      '</b></div>' +
      "<div class='stat'>" +
      t('theirDest') +
      '<b>' +
      pct(w.theirDestruction) +
      '</b></div>' +
      "<div class='stat'>" +
      t('attacks') +
      '<b>' +
      (w.attacksUsed != null ? w.attacksUsed + ' / ' + w.attacksMax : '—') +
      '</b></div>' +
      "<div class='stat'>" +
      t('ends') +
      '<b>' +
      (w.endLabel || '—') +
      '</b></div>' +
      '</div>';
  }

  function renderRaid(r) {
    var badge = $('raidBadge');
    var body = $('raidBody');
    var title = $('raidTitle');
    title.textContent =
      (r && r.title) ||
      (state.lang === 'en' ? '🏛 Capital Raid' : '🏛 رید کپیتال');
    if (!r || r.state == null) {
      badge.textContent = '—';
      badge.className = 'badge';
      body.innerHTML = '<p>' + t('noRaid') + '</p>';
      return;
    }
    badge.textContent = r.stateLabel || r.state;
    badge.className = r.active ? 'badge on' : 'badge';
    var pending = r.pendingAttacks == null ? '—' : String(r.pendingAttacks);
    body.innerHTML =
      "<div class='grid'>" +
      "<div class='stat'>" +
      t('loot') +
      '<b>' +
      (r.loot ?? 0) +
      '</b></div>' +
      "<div class='stat'>" +
      t('raidsDone') +
      '<b>' +
      (r.raidsCompleted ?? 0) +
      '</b></div>' +
      "<div class='stat'>" +
      t('attacks') +
      '<b>' +
      (r.totalAttacks ?? 0) +
      '</b></div>' +
      "<div class='stat'>" +
      t('pending') +
      '<b>' +
      pending +
      '</b></div>' +
      '</div>' +
      "<p class='muted' style='margin-top:10px'>" +
      t('startEnd') +
      ': ' +
      (r.startLabel || '—') +
      ' · ' +
      t('endWord') +
      ': ' +
      (r.endLabel || '—') +
      '</p>';
  }

  function renderNotify() {
    var data = state.data;
    var box = $('notifyBody');
    var badge = $('notifyBadge');
    var hint = $('notifyHint');
    if (!data || !data.notify) {
      badge.textContent = '—';
      box.innerHTML = "<p class='muted'>" + t('notify_missing') + '</p>';
      hint.textContent = '';
      return;
    }
    badge.textContent = t('scope_' + state.scope) || state.scope;
    badge.className = 'badge on';
    var keys = (data.notifyKeys && data.notifyKeys[state.scope]) || [];
    var block = data.notify[state.scope] || {};
    var html = '';
    keys.forEach(function (key) {
      var on = !!block[key];
      html +=
        '<div class="row">' +
        '<span>' +
        t(key) +
        '</span>' +
        '<label class="switch">' +
        '<input type="checkbox" data-key="' +
        key +
        '" ' +
        (on ? 'checked ' : '') +
        (state.isOwner ? '' : 'disabled ') +
        '/>' +
        '<span class="slider"></span>' +
        '</label></div>';
    });
    box.innerHTML = html;
    hint.textContent = state.isOwner ? '' : t('ownerOnly');
    box.querySelectorAll('input[type=checkbox]').forEach(function (el) {
      el.addEventListener('change', function () {
        toggleNotify(state.scope, el.getAttribute('data-key'));
      });
    });
  }

  async function api(path, options) {
    options = options || {};
    var headers = options.headers || {};
    headers['X-Telegram-Init-Data'] = tg.initData || '';
    if (options.body) headers['Content-Type'] = 'application/json';
    var res = await fetch(path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    var json = await res.json().catch(function () {
      return {};
    });
    if (!res.ok || json.ok === false) {
      var err = new Error(json.error || 'request_failed');
      err.code = json.error;
      throw err;
    }
    return json;
  }

  async function load() {
    setErr('');
    $('sub').textContent = t('loading');
    try {
      var json = await api('/api/miniapp/dashboard');
      state.data = json.data;
      state.isOwner = !!json.isOwner;
      state.lang = json.lang || (json.data && json.data.lang) || 'fa';
      if (state.lang !== 'en') state.lang = 'fa';
      document.documentElement.lang = state.lang;
      document.documentElement.dir = state.lang === 'en' ? 'ltr' : 'rtl';
      applyChromeLang();
      $('sub').textContent =
        (json.user && json.user.first_name
          ? json.user.first_name + ' · '
          : '') + (state.data.clanTag || '');
      renderWar(state.data.war);
      renderRaid(state.data.raid);
      renderNotify();
      startTimerLoop();
    } catch (e) {
      $('sub').textContent = 'خطا';
      setErr(e.message || String(e));
    }
  }

  async function toggleNotify(scope, key) {
    try {
      var json = await api('/api/miniapp/notify/toggle', {
        method: 'POST',
        body: { scope: scope, key: key },
      });
      if (state.data) state.data.notify = json.notify;
      renderNotify();
      try {
        tg.HapticFeedback.selectionChanged();
      } catch (_) {}
    } catch (e) {
      setErr(e.message || String(e));
      load();
    }
  }

  if (!tg) {
    $('sub').textContent = t('outside');
    setErr(t('outside'));
    return;
  }

  tg.ready();
  tg.expand();

  document.querySelectorAll('.tabs button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.tabs button').forEach(function (b) {
        b.classList.remove('active');
      });
      btn.classList.add('active');
      state.scope = btn.getAttribute('data-scope');
      renderNotify();
    });
  });

  $('btnRefresh').addEventListener('click', load);
  load();
})();
