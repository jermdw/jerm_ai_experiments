// Runs after the upstream views are registered. It sends what people change on the frame to the
// server, and refreshes the data every minute.
//
// The upstream views change window.DATA in place (d.on = true, D.groceries.push(...), ...), so
// instead of editing every view this compares a snapshot of the editable fields every 700 ms and
// sends whatever changed. Scenes are the one exception: they are caught by their tap.
(function () {
  'use strict';
  var D = window.DATA, LIVE = window.LIVE;
  var REFRESH_MS = 60 * 1000;
  var QUIET_MS = 8000; // don't overwrite the screen while someone is using it
  var BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  var lastTouch = 0, lastLocal = 0, base = null, sentEvents = {};

  // ------------------------------------------------------------ images from this server
  var upstreamImg = App.img;
  App.img = function (seed, w, h) {
    if (!seed) return BLANK;
    if (seed.charAt(0) === '/') return LIVE.prefix + seed + (seed.indexOf('?') > -1 ? '&' : '?') + 'w=' + w + '&h=' + h;
    return upstreamImg(seed, w, h);
  };
  // Camera snapshots: reload every 20 s (upstream's label already says so).
  setInterval(function () {
    App.$$('img[src*="/api/camera/"]').forEach(function (img) {
      img.src = img.src.replace(/([?&])t=\d+/, '$1').replace(/[?&]$/, '') + (img.src.indexOf('?') > -1 ? '&' : '?') + 't=' + Date.now();
    });
  }, 20000);

  // ------------------------------------------------------------ talking to the server
  function post(path, body) {
    return fetch(LIVE.url(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
          return j;
        });
      });
  }
  // For screen modules: LIVE.post('screen/<action>', body), LIVE.get('screen/<read>').
  LIVE.post = post;
  LIVE.get = function (path) {
    return fetch(LIVE.url(path), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  };
  LIVE.refreshSoon = function (ms) { later(ms || 1500); };
  LIVE.failed = failed;
  function failed(what) {
    return function (e) {
      console.warn('[live]', what, e);
      App.toast('Couldn’t reach the home server · <b>' + App.esc(what) + '</b> may not have changed', { tone: 'error', icon: 'bolt' });
      later(3000); // pull the real state back
    };
  }

  // ------------------------------------------------------------ snapshot + diff
  function devKey(d) {
    if (d.type === 'light') return d.on ? 'on:' + d.level : 'off';
    if (d.type === 'lock') return d.locked ? 'locked' : 'unlocked';
    if (d.type === 'garage') return /^open/.test(d.state) ? 'open' : 'closed';
    return 'pos:' + d.pos;
  }
  function gKey(g) { return [g.name, g.qty, g.done ? 1 : 0, g.store, g.note].join('\u0001'); }
  function snapshot() {
    var s = { dev: {}, chores: {}, groceries: {}, climate: null, media: null, stars: JSON.stringify(D.stars) };
    D.devices.forEach(function (d) { s.dev[d.id] = devKey(d); });
    D.chores.forEach(function (c) { s.chores[c.id] = !!c.done; });
    D.groceries.forEach(function (g) { s.groceries[g.id] = gKey(g); });
    s.climate = D.climate.mode + '|' + D.climate.set;
    s.media = !!D.media.playing;
    return s;
  }

  function isServerId(id, prefix) { return String(id).indexOf(prefix + '|') === 0; }

  function sync() {
    if (!LIVE.ok || !base) return;
    var cur = snapshot(), changed = false;

    D.devices.forEach(function (d) {
      if (base.dev[d.id] === undefined || base.dev[d.id] === cur.dev[d.id]) return;
      changed = true;
      post('device', { id: d.id, on: d.on, level: d.level, locked: d.locked, state: d.state, pos: d.pos }).catch(failed(d.name));
    });

    if (cur.climate !== base.climate) {
      changed = true;
      post('climate', { mode: D.climate.mode, set: D.climate.set }).catch(failed('the thermostat'));
    }
    if (cur.media !== base.media) {
      changed = true;
      post('media', { playing: D.media.playing }).catch(failed('the speaker'));
    }
    D.chores.forEach(function (c) {
      if (base.chores[c.id] === undefined || base.chores[c.id] === cur.chores[c.id]) return;
      changed = true;
      post('chore', { id: c.id, done: !!c.done }).catch(failed(c.title));
    });
    if (cur.stars !== base.stars) {
      changed = true;
      post('stars', { stars: D.stars }).catch(function (e) { console.warn('[live] stars', e); });
    }

    // Shopping: new rows, edited rows, and rows that "Clear checked" removed.
    if (D.live && D.live.shopping) {
      D.groceries.forEach(function (g) {
        if (g._adding) return;
        if (!isServerId(g.id, 'g')) {
          changed = true;
          g._adding = true;
          post('grocery', { action: 'add', name: g.name, qty: g.qty, store: g.store, note: g.note })
            .then(function (r) {
              var old = g.id;
              if (r.id) {
                g.id = r.id;
                App.$$('[data-id="' + old + '"]').forEach(function (el) { el.setAttribute('data-id', r.id); });
                App.$$('[data-check="' + old + '"]').forEach(function (el) { el.setAttribute('data-check', r.id); });
                base.groceries[r.id] = gKey(Object.assign({}, g, { done: false }));
              }
              delete g._adding;
            })
            .catch(function (e) { delete g._adding; failed(g.name)(e); });
          return;
        }
        var was = base.groceries[g.id];
        if (was === undefined || was === cur.groceries[g.id]) return;
        changed = true;
        var parts = was.split('\u0001');
        var body = { action: 'update', id: g.id };
        if (parts[0] !== g.name || +parts[1] !== g.qty) { body.name = g.name; body.qty = g.qty; }
        if ((parts[2] === '1') !== !!g.done) body.done = !!g.done;
        post('grocery', body).catch(failed(g.name));
      });
      var gone = Object.keys(base.groceries).filter(function (id) { return isServerId(id, 'g') && cur.groceries[id] === undefined; });
      if (gone.length) {
        changed = true;
        post('grocery', { action: 'remove', ids: gone }).catch(failed('the shopping list'));
      }
    }

    // Events added on the calendar screen.
    D.events.forEach(function (e) {
      if (/^ev\d+$/.test(e.id) || sentEvents[e.id]) return;
      sentEvents[e.id] = true;
      changed = true;
      if (!D.live.canAddEvents) {
        App.toast('<b>' + App.esc(e.title) + '</b> is on this screen only · add it in Google Calendar to keep it', { icon: 'calendar', ms: 6000 });
        return;
      }
      post('event', { title: e.title, people: e.people, start: e.start.toISOString(), end: e.end.toISOString() })
        .then(function () { later(4000); })
        .catch(failed(e.title));
    });

    if (changed) lastLocal = Date.now();
    base = cur;
  }

  // Scenes: upstream's tiles only change local devices, so call the real scene on the tap.
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-scene]');
    if (!t || !LIVE.ok) return;
    lastLocal = Date.now();
    post('scene', { id: t.dataset.scene }).then(function () { later(2500); }).catch(failed('the scene'));
  }, true);

  // ------------------------------------------------------------ refresh
  var timer = null;
  function later(ms) { clearTimeout(timer); timer = setTimeout(refresh, ms); }

  function sheetOpen() {
    var layer = App.$('#sheetLayer');
    return layer && layer.children.length > 0;
  }

  function refresh() {
    later(REFRESH_MS);
    var busy = Date.now() - lastLocal < QUIET_MS || Date.now() - lastTouch < QUIET_MS || sheetOpen();
    if (busy) { later(QUIET_MS); return; }
    fetch(LIVE.url('data'), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        // Someone touched the screen while the request was out: try again shortly.
        if (Date.now() - lastLocal < QUIET_MS || sheetOpen()) { later(QUIET_MS); return; }
        var wasOk = LIVE.ok;
        LIVE.apply(d);
        LIVE.ok = true;
        base = snapshot();
        sentEvents = {};
        App.applyScreen();
        App.emit('data');
        if (App.current && App.current !== 'photos') App.rerender();
        if (!wasOk) App.toast('Connected to the home server', { icon: 'check', ms: 2500 });
      })
      .catch(function (e) { console.warn('[live] refresh failed', e); });
  }

  ['pointerdown', 'keydown'].forEach(function (ev) {
    document.addEventListener(ev, function () { lastTouch = Date.now(); }, true);
  });

  // ------------------------------------------------------------ start
  if (LIVE.ok) {
    base = snapshot();
    App.applyScreen();
  } else {
    App.toast('Can’t reach the home server · showing demo data', { tone: 'error', icon: 'bolt', ms: 8000 });
  }
  setInterval(sync, 700);
  later(LIVE.ok ? REFRESH_MS : 15000);

  // live.js awaits the data at the top level, so the page can finish loading before the views
  // exist and upstream's DOMContentLoaded listener (which calls App.start) would never fire.
  if (document.readyState !== 'loading' && !App.current) App.start();
})();
