// Home office screens: Desk (timer, scores, agenda, homelab at a glance), Scores and Homelab.
// They use upstream's shell and type. Their data comes from server/screens/office.js, read every 5 s so a
// press on the clock or the Mac shows here quickly; the server caches the slower sources.
(function () {
  'use strict';
  if (LIVE.screen !== 'office') return;
  var D = window.DATA;
  var POLL_MS = 5000;
  var data = null;      // last answer from api/screen/office
  var gotAt = 0;        // Date.now() when it arrived
  var failing = false;
  var els = {};         // view name -> its section, once shown

  window.ICONS.trophy = '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 5H4.5v1.5A3.5 3.5 0 0 0 8 10M16 5h3.5v1.5A3.5 3.5 0 0 1 16 10M12 13v4M8.5 20h7M10 17h4"/>';
  window.ICONS.server = '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>';

  function esc(s) { return App.esc(s == null ? '' : s); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }

  // "4 min", "3 hr", "2 days"
  function span(ms) {
    var m = Math.max(0, Math.round(ms / 60000));
    if (m < 60) return m + ' min';
    if (m < 48 * 60) return Math.round(m / 60) + ' hr';
    return Math.round(m / 1440) + ' days';
  }

  // ------------------------------------------------------------ timer
  function remainingNow() {
    var p = data.pomodoro;
    var ticking = p.state !== 'idle' && p.state !== 'paused' && !p.stale;
    return ticking ? p.remaining - Math.round((Date.now() - gotAt) / 1000) : p.remaining;
  }
  function mmss(sec) {
    var a = Math.abs(sec), s = a % 60;
    return (sec < 0 ? '+' : '') + Math.floor(a / 60) + ':' + (s < 10 ? '0' : '') + s;
  }

  function timerWords(p, left) {
    if (!p.connected) return { mode: 'off', title: 'Timer not connected', sub: 'Home Assistant has no reading from the clock. Check that the TC002 is on and MQTT is running.' };
    if (p.state === 'idle') return { mode: 'idle', title: 'Ready when you are', sub: p.completed ? plural(p.completed, 'session') + ' finished' : 'No sessions finished yet' };
    if (p.stale) return { mode: 'paused', title: 'Waiting for the timer', sub: 'No update for over a minute. The Mac may be asleep.' };
    if (p.state === 'paused') return { mode: 'paused', title: 'Paused', sub: 'Pick up where you left off' };
    var onBreak = p.state !== 'work';
    if (left < 0) return { mode: 'over', title: onBreak ? 'Break is over' : 'Time for a break', sub: onBreak ? 'Start the next session' : 'Finish to start your break' };
    var ends = 'Ends at ' + App.fmt.time(new Date(App.now().getTime() + left * 1000));
    if (!onBreak) return { mode: 'work', title: 'Working', sub: ends };
    return { mode: 'break', title: p.state === 'long_break' ? 'Long break' : 'Short break', sub: ends };
  }

  function timer() {
    var p = data.pomodoro, left = remainingNow(), w = timerWords(p, left);
    var done = p.completed % p.cycles;
    if (p.completed && !done && p.state === 'long_break') done = p.cycles;
    var dots = '';
    for (var i = 0; i < p.cycles; i++) dots += '<i class="' + (i < done ? 'is-done' : '') + '"></i>';
    var buttons = '';
    if (w.mode === 'idle') buttons = act('toggle', 'play', 'Start');
    else if (w.mode !== 'off') {
      buttons = act('toggle', p.state === 'paused' ? 'play' : 'pause', p.state === 'paused' ? 'Resume' : 'Pause') +
        (p.state === 'paused' ? '' : act('skip', 'check', p.state === 'work' ? 'Finish' : 'End break')) +
        act('reset', 'x', 'Hold to stop');
    }
    return '<div class="of-timer is-' + w.mode + '"><div class="of-fill" style="' + fill(p, left) + '"></div>' +
      (w.mode === 'off' ? '' : '<div class="of-time num" data-left>' + mmss(left) + '</div>') +
      '<div class="of-timer-side"><div class="of-timer-title serif">' + w.title + '</div>' +
      '<div class="of-timer-sub">' + w.sub + '</div>' +
      (w.mode === 'off' ? '' : '<div class="of-dots" role="img" aria-label="' + done + ' of ' + p.cycles + ' sessions before a long break">' + dots + '</div>') +
      '<div class="of-acts">' + buttons + '</div></div></div>';
  }
  function act(action, icon, label) {
    return '<button class="of-act" data-timer="' + action + '">' + App.icon(icon, 24) + label + '</button>';
  }
  function fill(p, left) {
    var f = p.state === 'idle' || !p.connected ? 0 : Math.max(0, Math.min(1, 1 - left / p.total));
    return 'transform:scaleX(' + f.toFixed(4) + ')';
  }

  // Once a second: move the digits and the fill without rebuilding the buttons under a finger.
  var lastMode = '';
  function tickTimer() {
    var root = els.desk && els.desk.querySelector('.of-timer');
    if (!data || !root) return;
    var p = data.pomodoro, left = remainingNow();
    var key = [timerWords(p, left).mode, p.state, p.completed, p.connected, p.stale].join();
    if (key !== lastMode) { paintTimer(); return; }
    var t = root.querySelector('[data-left]');
    if (t) t.textContent = mmss(left);
    root.querySelector('.of-fill').style.cssText = fill(p, left);
  }
  function paintTimer() {
    var p = data.pomodoro;
    lastMode = [timerWords(p, remainingNow()).mode, p.state, p.completed, p.connected, p.stale].join();
    els.desk.querySelector('.of-focus').innerHTML = timer();
    var stop = els.desk.querySelector('[data-timer="reset"]');
    if (stop) App.hold(stop, 700, {
      done: function () { send('reset'); },
      cancel: function () { App.toast('Keep holding to stop the timer', { ms: 2000, icon: 'clock' }); }
    });
  }

  function send(action) {
    LIVE.post('screen/timer', { action: action })
      .then(function () { setTimeout(poll, 700); setTimeout(poll, 2000); })
      .catch(function (e) {
        console.warn('[office] timer', e);
        App.toast('The timer didn’t respond. Check Home Assistant.', { tone: 'error', icon: 'bolt' });
      });
  }

  // ------------------------------------------------------------ scores
  var ORDER = { in: 0, pre: 1, post: 2 };
  function byInterest(a, b) {
    return b.fav - a.fav || ORDER[a.state] - ORDER[b.state] ||
      (a.state === 'post' ? new Date(b.start) - new Date(a.start) : new Date(a.start) - new Date(b.start));
  }

  function when(g) {
    var d = new Date(g.start), rel = App.fmt.rel(d);
    var far = (App.dayStart(d) - App.dayStart(App.now())) / 864e5 > 6;
    var day = rel === 'Today' ? '' : far ? App.fmt.monthShort(d) + ' ' + d.getDate() : rel === 'Tomorrow' ? rel : App.fmt.dayShort(d);
    return { day: day, time: g.timeTbd ? 'Time TBD' : App.fmt.time(d) };
  }

  function game(g, showLeague) {
    var w = when(g), status;
    if (g.off) status = '<b>' + esc(g.detail) + '</b>';
    else if (g.state === 'in') status = '<b class="of-live">' + esc(g.detail) + '</b>';
    else if (g.state === 'post') status = '<b>' + esc(g.detail) + '</b><span>' + (w.day || 'Today') + '</span>';
    else status = '<b>' + w.time + '</b><span>' + (w.day || 'Today') + '</span>';
    var foot = g.state === 'post' ? '' : g.tv;
    if (showLeague) foot = leagueName(g.league);
    return '<div class="of-game is-' + g.state + (g.fav ? ' is-fav' : '') + '"><div class="of-teams">' + g.teams.map(function (t) {
      var lost = g.state === 'post' && !t.winner && g.teams.some(function (x) { return x.winner; });
      return '<div class="of-team' + (lost ? ' is-lost' : '') + '">' +
        (t.logo ? '<img src="https://a.espncdn.com/combiner/i?img=' + encodeURIComponent(t.logo) + '&w=90&h=90" alt="" width="30" height="30">' : '<span class="of-nologo"></span>') +
        '<span class="of-name">' + (t.rank ? '<small>' + t.rank + '</small>' : '') + esc(t.name) + '</span>' +
        (t.score == null ? '<span class="of-rec">' + esc(t.record) + '</span>' : '<span class="of-score num">' + t.score + '</span>') + '</div>';
    }).join('') + '</div><div class="of-status">' + status + (foot ? '<em>' + esc(foot) + '</em>' : '') + '</div></div>';
  }
  function leagueName(path) {
    var l = data.sports.leagues.filter(function (x) { return x.path === path; })[0];
    return l ? l.name : '';
  }

  // What matters now: favorites, then live, still to come today, just finished, later this week.
  function deskRank(g) {
    if (g.state === 'in') return 0;
    if (g.state === 'post' || g.off) return 2;
    return App.sameDay(new Date(g.start), App.now()) ? 1 : 3;
  }
  function byDesk(a, b) { return b.fav - a.fav || deskRank(a) - deskRank(b) || byInterest(a, b); }
  // The desk has room for six.
  function deskScores() {
    var s = data.sports;
    if (!s.configured) return '<div class="of-empty">No leagues chosen yet. Add them under options.sports for this screen in config.json.</div>';
    var all = [].concat.apply([], s.leagues.map(function (l) { return l.games; })).sort(byDesk);
    var favs = all.filter(function (g) { return g.fav; }).slice(0, 4);
    var list = favs.concat(all.filter(function (g) { return !g.fav; }).slice(0, 6 - favs.length));
    if (!list.length) return '<div class="of-empty">' + (s.leagues.some(function (l) { return l.at; }) ? 'No games this week.' : 'Scores aren’t loading right now. Trying again.') + '</div>';
    return '<div class="of-games">' + list.map(function (g) { return game(g, true); }).join('') + '</div>';
  }

  function scoresView() {
    var s = data.sports;
    if (!s.configured) return '<div class="of-empty">No leagues chosen yet. Add them under options.sports for this screen in config.json.</div>';
    var withGames = s.leagues.filter(function (l) { return l.games.length; });
    var quiet = s.leagues.filter(function (l) { return !l.games.length && l.at; }).map(function (l) { return l.name; });
    var down = s.leagues.filter(function (l) { return !l.at; }).map(function (l) { return l.name; });
    return '<div class="of-leagues">' + withGames.map(function (l) {
      return '<section class="of-league"><h2>' + esc(l.name) + '</h2><div class="of-scroll">' + l.games.slice().sort(byDesk).map(function (g) { return game(g, false); }).join('') + '</div></section>';
    }).join('') + '</div>' +
      (quiet.length || down.length ? '<div class="of-foot">' +
        (quiet.length ? 'No games this week: ' + esc(quiet.join(', ')) + '. ' : '') +
        (down.length ? 'Not loading: ' + esc(down.join(', ')) + '.' : '') + '</div>' : '');
  }

  // ------------------------------------------------------------ agenda
  function agenda() {
    var now = App.now(), out = '', rows = 0;
    [0, 1, 2, 3].forEach(function (n) {
      var day = App.addDays(now, n);
      var allDay = App.allDayOn(day);
      var timed = App.timedOn(day).filter(function (e) { return e.end > now; });
      if (n > 0 && (rows >= 6 || !(timed.length + allDay.length))) return;
      out += '<h2>' + (n < 2 ? App.fmt.rel(day) : App.fmt.day(day)) + '</h2>';
      if (allDay.length) { out += '<div class="of-allday">' + allDay.map(function (e) { return esc(e.title); }).join(', ') + '</div>'; rows++; }
      if (!timed.length && n === 0) out += '<div class="of-free serif">Nothing else today</div>';
      timed.slice(0, Math.max(1, 7 - rows)).forEach(function (e) {
        var on = e.start <= now, mins = (e.start - now) / 60000;
        rows++;
        out += '<button class="of-ev' + (on ? ' is-now' : '') + '" data-ev="' + e.id + '"><span class="of-ev-t">' + App.fmt.time(e.start) + '</span>' +
          '<span class="of-ev-n">' + esc(e.title) + (on ? '<small>Until ' + App.fmt.time(e.end) + '</small>' : mins < 90 ? '<small>In ' + App.fmt.mins(mins) + '</small>' : e.loc ? '<small>' + esc(e.loc) + '</small>' : '') + '</span></button>';
      });
    });
    return out;
  }

  // ------------------------------------------------------------ homelab
  var STALE = 5 * 60000;
  function labSummary() {
    var s = data.homelab.services, dr = data.homelab.drives;
    var down = s.list.filter(function (x) { return x.up === false; });
    var bad = dr.list.filter(function (x) { return !x.ok; });
    if (!s.configured && !dr.configured) return { tone: 'none', text: 'Homelab not set up', sub: 'Add options.homelab in config.json' };
    if (s.configured && (!s.at || Date.now() - s.at > STALE)) return { tone: 'warn', text: 'Can’t reach Gatus', sub: s.at ? 'Last read ' + span(Date.now() - s.at) + ' ago' : 'Service health is unknown' };
    if (down.length) {
      var one = down.length === 1;
      var notes = one ? (down[0].since ? ['For ' + span(Date.now() - new Date(down[0].since)) + ' or more'] : []) : [down.map(function (x) { return x.name; }).join(', ')];
      if (bad.length) notes.push(plural(bad.length, 'drive') + ' failing too');
      return { tone: 'bad', text: one ? down[0].name + ' is down' : plural(down.length, 'service') + ' down', sub: notes.join('. ') };
    }
    if (bad.length) return { tone: 'warn', text: plural(bad.length, 'drive') + ' failing', sub: bad.map(function (x) { return x.name + ': ' + x.problem; }).join(', ') };
    var temps = dr.list.map(function (x) { return x.temp || 0; });
    return { tone: 'ok', text: s.configured ? 'All ' + s.list.length + ' services up' : plural(dr.list.length, 'drive') + ' healthy',
      sub: s.configured && dr.list.length ? plural(dr.list.length, 'drive') + ' healthy, warmest ' + Math.max.apply(null, temps) + '°C' : '' };
  }
  function labStrip() {
    var x = labSummary();
    return '<button class="of-lab is-' + x.tone + '" data-go="lab">' + App.icon(x.tone === 'ok' ? 'check' : x.tone === 'none' ? 'server' : 'bolt', 34) +
      '<span><b>' + esc(x.text) + '</b><small>' + esc(x.sub) + '</small></span></button>';
  }

  function pct(u) { return u == null ? '' : (u >= 0.99995 ? '100' : (Math.floor(u * 1000) / 10).toFixed(1)) + '%'; }
  function service(s) {
    return '<div class="of-svc' + (s.up === false ? ' is-down' : '') + '"><span class="of-svc-n">' + esc(s.name) +
      (s.up === false ? '<small>' + esc(s.reason) + '</small>' : '') + '</span>' +
      '<span class="of-ticks" role="img" aria-label="' + s.history.filter(function (v) { return !v; }).length + ' failures in the last ' + s.history.length + ' checks">' +
      s.history.map(function (v) { return '<i class="' + (v ? '' : 'is-bad') + '"></i>'; }).join('') + '</span>' +
      '<span class="of-svc-v">' + (s.up === false ? 'Down' : s.up === null ? 'No data' : s.ms != null ? s.ms + ' ms' : 'Up') + '</span>' +
      '<span class="of-svc-u">' + pct(s.uptime) + '</span></div>';
  }
  function size(b) { return b >= 1e12 ? (b / 1e12).toFixed(b % 1e12 < 5e10 ? 0 : 1) + ' TB' : Math.round(b / 1e9) + ' GB'; }
  function labView() {
    var h = data.homelab, x = labSummary(), groups = {};
    h.services.list.forEach(function (s) { (groups[s.group] = groups[s.group] || []).push(s); });
    var drives = h.drives.list;
    return '<header class="of-lab-head is-' + x.tone + '"><h1 class="serif">' + esc(x.text) + '</h1><p>' + esc(x.sub) + '</p></header>' +
      '<div class="of-lab-body"><div class="of-groups">' + (h.services.list.length
        ? '<div class="of-svc of-svc--head"><span>Service</span><span>Last ' + Math.max.apply(null, h.services.list.map(function (s) { return s.history.length; })) + ' checks</span><span class="of-svc-v">Response</span><span class="of-svc-u">7 days</span></div>' +
          Object.keys(groups).map(function (g) {
            return '<section><h2>' + esc(g.charAt(0).toUpperCase() + g.slice(1)) + '</h2>' + groups[g].map(service).join('') + '</section>';
          }).join('')
        : '<div class="of-empty">No service checks to show. Set options.homelab.gatus in config.json.</div>') + '</div>' +
      '<aside class="of-drives"><h2>Drives</h2>' + (drives.length ? drives.map(function (d) {
        return '<div class="of-drive' + (d.ok ? '' : ' is-bad') + '"><span><b>' + esc(d.host ? d.host + ' ' + d.name : d.name) + '</b><small>' + esc([size(d.bytes), d.hours ? Math.round(d.hours / 8766 * 10) / 10 + ' years on' : ''].filter(Boolean).join(', ')) + '</small></span>' +
          '<span class="of-drive-v">' + (d.temp ? '<b class="num">' + d.temp + '°C</b>' : '') + '<small>' + (d.ok ? 'Healthy' : esc(d.problem)) + '</small></span></div>';
      }).join('') : '<div class="of-empty">No drives to show. Set options.homelab.scrutiny in config.json.</div>') + '</aside></div>';
  }

  // ------------------------------------------------------------ painting
  function head() {
    var n = App.now(), w = D.weather ? App.weatherNow() : null;
    return '<div class="of-clock num">' + App.fmt.time(n, false) + '<small>' + App.fmt.ampm(n) + '</small></div>' +
      '<div class="of-date serif">' + App.fmt.day(n) + ', ' + App.fmt.month(n) + ' ' + n.getDate() + '</div>' +
      (w ? '<div class="of-wx">' + App.icon(w.cond, 46) + '<b class="num">' + w.temp + '°</b><span>' + esc(w.summary) + '<small>High ' + w.hi + '°, low ' + w.lo + '°</small></span></div>' : '');
  }
  var LOADING = '<div class="of-empty">Loading…</div>';

  // Only touch the DOM when the markup changed, so logos don't reload and scroll stays put.
  function put(el, html) { if (el && el._html !== html) { el._html = html; el.innerHTML = html; } }

  var paint = {
    desk: function (el) {
      put(el.querySelector('.of-head'), head());
      put(el.querySelector('.of-agenda'), agenda());
      if (!data) return;
      put(el.querySelector('.of-scores'), deskScores());
      put(el.querySelector('.of-lab-slot'), labStrip());
      if (!el.querySelector('.of-timer')) paintTimer(); else tickTimer();
    },
    scores: function (el) { put(el.firstChild, data ? scoresView() : LOADING); },
    lab: function (el) { put(el.firstChild, data ? labView() : LOADING); }
  };

  var RAIL = { desk: ['Desk', 'clock'], scores: ['Scores', 'trophy'], lab: ['Homelab', 'server'] };
  var SHELL = {
    desk: '<div class="of-desk"><div class="of-head"></div><div class="of-focus">' + LOADING + '</div><div class="of-agenda"></div><div class="of-scores" data-go="scores"></div><div class="of-lab-slot"></div></div>',
    scores: '<div class="of-page"></div>',
    lab: '<div class="of-page"></div>'
  };

  Object.keys(SHELL).forEach(function (name) {
    App.addView(name, { label: RAIL[name][0], icon: RAIL[name][1], view: {
      minutely: true,
      show: function (el) {
        if (!els[name]) {
          els[name] = el;
          el.innerHTML = SHELL[name];
          el.addEventListener('click', function (e) {
            var t = e.target.closest('[data-timer]');
            if (t) { if (t.dataset.timer !== 'reset') send(t.dataset.timer); return; }
            var ev = e.target.closest('[data-ev]');
            if (ev) { App.eventSheet(App.findEvent(ev.dataset.ev)); return; }
            var g = e.target.closest('[data-go]');
            if (g) App.go(g.dataset.go);
          });
        }
        paint[name](el);
      }
    } });
  });

  function repaint() { if (els[App.current] && paint[App.current]) paint[App.current](els[App.current]); }

  // ------------------------------------------------------------ polling
  var asking = false;
  function poll() {
    if (asking) return;
    asking = true;
    LIVE.get('screen/office')
      .then(function (d) {
        data = d; gotAt = Date.now();
        if (failing) { failing = false; App.toast('Connected to the home server', { icon: 'check', ms: 2500 }); }
        repaint();
      })
      .catch(function (e) {
        console.warn('[office]', e);
        if (!failing && data) App.toast('Can’t reach the home server. Showing the last update.', { tone: 'error', icon: 'bolt', ms: 8000 });
        failing = true;
      })
      .then(function () { asking = false; });
  }

  App.on('ready', function () { poll(); setInterval(poll, POLL_MS); });
  App.on('minute', repaint);
  App.on('data', repaint);
  App.on('second', function () {
    if (App.current === 'desk') tickTimer();
    // This screen is glanced at all day, so it stays on the desk instead of drifting to photos.
    // At night it still dims, unless a session is running.
    var running = data && data.pomodoro.connected && data.pomodoro.state !== 'idle';
    App.idle.ambient = App.isNight() && !running ? (D.live && D.live.idle && D.live.idle.ambient) || Infinity : Infinity;
  });
})();
