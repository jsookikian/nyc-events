(function () {
  "use strict";
  // Event text comes from scraped pages and is untrusted: all DOM is built with createElement/textContent,
  // and href is only ever set for http(s) URLs.

  var API = "api/feed-data";
  var MAIN_BOROUGHS = ["Manhattan", "Brooklyn", "unknown"]; // unknown = borough not listed
  var ALL_BOROUGHS = ["Manhattan", "Brooklyn", "Queens", "Bronx", "Staten Island", "unknown"];
  var RANGES = [
    { id: "7", label: "7 days", days: 6 },
    { id: "30", label: "30 days", days: 29 },
    { id: "90", label: "3 months", days: 90 },
    { id: "custom", label: "Custom" }
  ];

  var $ = function (id) { return document.getElementById(id); };
  var state = { range: "7", from: "", to: "", free: false, more: false, cats: [], view: (location.hash === "#map" ? "map" : "list"), exclude: loadExclude(), today: nyToday() };
  var data = null;        // last successful response
  var seq = 0;            // guards against out-of-order responses
  var timer = null;
  var openSeries = {};    // series key -> expanded?

  // Sources the viewer switched off, remembered per browser (best effort: storage can be blocked).
  function loadExclude() {
    try {
      var v = JSON.parse(localStorage.getItem("nycev.exclude") || "[]");
      return Array.isArray(v) ? v.filter(function (x) { return typeof x === "string"; }) : [];
    } catch (_) { return []; }
  }
  function saveExclude() { try { localStorage.setItem("nycev.exclude", JSON.stringify(state.exclude)); } catch (_) {} }

  // ---------- helpers ----------
  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function nyToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function parseYmd(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(ymd, n) {
    var d = parseYmd(ymd); d.setDate(d.getDate() + n);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function pad(n) { return n < 10 ? "0" + n : String(n); }
  function fmtDay(ymd, opts) { return parseYmd(ymd).toLocaleDateString(undefined, opts); }
  function relDay(ymd) {
    if (ymd === state.today) return "Today";
    if (ymd === addDays(state.today, 1)) return "Tomorrow";
    return "";
  }
  function fmtTime(e) {
    if (e.all_day) return "All day";
    if (!e.local_time) return "Time TBA";
    var p = e.local_time.split(":"), h = +p[0], m = p[1] || "00";
    return (h % 12 || 12) + (m === "00" ? "" : ":" + m) + " " + (h < 12 ? "am" : "pm");
  }
  function safeHref(a, url) {
    if (/^https?:\/\//i.test(url || "")) {
      a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
      return true;
    }
    return false;
  }
  function money(n) {
    var v = Number(n);
    return "$" + (v % 1 ? v.toFixed(2) : String(v));
  }
  function priceBadge(e) {
    var t = e.price_tier, label, cls;
    if (t === "free") { label = "Free"; cls = "free"; }
    else if (t === "free_rsvp") { label = "Free · RSVP"; cls = "free"; }
    else if (t === "donation") { label = "Donation"; cls = "free"; }
    else if (t === "free_w_purchase") { label = "Free w/ purchase"; cls = "free"; }
    else if (t === "paid") {
      cls = "paid";
      var lo = e.price_min, hi = e.price_max;
      if (lo != null && hi != null && Number(hi) !== Number(lo)) label = money(lo) + "–" + money(hi);
      else if (lo != null) label = money(lo);
      else if (hi != null) label = money(hi);
      else label = "Paid";
    } else { label = "Price not listed"; cls = "unlisted"; }
    return el("span", label, "f-badge " + cls);
  }
  function span(text, cls) { return el("span", text, cls); }

  // ---------- categories ----------
  function catIndex() {
    var by = {}, kids = {};
    ((data && data.categories) || []).forEach(function (c) { by[c.slug] = c; });
    Object.keys(by).forEach(function (s) {
      var p = by[s].parent_slug;
      if (p && !by[p]) p = null; // orphan: treat as top level
      (kids[p || ""] = kids[p || ""] || []).push(by[s]);
    });
    return { by: by, kids: kids };
  }
  function isSelected(slug) { return state.cats.indexOf(slug) !== -1; }
  function hasSelectedDescendant(slug) {
    return state.cats.some(function (c) { return c.indexOf(slug + "/") === 0; });
  }

  function renderInterests() {
    var box = clear($("interests"));
    var idx = catIndex();
    function visible(c) { return c.count > 0 || isSelected(c.slug) || hasSelectedDescendant(c.slug); }
    function chip(c, small) {
      var b = el("button", null, "f-chip" + (small ? " small" : ""));
      b.type = "button";
      b.appendChild(document.createTextNode(c.label));
      b.appendChild(span(String(c.count), "n"));
      b.setAttribute("aria-pressed", isSelected(c.slug) ? "true" : "false");
      if (!isSelected(c.slug) && hasSelectedDescendant(c.slug)) b.className += " partial";
      b.addEventListener("click", function () { toggleCat(c.slug); });
      return b;
    }
    function level(parentKey, container, depth) {
      (idx.kids[parentKey] || []).filter(visible).forEach(function (c) {
        container.appendChild(chip(c, depth > 0));
      });
      // children of an expanded node (selected, or with a selected descendant) go in an indented row below
      (idx.kids[parentKey] || []).filter(visible).forEach(function (c) {
        if ((isSelected(c.slug) || hasSelectedDescendant(c.slug)) && (idx.kids[c.slug] || []).some(visible)) {
          var sub = el("div", null, "f-sub");
          sub.setAttribute("role", "group");
          sub.setAttribute("aria-label", c.label + " subcategories");
          level(c.slug, sub, depth + 1);
          container.appendChild(sub);
        }
      });
    }
    level("", box, 0);
    if (!box.firstChild) box.appendChild(el("span", "No interests to filter by for this range.", "f-hint"));
    $("clear-interests").hidden = state.cats.length === 0;
  }

  function toggleCat(slug) {
    var i = state.cats.indexOf(slug);
    if (i === -1) {
      // picking a child while its ancestor is selected narrows the selection to that child
      state.cats = state.cats.filter(function (c) { return slug.indexOf(c + "/") !== 0; });
      state.cats.push(slug);
    }
    else state.cats = state.cats.filter(function (c) { return c !== slug && c.indexOf(slug + "/") !== 0; });
    renderInterests();
    schedule(0);
  }

  // ---------- controls ----------
  function currentRange() {
    if (state.range === "custom") return { from: state.from, to: state.to };
    var r = RANGES.filter(function (x) { return x.id === state.range; })[0];
    return { from: state.today, to: addDays(state.today, r.days) };
  }
  function renderRangeChips() {
    var box = clear($("range-chips"));
    RANGES.forEach(function (r) {
      var b = el("button", r.label, "f-chip");
      b.type = "button";
      b.setAttribute("aria-pressed", state.range === r.id ? "true" : "false");
      b.addEventListener("click", function () {
        if (r.id === "custom" && !state.from) { var cr = currentRange(); state.from = cr.from; state.to = cr.to; }
        state.range = r.id;
        syncControls();
        if (validRange()) schedule(0);
      });
      box.appendChild(b);
    });
  }
  function validRange() {
    var err = $("range-error");
    if (state.range !== "custom") { err.hidden = true; return true; }
    var ok = /^\d{4}-\d{2}-\d{2}$/.test(state.from) && /^\d{4}-\d{2}-\d{2}$/.test(state.to) && state.to >= state.from;
    err.hidden = ok;
    err.textContent = ok ? "" : "Pick a start date and an end date that is the same or later.";
    return ok;
  }
  function syncControls() {
    renderRangeChips();
    $("custom-range").hidden = state.range !== "custom";
    $("from-input").value = state.from;
    $("to-input").value = state.to;
    $("free-toggle").setAttribute("aria-pressed", state.free ? "true" : "false");
    $("boroughs-toggle").setAttribute("aria-pressed", state.more ? "true" : "false");
    $("boroughs-note").textContent = state.more ? "All boroughs, including not listed" : "Manhattan, Brooklyn + unknown";
  }

  $("from-input").addEventListener("change", function (e) {
    state.from = e.target.value;
    if (state.to && state.to < state.from) { state.to = state.from; $("to-input").value = state.to; }
    if (validRange()) schedule(0);
  });
  $("to-input").addEventListener("change", function (e) { state.to = e.target.value; if (validRange()) schedule(0); });
  $("free-toggle").addEventListener("click", function () { state.free = !state.free; syncControls(); schedule(0); });
  $("boroughs-toggle").addEventListener("click", function () { state.more = !state.more; syncControls(); schedule(0); });
  $("clear-interests").addEventListener("click", function () { state.cats = []; renderInterests(); schedule(0); });

  // ---------- list / map views ----------
  var LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/";
  var leafletP = null, map = null, layer = null;
  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leafletP) return leafletP;
    leafletP = new Promise(function (resolve, reject) {
      var l = document.createElement("link");
      l.rel = "stylesheet"; l.href = LEAFLET + "leaflet.css"; l.crossOrigin = "";
      l.integrity = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=";
      document.head.appendChild(l);
      var s = document.createElement("script");
      s.src = LEAFLET + "leaflet.js"; s.crossOrigin = "";
      s.integrity = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=";
      s.onload = function () { resolve(window.L); };
      s.onerror = function () { leafletP = null; reject(new Error("The map library could not be loaded.")); };
      document.head.appendChild(s);
    });
    return leafletP;
  }
  function setView(v) {
    state.view = v;
    try { history.replaceState(null, "", v === "map" ? "#map" : location.pathname + location.search); } catch (_) {}
    renderView();
  }
  function renderView() {
    var isMap = state.view === "map";
    $("tab-list").setAttribute("aria-selected", isMap ? "false" : "true");
    $("tab-map").setAttribute("aria-selected", isMap ? "true" : "false");
    $("results").hidden = isMap;
    $("map-view").hidden = !isMap;
    if (isMap && data) renderMap();
  }
  $("tab-list").addEventListener("click", function () { setView("list"); });
  $("tab-map").addEventListener("click", function () { setView("map"); });

  function renderMap() {
    var events = (data && data.events) || [];
    var located = events.filter(function (e) { return e.lat != null && e.lng != null; });
    var missing = events.length - located.length;
    $("map-note").textContent = located.length + (located.length === 1 ? " date" : " dates") + " on the map" +
      (missing ? " · " + missing + " without a known location (see the list)" : "");
    loadLeaflet().then(function (L) {
      if (state.view !== "map") return;
      if (!map) {
        map = L.map("map", { scrollWheelZoom: false }).setView([40.73, -73.95], 11);
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19, attribution: "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors"
        }).addTo(map);
        layer = L.layerGroup().addTo(map);
      }
      map.invalidateSize();
      layer.clearLayers();
      clear($("map-detail"));
      // one pin per place: events that share coordinates (a venue) are grouped
      var by = {}, order = [];
      located.forEach(function (e) {
        var k = Number(e.lat).toFixed(4) + "," + Number(e.lng).toFixed(4);
        if (!by[k]) { by[k] = { lat: Number(e.lat), lng: Number(e.lng), ev: [] }; order.push(k); }
        by[k].ev.push(e);
      });
      var pts = [];
      order.forEach(function (k) {
        var g = by[k], n = g.ev.length, size = n > 9 ? 40 : 34;
        var icon = L.divIcon({ className: "", html: '<div class="f-pin" style="width:' + size + 'px;height:' + size + 'px">' + n + "</div>", iconSize: [size, size] });
        var m = L.marker([g.lat, g.lng], { icon: icon, title: (g.ev[0].venue_name || "Event location") + ", " + n + (n === 1 ? " date" : " dates"), keyboard: true });
        m.on("click", function () { showPlace(g); });
        m.addTo(layer);
        pts.push([g.lat, g.lng]);
      });
      if (pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
      else map.setView([40.73, -73.95], 11);
    }).catch(function (err) {
      $("map-note").textContent = (err && err.message) || "The map could not be loaded.";
    });
  }
  function showPlace(g) {
    var box = clear($("map-detail"));
    var first = g.ev[0];
    var card = el("div", null, "f-map-card");
    card.appendChild(el("h3", first.venue_name || "Event location"));
    if (first.address) card.appendChild(el("p", first.address + (first.borough ? " · " + first.borough : ""), "addr"));
    var ul = el("ul");
    g.ev.forEach(function (e) {
      var li = el("li");
      li.appendChild(el("span", fmtDay(e.local_date, { weekday: "short", month: "short", day: "numeric" }) + " · " + fmtTime(e), "w"));
      var a = el("a", e.title);
      if (!safeHref(a, e.url)) a = el("span", e.title);
      li.appendChild(a);
      ul.appendChild(li);
    });
    card.appendChild(ul);
    box.appendChild(card);
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ---------- sources sheet ----------
  var sheet = $("sheet");
  function setExclude(list) { state.exclude = list; saveExclude(); renderSources(); schedule(150); }
  function renderSources() {
    var focused = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute("data-slug");
    var list = clear($("src-list"));
    var srcs = (data && data.sources) || [];
    // a switched-off source that no longer exists is simply ignored by the server
    srcs.forEach(function (s) {
      var li = el("li");
      var lab = el("label", null, "f-src-row");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = state.exclude.indexOf(s.slug) === -1;
      cb.setAttribute("data-slug", s.slug);
      cb.addEventListener("change", function () {
        var rest = state.exclude.filter(function (x) { return x !== s.slug; });
        setExclude(cb.checked ? rest : rest.concat(s.slug));
      });
      lab.appendChild(cb);
      lab.appendChild(span(s.name, "nm"));
      if (s.stale) lab.appendChild(span("may be stale", "f-hint"));
      lab.appendChild(span(String(s.count), "n"));
      li.appendChild(lab);
      list.appendChild(li);
      if (focused === s.slug) cb.focus(); // keep keyboard focus when the list is rebuilt after a toggle
    });
    var off = state.exclude.filter(function (x) { return srcs.some(function (s) { return s.slug === x; }); }).length;
    var badge = $("filters-count");
    badge.hidden = off === 0;
    badge.textContent = off ? String(off) : "";
    $("filters-open").setAttribute("aria-label", off ? "Filters, " + off + (off === 1 ? " source" : " sources") + " hidden" : "Filters");
    var n = data && data.events ? data.events.length : 0;
    $("sheet-done").textContent = n ? "Show " + n + (n === 1 ? " date" : " dates") : "Show events";
  }
  $("filters-open").addEventListener("click", function () {
    if (sheet.showModal) sheet.showModal(); else sheet.setAttribute("open", "");
  });
  function closeSheet() { if (sheet.close) sheet.close(); else sheet.removeAttribute("open"); }
  $("sheet-close").addEventListener("click", closeSheet);
  $("sheet-done").addEventListener("click", closeSheet);
  // a click on the dimmed backdrop (the dialog element itself, outside the panel) closes it
  sheet.addEventListener("click", function (e) { if (e.target === sheet) closeSheet(); });
  $("src-all").addEventListener("click", function () { setExclude([]); });
  $("src-none").addEventListener("click", function () { setExclude(((data && data.sources) || []).map(function (s) { return s.slug; })); });
  $("sheet-reset").addEventListener("click", function () { setExclude([]); });

  // ---------- fetching ----------
  function schedule(ms) { clearTimeout(timer); timer = setTimeout(load, ms); }

  function query() {
    var r = currentRange();
    var q = ["from=" + encodeURIComponent(r.from), "to=" + encodeURIComponent(r.to),
      "boroughs=" + encodeURIComponent((state.more ? ALL_BOROUGHS : MAIN_BOROUGHS).join(","))];
    if (state.cats.length) q.push("cats=" + encodeURIComponent(state.cats.join(",")));
    if (state.free) q.push("free=1");
    if (state.exclude.length) q.push("exclude=" + encodeURIComponent(state.exclude.join(",")));
    return q.join("&");
  }

  function load() {
    var mine = ++seq;
    showLoading();
    fetch(API + "?" + query(), { headers: { Accept: "application/json" } })
      .then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || "HTTP " + res.status);
          return body;
        }, function () { throw new Error("Unexpected response (HTTP " + res.status + ")"); });
      })
      .then(function (body) {
        if (mine !== seq) return;
        data = body;
        if (body.today) state.today = body.today;
        render();
      })
      .catch(function (err) {
        if (mine !== seq) return;
        showError(err);
      });
  }

  // ---------- states ----------
  function setBusy(b) { $("feed").setAttribute("aria-busy", b ? "true" : "false"); }
  function showLoading() {
    setBusy(true);
    $("summary").textContent = "Loading events…";
    var box = clear($("results"));
    for (var i = 0; i < 4; i++) box.appendChild(el("div", null, "f-skel")).style.marginTop = "10px";
  }
  function stateBox(cls, title, text, actions) {
    var box = el("div", null, "f-state " + cls);
    box.appendChild(el("h2", title));
    box.appendChild(el("p", text));
    var row = el("div", null, "f-actions");
    actions.forEach(function (a) {
      var b = el("button", a.label, "f-chip");
      b.type = "button";
      b.addEventListener("click", a.fn);
      row.appendChild(b);
    });
    if (actions.length) box.appendChild(row);
    return box;
  }
  function showError(err) {
    setBusy(false);
    $("summary").textContent = "";
    var box = clear($("results"));
    box.appendChild(stateBox("error", "Couldn’t load events",
      "Something went wrong fetching the listings. " + (err && err.message ? "(" + err.message + ")" : ""),
      [{ label: "Try again", fn: function () { load(); } }]));
    $("results").querySelector("button").focus();
  }
  function showEmpty() {
    var actions = [];
    if (state.cats.length) actions.push({ label: "Clear interests", fn: function () { state.cats = []; renderInterests(); schedule(0); } });
    if (state.free) actions.push({ label: "Show paid too", fn: function () { state.free = false; syncControls(); schedule(0); } });
    if (state.exclude.length) actions.push({ label: "Show all sources", fn: function () { setExclude([]); } });
    if (!state.more) actions.push({ label: "More boroughs", fn: function () { state.more = true; syncControls(); schedule(0); } });
    if (state.range === "7" || state.range === "30") {
      var next = state.range === "7" ? "30" : "90";
      actions.push({ label: next === "30" ? "Look 30 days out" : "Look 3 months out", fn: function () { state.range = next; syncControls(); schedule(0); } });
    }
    return stateBox("empty", "Nothing matches yet", "No events in this range with these filters. Try widening them.", actions);
  }

  // ---------- rendering ----------
  function render() {
    setBusy(false);
    renderUpdated();
    renderInterests();
    renderSources();
    renderView();
    var events = data.events || [];
    var groups = groupSeries(events);
    var box = clear($("results"));
    var r = currentRange();
    var rangeText = fmtDay(r.from, { month: "short", day: "numeric" }) + " – " + fmtDay(r.to, { month: "short", day: "numeric" });
    if (!groups.length) {
      $("summary").textContent = "0 events · " + rangeText;
      box.appendChild(showEmpty());
      return;
    }
    $("summary").textContent = events.length + (events.length === 1 ? " date" : " dates") + " across " + groups.length +
      (groups.length === 1 ? " listing" : " listings") + " · " + rangeText + (data.truncated ? " · showing the first " + events.length : "");

    var day = null, list = null;
    groups.forEach(function (g) {
      var d = g.occ[0].local_date;
      if (d !== day) {
        day = d;
        var h = el("h2", fmtDay(d, { weekday: "long", month: "short", day: "numeric" }), "f-day");
        var rel = relDay(d);
        if (rel) { h.appendChild(document.createTextNode(" ")); h.appendChild(span(rel, "rel")); }
        box.appendChild(h);
        list = el("ul", null, "f-list");
        box.appendChild(list);
      }
      var li = el("li");
      li.appendChild(card(g));
      list.appendChild(li);
    });
    if (data.truncated) box.appendChild(el("p", "More events match than can be shown. Narrow the date range or add filters.", "f-hint"));
  }

  function renderUpdated() {
    var srcs = (data.sources || []).filter(function (s) { return s.last_success_at; });
    var node = $("updated");
    if (!srcs.length) { node.textContent = ""; return; }
    var newest = srcs.map(function (s) { return new Date(s.last_success_at).getTime(); }).filter(function (t) { return !isNaN(t); })
      .sort(function (a, b) { return b - a; })[0];
    node.textContent = newest ? "Updated " + ago(newest) : "";
    var stale = (data.sources || []).filter(function (s) { return s.stale; }).map(function (s) { return s.name; });
    if (stale.length) node.textContent += " · may be out of date: " + stale.join(", ");
  }
  function ago(t) {
    var mins = Math.round((Date.now() - t) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " min ago";
    var hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + (hrs === 1 ? " hour ago" : " hours ago");
    return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  // One group per series (occurrences within the response), standalone events as groups of one.
  // Groups are ordered by their first occurrence; the events arrive already sorted by date/time.
  function groupSeries(events) {
    var groups = [], bySeries = {};
    events.forEach(function (e) {
      if (e.series_id) {
        var g = bySeries[e.series_id];
        if (!g) { g = bySeries[e.series_id] = { key: e.series_id, series: true, title: e.series_title || e.title, occ: [] }; groups.push(g); }
        g.occ.push(e);
      } else {
        groups.push({ key: e.id, series: false, title: e.title, occ: [e] });
      }
    });
    // A series is only "recurring" when more than one of its dates is in this response (i.e. within the
    // selected range and filters). A lone date is shown as an ordinary event, with its own title.
    groups.forEach(function (g) {
      if (g.occ.length < 2) { g.series = false; g.title = g.occ[0].title; }
    });
    return groups;
  }

  function titleNode(text, url, cls) {
    var h = el("h3", null, cls || "f-title");
    var a = el("a", text);
    if (safeHref(a, url)) h.appendChild(a); else h.appendChild(document.createTextNode(text));
    return h;
  }

  function catLabels(e) {
    var by = catIndex().by, seen = {}, out = [];
    (e.cats || []).forEach(function (s) {
      var c = by[s];
      var t = c ? c.label : s;
      if (!seen[t]) { seen[t] = 1; out.push(t); }
    });
    return out;
  }

  // Hotlinked thumbnail: https only, one image per card, small rendered size, removed again if it fails to load.
  // Squarespace CDN URLs carry a ?format=1500w size hint; ask for a small rendition instead of the full image.
  function thumbSrc(url) {
    if (typeof url !== "string" || url.indexOf("https://") !== 0) return null;
    return url.replace(/^(https:\/\/images\.squarespace-cdn\.com\/[^?#]*\?(?:[^#]*&)?format=)\d+w/, "$1300w");
  }
  function thumb(g) {
    var src = null;
    for (var i = 0; i < g.occ.length && !src; i++) src = thumbSrc(g.occ[i].image_url);
    if (!src) return null;
    var box = el("div", null, "f-thumb");
    var img = document.createElement("img");
    img.alt = "";
    img.width = 96; img.height = 96;
    img.loading = "lazy"; img.decoding = "async"; img.referrerPolicy = "no-referrer";
    img.addEventListener("error", function () { if (box.parentNode) box.parentNode.removeChild(box); });
    img.src = src;
    box.appendChild(img);
    return box;
  }

  function shortDay(o) { return fmtDay(o.local_date, { weekday: "short", month: "short", day: "numeric" }); }
  function md(ymd) { var p = ymd.split("-"); return (+p[1]) + "/" + (+p[2]); }
  function dayNum(ymd) { var p = ymd.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function timeLabel(e) {
    if (e.all_day) return "All day";
    if (!e.local_time) return "Time TBA";
    var p = e.local_time.split(":"), h = +p[0], m = p[1] || "00";
    return (h % 12 || 12) + (m === "00" ? "" : ":" + m) + " " + (h < 12 ? "AM" : "PM");
  }
  function timeShort(e) { return timeLabel(e).replace(" ", "").toLowerCase(); }
  function timeDiffers(o, first) { return !!o.all_day !== !!first.all_day || (o.local_time || null) !== (first.local_time || null); }

  var BOROUGH_RE = /\b(ny|new york|manhattan|brooklyn|queens|bronx|staten island)\b/i;
  function mapsHref(e) {
    var q = [e.venue_name, e.address, e.address ? "" : e.borough].filter(Boolean).join(", ");
    // only add the city when the text does not already say where it is
    if (!BOROUGH_RE.test(q)) q += ", New York, NY";
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q);
  }
  // Location: venue (bold), street address / borough underneath, and a map link. Unknown pieces are said so.
  function locationBlock(e) {
    var box = el("div", null, "f-where");
    box.appendChild(el("p", "Location", "f-label"));
    var main = e.venue_name || e.address || e.borough;
    if (!main) {
      box.appendChild(el("p", "Location not listed", "f-addr"));
      return box;
    }
    box.appendChild(el("p", main, "f-venue"));
    var sub = [];
    if (e.venue_name && e.address) sub.push(e.address);
    var addrHasBorough = e.address && e.borough && e.address.toLowerCase().indexOf(e.borough.toLowerCase()) !== -1;
    if (e.borough && main !== e.borough && !addrHasBorough) sub.push(e.borough);
    if (!e.borough) sub.push("Borough not listed");
    if (sub.length) box.appendChild(el("p", sub.join(" · "), "f-addr"));
    if (e.venue_name || e.address) {
      var m = el("a", "Open in Maps ↗", "f-map");
      m.href = mapsHref(e); m.target = "_blank"; m.rel = "noopener noreferrer";
      box.appendChild(m);
    }
    return box;
  }

  // Card = a colour-coded rail with the glanceable facts (time, price, photo) + a body with what/where/links.
  function card(g) {
    var e = g.occ[0];
    var tier = e.price_tier === "paid" ? "paid" : (e.price_tier === "unlisted" || !e.price_tier) ? "unlisted" : "free";
    var c = el("article", null, "f-card t-" + tier);

    var rail = el("div", null, "f-rail");
    var when = el("p", null, "f-when");
    when.appendChild(span(fmtDay(e.local_date, { weekday: "short" }), "wd"));
    when.appendChild(span(md(e.local_date), "md"));
    when.appendChild(span(timeLabel(e), "tm"));
    rail.appendChild(when);
    rail.appendChild(priceBadge(e));
    var th = thumb(g);
    if (th) rail.appendChild(th);
    c.appendChild(rail);

    var body = el("div", null, "f-body");
    body.appendChild(titleNode(g.title, e.url));
    if (g.occ.length > 1) body.appendChild(alsoLine(g));
    if (e.summary) body.appendChild(el("p", e.summary, "f-summary-text"));
    var loc = locationBlock(e);
    if (loc) body.appendChild(loc);

    var cats = catLabels(e).slice(0, 4);
    if (cats.length || e.source_name) {
      var tags = el("ul", null, "f-tags");
      tags.setAttribute("aria-label", "Source and categories");
      if (e.source_name) {
        var si = el("li", null, "f-chipx f-src");
        si.appendChild(span("Source: ", "sr"));
        si.appendChild(document.createTextNode(e.source_name));
        tags.appendChild(si);
      }
      cats.forEach(function (l) { tags.appendChild(el("li", l, "f-chipx f-cat")); });
      body.appendChild(tags);
    }

    var foot = el("div", null, "f-foot-row");
    var go = el("a", "Details at " + (e.source_name || "source") + " ↗", "f-go");
    if (safeHref(go, e.url)) foot.appendChild(go);
    if (e.link_external) foot.appendChild(span("Heads up: this link leaves the source’s own site (" + (e.link_host || "another site") + ").", "f-ext"));
    if (foot.firstChild) body.appendChild(foot);
    c.appendChild(body);
    return c;
  }

  // Other dates of a series as one quiet line: "Also daily through 12/6", "Also Wednesdays: 12/9 · 12/16 · 12/23",
  // or "Also 12/3 · 12/4 (9pm) · 12/8–12/12". Dates come from the occurrences already in the response.
  var ALSO_MAX = 5, ALSO_SHOWN = 4;
  function alsoTokens(g) {
    var occ = g.occ, first = occ[0], n = occ.length;
    var sameTime = occ.every(function (o) { return !timeDiffers(o, first); });
    var gaps = [];
    for (var i = 1; i < n; i++) gaps.push(dayNum(occ[i].local_date) - dayNum(occ[i - 1].local_date));
    var uniform = gaps.every(function (x) { return x === gaps[0]; });
    if (n >= 3 && sameTime && uniform && gaps[0] === 1) {
      return { lead: "Also daily through", tokens: [{ text: md(occ[n - 1].local_date) }], fixed: true };
    }
    var lead = "Also";
    if (n >= 3 && sameTime && uniform && gaps[0] === 7) lead = "Also " + fmtDay(first.local_date, { weekday: "long" }) + "s:";
    var others = occ.slice(1), tokens = [];
    for (var j = 0; j < others.length; j++) {
      // a run of 3+ consecutive days at the first date's time collapses to "a–b"
      var k = j;
      while (k + 1 < others.length && !timeDiffers(others[j], first) && !timeDiffers(others[k + 1], first) &&
             dayNum(others[k + 1].local_date) - dayNum(others[k].local_date) === 1) k++;
      if (k - j >= 2) { tokens.push({ text: md(others[j].local_date) + "–" + md(others[k].local_date) }); j = k; continue; }
      var o = others[j];
      var t = md(o.local_date) + (timeDiffers(o, first) ? " (" + timeShort(o) + ")" : "");
      tokens.push({ text: t, url: o.url && o.url !== first.url ? o.url : null });
    }
    return { lead: lead, tokens: tokens, fixed: false };
  }

  function alsoLine(g) {
    var info = alsoTokens(g);
    var p = el("p", null, "f-also");
    var text = el("span");
    p.appendChild(text);
    var collapsible = !info.fixed && info.tokens.length > ALSO_MAX;
    var open = !!openSeries[g.key];
    var btn = null;
    if (collapsible) {
      btn = el("button", null, "f-also-btn");
      btn.type = "button";
      btn.addEventListener("click", function () { open = !open; openSeries[g.key] = open; draw(); });
      p.appendChild(btn);
    }
    function draw() {
      clear(text);
      text.appendChild(document.createTextNode(info.lead + " "));
      var shown = collapsible && !open ? info.tokens.slice(0, ALSO_SHOWN) : info.tokens;
      shown.forEach(function (t, i) {
        if (i) text.appendChild(document.createTextNode(" · "));
        var a = null;
        if (t.url) { a = el("a", t.text); if (!safeHref(a, t.url)) a = null; }
        text.appendChild(a || document.createTextNode(t.text));
      });
      if (btn) {
        var hidden = info.tokens.length - ALSO_SHOWN;
        btn.textContent = open ? "show less" : "+" + hidden + " more";
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        btn.setAttribute("aria-label", open ? "Show fewer dates" : "Show " + hidden + " more dates");
        text.appendChild(document.createTextNode(" "));
      }
    }
    draw();
    return p;
  }

  // ---------- init ----------
  syncControls();
  renderInterests();
  load();
})();
