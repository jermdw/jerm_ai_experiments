// Lets each screen choose its sections ("views", "start", "idle", "title" in config.json) and add
// its own from web/screens/<id>.js. Imported after the upstream views, before the screen files.
(function () {
  'use strict';
  var D = window.DATA, LIVE = window.LIVE;
  var all = App.views; // everything registered; App.views is narrowed to what this screen uses
  App.$('#stage').dataset.screen = LIVE.screen; // CSS hook: .stage[data-screen="salon"]

  // App.addView('salon', { label: 'Today', icon: 'sun', bleed: false, view: { show(el, opts), hide, resume, minutely } })
  App.addView = function (name, o) {
    all[name] = o.view;
    var section = document.createElement('section');
    section.className = 'view' + (o.bleed ? ' view--bleed' : '');
    section.id = 'view-' + name;
    section.dataset.view = name;
    App.$('.views').insertBefore(section, App.$('#banners'));
    var b = document.createElement('button');
    b.className = 'rail-item';
    b.dataset.go = name;
    b.innerHTML = App.icon(o.icon || 'star', 26) + '<span>' + App.esc(o.label || name) + '</span>';
    App.$('#rail').insertBefore(b, App.$('#railClock'));
  };

  // Safe to call again after every refresh.
  App.applyScreen = function () {
    var S = D.live;
    if (!S || !S.views) return;
    var use = S.views.filter(function (v) {
      if (!all[v]) console.warn('[screen] no view called', v);
      return all[v];
    });
    if (!use.length) return;
    App.views = {};
    use.forEach(function (v) { App.views[v] = all[v]; });
    App.startView = App.views[S.start] ? S.start : use[0];
    App.$$('.rail-item').forEach(function (b) { b.style.display = App.views[b.dataset.go] ? '' : 'none'; });
    use.forEach(function (v) { App.$('#rail').insertBefore(App.$('.rail-item[data-go="' + v + '"]'), App.$('#railClock')); });
    App.idle.home = S.idle.home || Infinity; // 0 = never
    App.idle.ambient = S.idle.ambient || Infinity;
    if (document.title !== S.title) document.title = S.title;
    if (App.current && !App.views[App.current]) App.go(App.startView);
  };
})();
