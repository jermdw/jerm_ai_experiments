// Salon screen: today's appointments at their true length, time left with this client, and the
// room's air, lights and music, all on one page so nothing needs a tab.
//
// Server side: server/screens/salon.js, which removes client details before they get here.
(function () {
  'use strict';
  var D = window.DATA;
  if (LIVE.screen !== 'salon') return;
  var esc = App.esc, icon = App.icon;
  var REVEAL_MS = 20000, BACK_TO_TODAY_MS = 60000;
  var el = null, dayOffset = 0, backTimer = null;
  var shown = null, hideTimer = null; // the one appointment whose details are showing

  window.ICONS.next = '<path d="M5 5v14l10-7z" fill="currentColor"/><path d="M19 5v14"/>';
  window.ICONS.prev = '<path d="M19 5v14L9 12z" fill="currentColor"/><path d="M5 5v14"/>';

  // Filled in by the server module. Until the server answers, upstream's demo family is still in
  // DATA, so nothing below may draw from it: LIVE.ok is checked before every paint.
  function extra() { return D.extra || {}; }
  // An empty day and a calendar that can't be read must not look alike.
  function calendarProblem() {
    return { none: ['No calendar connected', 'Add hers under "people" in the salon settings.'],
      error: ['Can’t read the calendar', 'The server couldn’t load it. It tries again every few minutes.'] }[extra().calendar];
  }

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
    var from = extra().open, to = extra().close;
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
    if (!list.length) h += '<div class="sl-none">' + (calendarProblem() || ['No appointments'])[0] + '</div>';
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
    var bad = calendarProblem();
    if (bad) return '<div class="sl-left is-words">' + bad[0] + '</div><div class="sl-then">' + bad[1] + '</div>';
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
    if (extra().media !== 'ok') return '<div class="sl-song"><div><b>' + (extra().media === 'none' ? 'No music connected' : 'Music isn’t responding') + '</b><span>' +
      (extra().media === 'none' ? 'Add a player under "media" in the salon settings.' : 'Check the player in Home Assistant.') + '</span></div></div>';
    return '<div class="sl-song">' + (m.seed ? '<img src="' + esc(App.img(m.seed, 168, 168)) + '" alt="">' : '') +
      '<div><b>' + esc(m.title) + '</b><span>' + esc(m.artist || m.room) + '</span></div>' +
      '<button data-media="previous" aria-label="Previous song">' + icon('prev', 32) + '</button>' +
      '<button class="sl-play" data-media="toggle" aria-label="' + (m.playing ? 'Pause' : 'Play') + '">' + icon(m.playing ? 'pause' : 'play', 38) + '</button>' +
      '<button data-media="next" aria-label="Next song">' + icon('next', 32) + '</button></div>' +
      (extra().volume == null ? '' : '<label class="sl-vol">Volume<input type="range" min="0" max="100" value="' + extra().volume + '" data-volume></label>') +
      (extra().picks.length ? '<div class="sl-picks">' + extra().picks.map(function (p, i) { return '<button data-pick="' + i + '">' + esc(p) + '</button>'; }).join('') + '</div>' : '');
  }

  // ------------------------------------------------------------ the room
  var MODES = { heat: 'Heat', cool: 'Cool', auto: 'Auto', dry: 'Dry', off: 'Off' };
  // In Auto the A/C may keep the room between two temperatures instead of aiming for one.
  function airRange() { var c = D.climate; return c.mode === 'auto' && c.low != null && c.high != null; }
  function changeAir(step) {
    var c = D.climate;
    if (!airRange()) c.set = Math.max(60, Math.min(86, Math.round(c.set) + step));
    else if (c.low + step >= 60 && c.high + step <= 86) { c.set += step; c.low += step; c.high += step; } // the server moves both
    paintRoom();
  }
  function room() {
    var c = D.climate, off = c.mode === 'off', range = airRange();
    var lights = D.devices.filter(function (d) { return d.type === 'light'; }), soon = extra().placeholders;
    var usable = lights.filter(function (d) { return !d.flaky; });
    var h = '<div class="sl-h">Air</div>';
    if (extra().climate !== 'ok') h += '<div class="sl-empty">' + (extra().climate === 'none' ? 'No A/C connected. Add it under "climate" in the salon settings.' : 'The A/C isn’t responding. Check it in Home Assistant.') + '</div>';
    else {
      h += '<div class="sl-air' + (off ? ' is-off' : range ? ' is-range' : '') + '">' +
        (off ? '<span></span><strong>Off</strong><span></span>'
          : '<button data-temp="-1" aria-label="Cooler">' + icon('minus', 40) + '</button><strong>' + (range ? Math.round(c.low) + '°<small>to</small>' + Math.round(c.high) + '°' : Math.round(c.set) + '°') + '</strong><button data-temp="1" aria-label="Warmer">' + icon('plus', 40) + '</button>') +
        '</div><div class="sl-modes">' + extra().modes.map(function (m) {
          return '<button data-mode-set="' + m + '" aria-pressed="' + (c.mode === m) + '" class="' + (c.mode === m ? 'is-on' : '') + '">' + MODES[m] + '</button>';
        }).join('') + '</div><div class="sl-empty">It’s ' + c.current + '° in here' + (typeof c.humidity === 'number' ? ' with ' + c.humidity + '% humidity' : '') + '.</div>';
    }
    h += '<div class="sl-lighthead"><span class="sl-h">Lights</span>' + (usable.length ? '<button data-all>' + (usable.some(function (d) { return d.on; }) ? 'Turn all off' : 'Turn all on') + '</button>' : '') + '</div>';
    h += lights.length || soon.length ? '<div class="sl-lights">' + lights.map(function (d) {
      return '<div class="sl-light' + (d.on && !d.flaky ? ' is-on' : '') + (d.flaky ? ' is-flaky' : '') + (extra().dims[d.id] && !d.flaky ? '' : ' is-plain') + '"><button data-light="' + d.id + '"' + (d.flaky ? ' disabled' : ' aria-pressed="' + d.on + '"') + '>' + icon('bulb', 30) + '<span>' + esc(d.name) + '</span></button>' +
        (d.flaky ? '<span>Not responding</span>' : extra().dims[d.id] ? '<input type="range" min="1" max="100" value="' + (d.on ? d.level : 1) + '" data-level="' + d.id + '" aria-label="' + esc(d.name) + ' brightness">' : '<span>' + (d.on ? 'On' : 'Off') + '</span>') + '</div>';
    }).join('') + soon.map(function (n) {
      return '<div class="sl-light is-flaky is-plain"><button disabled>' + icon('bulb', 30) + '<span>' + esc(n) + '</span></button><span>Not set up yet</span></div>';
    }).join('') + '</div>' : '<div class="sl-empty" style="flex:1">No lights connected. Add them under "rooms" in the salon settings.</div>';
    if (D.scenes.length) h += '<div class="sl-scenes">' + D.scenes.slice(0, 3).map(function (s) { return '<button data-scene="' + esc(s.id) + '">' + esc(s.name) + '</button>'; }).join('') + '</div>';
    return h;
  }

  function paintDay() { if (LIVE.ok) q('.sl-day').innerHTML = day(); }
  function paintMid() { if (LIVE.ok) { q('.sl-top').innerHTML = top(); q('.sl-hero').innerHTML = hero(); } }
  function paintRoom() { q('.sl-room').innerHTML = room(); }
  function paintMusic() { q('.sl-music').innerHTML = music(); }
  function paint() {
    App.$('#stage').classList.toggle('is-single', !D.live || D.live.views.length < 2);
    if (LIVE.ok) { paintDay(); paintMid(); paintMusic(); paintRoom(); }
    else q('.sl-hero').innerHTML = '<div class="sl-left is-words">Can’t reach the home server</div><div class="sl-then">The schedule and controls appear as soon as it answers.</div>';
  }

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
    LIVE.post('screen/reveal', { id: id }).then(function (r) {
      if (App.mode !== 'day') return;
      if (r.title === e.title) { App.toast('No name or service could be read from this one. Check her calendar.', { ms: 5000 }); return; }
      clearTimeout(hideTimer);
      shown = { id: id, title: r.title };
      hideTimer = setTimeout(hide, REVEAL_MS);
      paintDay(); paintMid();
    }).catch(function () { App.toast('Couldn’t load the details. Try again in a moment.', { tone: 'error' }); });
  }
  function media(body, what) {
    LIVE.post('screen/music', body).then(function () { LIVE.refreshSoon(2500); })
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
    else if (s.temp) changeAir(+s.temp);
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
    } else if ('volume' in s) { extra().volume = +ev.target.value; media({ action: 'volume', volume: +ev.target.value }, 'the volume didn’t change'); }
  }

  App.addView('salon', { label: 'Salon', icon: 'sun', bleed: true, view: {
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
  } });
  App.startView = 'salon'; // also when the server is out of reach and "views" is unknown

  App.on('minute', function () { if (el) { paintDay(); paintMid(); } });
  App.on('mode', function (m) { if (m !== 'day' && el) hide(); });

  // Stay on the schedule while she works. If "idle.ambient" is on, it waits until the day is over.
  App.on('second', function () {
    if (!LIVE.ok) return;
    var now = App.now(), h = now.getHours();
    var working = h >= extra().open && h < extra().close || App.timedOn(now).some(function (e) { return e.start - now < 36e5 && e.end > now; });
    if (working && App.mode === 'day') App.resetIdle();
    if (working && App.mode === 'ambient') App.setMode('day');
  });
})();
