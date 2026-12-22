// Example browser module for a screen called "demo" (used by the tests).
(function () {
  'use strict';
  if (LIVE.screen !== 'demo') return;
  App.addView('demo', {
    label: 'Demo', icon: 'star',
    view: {
      minutely: true,
      show: function (el) {
        el.innerHTML = '<h1 class="serif demo-hello">' + App.esc(DATA.extra.greeting || '') + '</h1><button class="btn" data-stop>Stop music</button>';
        el.querySelector('[data-stop]').onclick = function () { LIVE.post('screen/stop').catch(LIVE.failed('the music')); };
      }
    }
  });
})();
