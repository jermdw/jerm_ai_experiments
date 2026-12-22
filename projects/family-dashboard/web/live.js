// Loads live data from this server into window.DATA before any view is built.
// Imported right after upstream's data.js (mock data), which stays as the fallback: if the server
// can't be reached the dashboard still starts, and live-hooks.js keeps retrying.
(function () {
  'use strict';
  var D = window.DATA;
  var MOCK_PHOTOS = D.photos;

  // Which screen this is comes from the address (/s/salon/ -> "salon", / -> "default"), so it is
  // known even when the server can't be reached.
  var m = location.pathname.match(/^\/s\/([a-z0-9-]+)(\/|$)/);
  var SCREEN = m ? m[1] : 'default';
  var PREFIX = m ? '/s/' + m[1] : '';
  function url(path) { return PREFIX + '/api/' + path; }

  function localDate(ymd) {
    var p = ymd.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }

  // Shopping categories come from upstream's catalog (same matching idea as its categorize()).
  function categorize(name) {
    var n = name.toLowerCase();
    var hit = D.catalog.filter(function (c) { return c[0].toLowerCase() === n; })[0] ||
      D.catalog.filter(function (c) { var a = c[0].toLowerCase(); return n.indexOf(a) > -1 || a.indexOf(n) > -1; })[0] ||
      D.catalog.filter(function (c) { return n.split(/\s+/).some(function (w) { return w.length > 3 && c[0].toLowerCase().indexOf(w) > -1; }); })[0];
    return hit ? hit[1] : 'Other';
  }

  function apply(d) {
    D.live = d.live;
    D.extra = d.extra || {}; // whatever this screen's server module added
    D.people = d.people;
    D.ALL = d.ALL;
    D.events = d.events.map(function (e) {
      var x = Object.assign({}, e);
      if (e.allDay) { x.start = localDate(e.startDate); x.end = localDate(e.endDate); }
      else { x.start = new Date(e.start); x.end = new Date(e.end); }
      return x;
    });
    D.busyExtras = [];
    D.routines = d.routines;
    D.chores = d.chores;
    D.stars = d.stars;
    D.week = d.week;
    if (d.stores.length) {
      D.stores = d.stores;
      D.catOrder = d.catOrder;
      D.groceries = d.groceries.map(function (g) { g.cat = categorize(g.name); return g; });
    } else {
      D.groceries = [];
    }
    D.rooms = d.rooms;
    D.devices = d.devices;
    D.climate = d.climate;
    D.media = d.media;
    D.cameras = d.cameras;
    D.scenes = d.scenes;
    if (d.weather) D.weather = d.weather;
    D.photos = d.photos && d.photos.length ? d.photos : MOCK_PHOTOS;
  }

  window.LIVE = { apply: apply, ok: false, categorize: categorize, screen: SCREEN, prefix: PREFIX, url: url };

  // Up to ~8 s at startup (Wi-Fi often comes up after the kiosk on these frames). It has to stay
  // under 10 s: index.html reloads the page if the app hasn't started by then, over and over.
  async function first() {
    for (var i = 0; i < 4; i++) {
      try {
        var r = await fetch(url('data'), { cache: 'no-store' });
        if (r.ok) { apply(await r.json()); window.LIVE.ok = true; return; }
      } catch (e) { /* retry */ }
      await new Promise(function (res) { setTimeout(res, 2000); });
    }
  }
  window.LIVE.ready = first();
})();

// Top-level await: main.js imports the views after this module, so they wait for the data.
await window.LIVE.ready;
