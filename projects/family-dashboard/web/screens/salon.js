// Salon screen: today's appointments at their true length, time left with this client, and the
// room's air, lights and music, all on one page so nothing needs a tab.
//
// Loaded after the upstream views. It replaces "home" only when the server says this is the
// salon screen, so other screens are unaffected.
(function () {
  'use strict';
  var D = window.DATA;
  if (!D.live || D.live.screen !== 'salon') return;
  var esc = App.esc, icon = App.icon;
  var cfg = D.live.salon || {};
  var OPEN = cfg.open || 9, CLOSE = cfg.close || 18; // hours shown even on an empty day
  var NO_CALENDAR = cfg.calendar === false; // an empty day and a missing calendar must not look alike
  var REVEAL_MS = 20000, BACK_TO_TODAY_MS = 60000;
  var el = null, dayOffset = 0, backTimer = null;
  var shown = null, hideTimer = null; // the one appointment whose details are showing

  App.$('#stage').dataset.screen = 'salon';
  window.ICONS.next = '<path d="M5 5v14l10-7z" fill="currentColor"/><path d="M19 5v14"/>';
  window.ICONS.prev = '<path d="M19 5v14L9 12z" fill="currentColor"/><path d="M5 5v14"/>';

  function title(e) { return shown && shown.id === e.id ? shown.title : e.title; }
  function q(sel) { return el.querySelector(sel); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  // ------------------------------------------------------------ the day
  // Overlapping appointments (one client's color processing during another's cut) sit side by side.
  function columns(list) {
    var out = [], group = [], groupEnd = 0;
    function flush() {
      var cols = [];
      group.forEach(function (e) {
        var c = 0;
        while (cols[c] && cols[c] > +e.start) c++;
        cols[c] = +e.end;
        out.push({ e: e, col: c });
      });
      out.slice(-group.length).forEach(function (x) { x.of = cols.length; });
      group = [];
    }
    list.forEach(function (e) {
      if (group.length && +e.start >= groupEnd) flush();
      groupEnd = group.length ? Math.max(groupEnd, +e.end) : +e.end;
      group.push(e);
    });
    if (group.length) flush();
    return out;
  }

  function day() {
    var now = App.now(), d = App.addDays(App.dayStart(now), dayOffset), next = App.addDays(d, 1);
    var list = App.timedOn(d);
    // Hours on the clock, not hours since midnight, so the day the clocks change still lines up.
    function hourOf(t) { return t <= d ? 0 : t >= next ? 24 : t.getHours() + t.getMinutes() / 60; }
    var from = OPEN, to = CLOSE;
    list.forEach(function (e) { from = Math.min(from, Math.floor(hourOf(e.start))); to = Math.max(to, Math.ceil(hourOf(e.end))); });
    if (!dayOffset) { from = Math.min(from, Math.max(6, now.getHours())); to = Math.max(to, Math.min(22, now.getHours() + 1)); }
    function pct(h) { return (h - from) / (to - from) * 100; }

    var h = '<div class="sl-dayhead"><button data-day="-1" aria-label="Previous day">' + icon('left', 30) + '</button>' +
      '<b>' + (Math.abs(dayOffset) <= 1 ? App.fmt.rel(d) : App.fmt.dayShort(d) + ', ' + App.fmt.monthShort(d) + ' ' + d.getDate()) + '</b>' +
      '<button data-day="1" aria-label="Next day">' + icon('right', 30) + '</button></div>';
    App.allDayOn(d).slice(0, 2).forEach(function (e) { h += '<div class="sl-allday">' + esc(title(e)) + ', all day</div>'; });
    h += '<div class="sl-track">';
    for (var x = from; x <= to; x++) h += '<div class="sl-hour" style="top:' + pct(x) + '%"><span>' + (x % 12 || 12) + (x % 24 >= 12 ? ' PM' : ' AM') + '</span></div>';
    h += '<div class="sl-appts">' + columns(list).map(function (c) {
      var e = c.e, a = hourOf(e.start), b = hourOf(e.end);
      var state = shown && shown.id === e.id ? ' is-shown' : e.end <= now ? ' is-past' : e.start <= now ? ' is-now' : '';
      return '<button class="sl-ap' + state + ((b - a) / (to - from) * 650 < 52 ? ' is-short' : '') + '" data-ap="' + e.id + '" style="top:' + pct(a) + '%;height:' + (pct(b) - pct(a)) + '%;min-height:28px;left:' + (c.col / c.of * 100) + '%;width:' + (100 / c.of) + '%">' +
        '<b>' + esc(title(e)) + '</b><span>' + (c.of > 1 ? App.fmt.time(e.start, false) : App.fmt.range(e.start, e.end)) + '</span></button>';
    }).join('') + '</div>';
    if (!list.length) h += '<div class="sl-none">' + (NO_CALENDAR ? 'No calendar connected' : 'No appointments') + '</div>';
    var nowH = now.getHours() + now.getMinutes() / 60;
    if (!dayOffset && nowH >= from && nowH <= to) h += '<div class="sl-now" style="top:' + pct(nowH) + '%"></div>';
    return h + '</div>';
  }

  // ------------------------------------------------------------ the middle
  function top() {
    var n = App.now(), w = App.weatherNow();
    return '<div class="sl-clock">' + App.fmt.time(n, false) + '<small>' + App.fmt.ampm(n) + '</small></div>' +
      '<div>' + App.fmt.dayShort(n) + ', ' + App.fmt.monthShort(n) + ' ' + n.getDate() + '</div>' +
      '<div class="sl-wx">' + icon(w.cond, 30) + w.temp + '° outside</div>';
  }
  function bigTime(mins, cls) {
    mins = Math.max(0, Math.ceil(mins));
    var h = Math.floor(mins / 60), m = mins % 60;
    return '<div class="sl-left ' + (cls || '') + '">' + (h ? h + '<small>hr</small>' : '') + (m || !h ? m + '<small>min</small>' : '') + '</div>';
  }
  function hero() {
    if (NO_CALENDAR) return '<div class="sl-left is-words">No calendar connected</div><div class="sl-then">Add hers under "people" in the salon settings.</div>';
    var now = App.now(), list = App.timedOn(now);
    var current = list.filter(function (e) { return e.start <= now && e.end > now; }).sort(function (a, b) { return a.end - b.end; });
    var next = list.filter(function (e) { return e.start > now; })[0];
    if (current.length) {
      var e = current[0], then;
      if (current.length > 1) then = plural(current.length - 1, 'other appointment') + ' also under way.';
      else if (!next) then = 'Last one today.';
      else {
        var gap = Math.round((next.start - e.end) / 60000);
        then = gap < 0 ? 'The next one starts before this ends, at ' + App.fmt.time(next.start) + '.'
          : 'Next at ' + App.fmt.time(next.start) + (gap ? ', after ' + App.fmt.mins(gap) + ' free.' : ', straight after.');
      }
      return '<div class="sl-lead">Finishes at ' + App.fmt.time(e.end) + '</div>' + bigTime((e.end - now) / 60000, 'is-running') + '<div class="sl-then">' + then + '</div>';
    }
    if (next) {
      return '<div class="sl-lead">Free until ' + App.fmt.time(next.start) + '</div>' + bigTime((next.start - now) / 60000) +
        '<div class="sl-then">Then ' + esc(title(next)) + ' for ' + App.fmt.mins((next.end - next.start) / 60000) + '.</div>';
    }
    var t = App.timedOn(App.addDays(now, 1));
    return '<div class="sl-left is-words">' + (list.length ? 'Done for today' : 'Nothing booked today') + '</div><div class="sl-then">' +
      (t.length ? 'Tomorrow starts at ' + App.fmt.time(t[0].start) + ', with ' + plural(t.length, 'appointment') + '.' : 'Nothing booked tomorrow.') + '</div>';
  }
  function music() {
    var m = D.media;
    if (m.missing) return '<div class="sl-song"><div><b>No speaker connected</b><span>Add one under "media" in the salon settings.</span></div></div>';
    return '<div class="sl-song">' + (m.seed ? '<img src="' + esc(App.img(m.seed, 168, 168)) + '" alt="">' : '') +
      '<div><b>' + esc(m.title) + '</b><span>' + esc(m.artist || m.room) + '</span></div>' +
      '<button data-media="previous" aria-label="Previous song">' + icon('prev', 32) + '</button>' +
      '<button class="sl-play" data-media="toggle" aria-label="' + (m.playing ? 'Pause' : 'Play') + '">' + icon(m.playing ? 'pause' : 'play', 38) + '</button>' +
      '<button data-media="next" aria-label="Next song">' + icon('next', 32) + '</button></div>' +
      (m.volume == null ? '' : '<label class="sl-vol">Volume<input type="range" min="0" max="100" value="' + m.volume + '" data-volume></label>') +
      (m.picks && m.picks.length ? '<div class="sl-picks">' + m.picks.map(function (p, i) { return '<button data-pick="' + i + '">' + esc(p) + '</button>'; }).join('') + '</div>' : '');
  }

  // ------------------------------------------------------------ the room
  var MODES = [['heat', 'Heat'], ['cool', 'Cool'], ['auto', 'Auto'], ['off', 'Off']];
  function room() {
    var c = D.climate, off = c.mode === 'off';
    var lights = D.devices.filter(function (d) { return d.type === 'light'; });
    var h = '<div class="sl-h">Air</div>';
    if (c.missing) h += '<div class="sl-empty">No A/C connected. Add it under "climate" in the salon settings.</div>';
    else {
      h += '<div class="sl-air' + (off ? ' is-off' : '') + '">' +
        (off ? '<span></span><strong>Off</strong><span></span>'
          : '<button data-temp="-1" aria-label="Cooler">' + icon('minus', 40) + '</button><strong>' + Math.round(c.set) + '°</strong><button data-temp="1" aria-label="Warmer">' + icon('plus', 40) + '</button>') +
        '</div><div class="sl-modes">' + MODES.map(function (m) {
          return '<button data-mode-set="' + m[0] + '" aria-pressed="' + (c.mode === m[0]) + '" class="' + (c.mode === m[0] ? 'is-on' : '') + '">' + m[1] + '</button>';
        }).join('') + '</div><div class="sl-empty">It’s ' + c.current + '° in here' + (typeof c.humidity === 'number' ? ' with ' + c.humidity + '% humidity' : '') + '.</div>';
    }
    h += '<div class="sl-lighthead"><span class="sl-h">Lights</span>' + (lights.length ? '<button data-all>' + (lights.some(function (d) { return d.on; }) ? 'Turn all off' : 'Turn all on') + '</button>' : '') + '</div>';
    h += lights.length ? '<div class="sl-lights">' + lights.map(function (d) {
      return '<div class="sl-light' + (d.on ? ' is-on' : '') + (d.flaky ? ' is-flaky' : '') + (d.dims && !d.flaky ? '' : ' is-plain') + '"><button data-light="' + d.id + '" aria-pressed="' + d.on + '">' + icon('bulb', 30) + '<span>' + esc(d.name) + '</span></button>' +
        (d.flaky ? '<span>Not responding</span>' : d.dims ? '<input type="range" min="1" max="100" value="' + (d.on ? d.level : 1) + '" data-level="' + d.id + '" aria-label="' + esc(d.name) + ' brightness">' : '<span>' + (d.on ? 'On' : 'Off') + '</span>') + '</div>';
    }).join('') + '</div>' : '<div class="sl-empty" style="flex:1">No lights connected. Add them under "rooms" in the salon settings.</div>';
    if (D.scenes.length) h += '<div class="sl-scenes">' + D.scenes.slice(0, 3).map(function (s) { return '<button data-scene="' + esc(s.id) + '">' + esc(s.name) + '</button>'; }).join('') + '</div>';
    return h;
  }

  function paintDay() { q('.sl-day').innerHTML = day(); }
  function paintMid() { q('.sl-top').innerHTML = top(); q('.sl-hero').innerHTML = hero(); }
  function paintRoom() { q('.sl-room').innerHTML = room(); }
  function paintMusic() { q('.sl-music').innerHTML = music(); }
  function paint() { paintDay(); paintMid(); paintMusic(); paintRoom(); }

  // ------------------------------------------------------------ taps
  function hide() {
    clearTimeout(hideTimer);
    if (!shown) return;
    shown = null;
    paintDay(); paintMid();
  }
  function reveal(id) {
    var e = App.findEvent(id);
    if (!e || !e.canReveal) return;
    if (shown && shown.id === id) { hide(); return; }
    LIVE.post('reveal', { id: id }).then(function (r) {
      if (App.mode !== 'day') return;
      if (r.title === e.title) { App.toast('No name or service could be read from this one. Check her calendar.', { ms: 5000 }); return; }
      clearTimeout(hideTimer);
      shown = { id: id, title: r.title };
      hideTimer = setTimeout(hide, REVEAL_MS);
      paintDay(); paintMid();
    }).catch(function () { App.toast('Couldn’t load the details. Try again in a moment.', { tone: 'error' }); });
  }
  function media(body, what) {
    LIVE.post('media', body).then(function () { LIVE.later(2500); })
      .catch(function () { App.toast('Couldn’t reach the speaker, so ' + what + '.', { tone: 'error' }); });
  }

  // Devices, climate and play/pause are changed in D; live-hooks.js notices and sends them.
  function onClick(ev) {
    var b = ev.target.closest('button');
    if (!b) return;
    var s = b.dataset, d;
    if (s.day) {
      hide();
      dayOffset = Math.max(-7, Math.min(45, dayOffset + +s.day));
      clearTimeout(backTimer);
      if (dayOffset) backTimer = setTimeout(function () { dayOffset = 0; paintDay(); }, BACK_TO_TODAY_MS);
      paintDay();
    } else if (s.ap) reveal(s.ap);
    else if (s.temp) { D.climate.set = Math.max(60, Math.min(86, Math.round(D.climate.set) + +s.temp)); paintRoom(); }
    else if (s.modeSet) { D.climate.mode = s.modeSet; paintRoom(); }
    else if (s.light) {
      d = D.devices.filter(function (x) { return x.id === s.light; })[0];
      d.on = !d.on; paintRoom();
    } else if ('all' in s) {
      var lights = D.devices.filter(function (x) { return x.type === 'light' && !x.flaky; });
      var on = !lights.some(function (x) { return x.on; });
      lights.forEach(function (x) { x.on = on; });
      paintRoom();
    } else if (s.media === 'toggle') { D.media.playing = !D.media.playing; paintMusic(); }
    else if (s.media) media({ action: s.media }, 'the song didn’t change');
    else if (s.pick) media({ action: 'pick', pick: +s.pick }, 'the music didn’t change');
  }
  function onSlide(ev) { // on release, so a drag sends one change
    var s = ev.target.dataset;
    if (s.level) {
      var d = D.devices.filter(function (x) { return x.id === s.level; })[0];
      d.on = true; d.level = +ev.target.value; paintRoom();
    } else if ('volume' in s) { D.media.volume = +ev.target.value; media({ action: 'volume', volume: +ev.target.value }, 'the volume didn’t change'); }
  }

  App.register('home', {
    show: function (node) {
      el = node;
      if (!el.querySelector('.sl')) {
        el.innerHTML = '<div class="sl"><section class="sl-day" aria-label="Appointments"></section>' +
          '<section class="sl-mid"><div class="sl-top"></div><div class="sl-hero"></div><div class="sl-music"></div></section>' +
          '<section class="sl-room" aria-label="Air and lights"></section></div>';
        el.addEventListener('click', onClick);
        el.addEventListener('change', onSlide);
      }
      paint();
    }
  });
  // This screen has one page; the others would show other screens' layouts on a stray #hash.
  Object.keys(App.views).forEach(function (k) { if (k !== 'home') delete App.views[k]; });

  App.on('minute', function () { if (el) { paintDay(); paintMid(); } });
  App.on('mode', function (m) { if (m !== 'day' && el) hide(); });

  // Stay on the schedule while she works. The idle picture waits until the day is over.
  App.on('second', function () {
    var now = App.now(), h = now.getHours();
    var working = h >= OPEN && h < CLOSE || App.timedOn(now).some(function (e) { return e.start - now < 36e5 && e.end > now; });
    if (working && App.mode === 'day') App.resetIdle();
    if (working && App.mode === 'ambient') App.setMode('day');
  });
})();
