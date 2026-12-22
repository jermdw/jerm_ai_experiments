#!/bin/sh
# Adds the live-data layer to a checkout of wesbos/photo-frame-dashboard's dashboard/ folder.
# Usage: prepare-upstream.sh <path-to-upstream>/dashboard [folder with more screen files]
# Every web/screens/<id>.js and <id>.css is included (the second folder is for tests).
# Every edit is checked: if upstream changed the line we expect, the build stops instead of
# silently shipping a half-patched dashboard. Bump UPSTREAM_REF in the Dockerfile with care.
set -eu
DASH="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"

cp "$HERE/live.js" "$HERE/live-hooks.js" "$HERE/screen-shell.js" "$DASH/js/"

# Screen files: js/screens/index.js imports each one that exists.
mkdir -p "$DASH/js/screens"
: > "$DASH/js/screens/index.js"
for dir in "$HERE/screens" ${2:+"$2"}; do
  for f in "$dir"/*.js "$dir"/*.css; do
    [ -e "$f" ] || continue
    cp "$f" "$DASH/js/screens/"
    echo "import './$(basename "$f")';" >> "$DASH/js/screens/index.js"
  done
done

# replace <file> <exact old text> <new text>
replace() {
  node -e '
    const fs = require("fs");
    const [file, from, to] = process.argv.slice(1);
    const s = fs.readFileSync(file, "utf8");
    const n = s.split(from).length - 1;
    if (n < 1) { console.error("prepare-upstream: not found in " + file + ":\n  " + from); process.exit(1); }
    fs.writeFileSync(file, s.split(from).join(to));
    console.log("patched " + file.replace(/.*dashboard\//, "") + " (" + n + "x)");
  ' "$DASH/$1" "$2" "$3"
}

# 1. Load live data before the views, and start syncing after them.
replace js/main.js "import './data.js';" "import './data.js';
import './live.js';"
replace js/main.js "import './diag.js';" "import './diag.js';
import './screen-shell.js';
import './screens/index.js';
import './live-hooks.js';"

# 2. A house with no garage door: upstream looks one up by id and reads .state from it.
replace js/views/control.js "var garage = dev('g-door');" "var garage = dev('g-door') || { state: 'closed' };"
replace js/views/home.js "var garage = D.devices.filter(function (d) { return d.type === 'garage'; })[0];" "var garage = D.devices.filter(function (d) { return d.type === 'garage'; })[0] || { state: 'closed' };"

# 3. Fahrenheit: thermostat range and step, and the weather advice thresholds (upstream is Celsius).
replace js/views/control.js "Math.max(15, Math.min(28, D.climate.set + +t.dataset.temp))" "Math.max(50, Math.min(90, D.climate.set + +t.dataset.temp))"
replace js/views/control.js 'data-temp="-0.5"' 'data-temp="-1"'
replace js/views/control.js 'data-temp="0.5"' 'data-temp="1"'
replace js/app.js "W.t[h] < 12" "W.t[h] < 54"

# 4. New shopping items go to the first configured store, not upstream's hard-coded "grocer".
replace js/views/shopping.js "store: V.store === 'all' ? 'grocer' : V.store" "store: V.store === 'all' ? D.stores[0].id : V.store"

# 5. Upstream hard-codes its four demo people in two places; use the configured people instead.
replace js/views/tasks.js "'<div class=\"ch-lanes\">' + LANES.map(" "'<div class=\"ch-lanes\" style=\"grid-template-columns:repeat(' + (D.people.length + 1) + ',1fr)\">' + D.people.map(function (p) { return p.id; }).concat(['any']).map("
replace js/views/calendar.js "st.who.length === 4" "st.who.length === D.ALL.length"
replace js/views/calendar.js "var who = st.who.length ? st.who.slice() : ['jordan'];" "var who = st.who.length ? st.who.slice() : D.ALL.slice();"

# 6. Real time instead of upstream's fixed 3:18 PM demo clock, and no "demo controls" tip.
replace js/app.js "App.setTime(15, 18); // demo default: a busy weekday afternoon" "// Live data: run on the real clock (upstream starts its demo at 3:18 PM)."
replace js/app.js "    setTimeout(function () { App.toast('Tip: press and hold the <b>clock</b> in the sidebar for demo controls', { ms: 6000, icon: 'bolt' }); }, 1200);
" ""

# 7. Each screen picks its start view (App.startView, set by screen-shell.js) instead of always "home".
replace js/app.js "App = { state: D, views: {}, current: null," "App = { state: D, views: {}, startView: 'home', current: null,"
replace js/app.js "if (!App.views[name]) name = 'home';" "if (!App.views[name]) name = App.startView;"
replace js/app.js "App.current !== 'home') { App.closeSheet(); App.go('home'); }" "App.current !== App.startView) { App.closeSheet(); App.go(App.startView); }"
replace js/app.js "      App.go('home');
      App.setMode(" "      App.go(App.startView);
      App.setMode("
replace js/app.js "location.hash.slice(1) || 'home'" "location.hash.slice(1) || App.startView"
replace js/views/ambient.js "App.setMode('day'); App.go('home');" "App.setMode('day'); App.go(App.startView);"

# 8. On a screen with one person, their events are theirs, not "family" events.
replace js/app.js "return e.people.length >= D.people.length;" "return D.people.length > 1 && e.people.length >= D.people.length;"

# 9. The night screen printed a fixed "House locked · alarm armed". Show the real lock states
#    instead, and nothing at all on a screen with no locks. There is no alarm integration.
replace js/views/ambient.js "'<div class=\"nt-lock\">' + App.icon('lock', 20) + ' House locked · alarm armed</div>';" "(function () {
        var locks = D.devices.filter(function (d) { return d.type === 'lock'; });
        if (!locks.length) return '';
        var open = locks.filter(function (d) { return !d.locked; });
        return '<div class=\"nt-lock\"' + (open.length ? ' style=\"color:#D9482B\"' : '') + '>' + App.icon('lock', 20) + ' ' +
          (open.length ? App.esc(open.map(function (d) { return d.name; }).join(', ')) + (open.length > 1 ? ' are' : ' is') + ' unlocked'
            : (locks.length > 1 ? 'All doors locked' : App.esc(locks[0].name) + ' locked')) + '</div>';
      })();"

# 10. Older WebViews. The Skylight Calendar (kitchen) can ship WebView 95, so build the JS for
#     Chrome 95; the newer frames run it unchanged. The polaroid photo used the CSS `translate`
#     property (Chrome 104), so it sat off-centre there: move the offset into its inline transform.
replace vite.config.js "target: 'chrome106'," "target: 'chrome95',"
replace css/views/photos.css "  translate: -50% -52%;
" ""
replace js/slideshow.js "style=\"transform:rotate(' + rot + 'deg)\"" "style=\"transform:translate(-50%,-52%) rotate(' + rot + 'deg)\""

# 11. Today page "Home" card: with no lock or garage door in the config it said "All locked".
#     Leave that row out when there is nothing to lock (edit 2 fills in a closed garage).
replace js/views/home.js "      '<div class=\"h-st-row' + (secure ? '' : ' is-warn') + '\">'" "      (!D.devices.some(function (d) { return d.type === 'lock' || d.type === 'garage'; }) ? '' :
      '<div class=\"h-st-row' + (secure ? '' : ' is-warn') + '\">'"
replace js/views/home.js "'<span>' + secText + '</span></div>' +" "'<span>' + secText + '</span></div>') +"

# 12. "Enjoy the quiet." lost the bottoms of its letters: the title clips overflow and its line
#     height (.95) is shorter than the italic serif's descenders, and with the "Tomorrow starts"
#     line under it the card squeezed it further. Slightly smaller, taller lines, and no shrinking.
replace css/views/home.css ".h-hero--empty .h-hero-title { white-space: normal; font-size: 56px; }" ".h-hero--empty .h-hero-title { white-space: normal; font-size: 52px; line-height: 1.08; padding-bottom: .1em; margin: 6px 0; flex-shrink: 0; }"

# 13. A person whose Home Assistant person entity doesn't exist comes with unknown: true from the
#     server. Show no status for them instead of "Home".
replace js/views/home.js "var sub = p.home ? 'Home' :" "var sub = p.unknown ? '' : p.home ? 'Home' :"
