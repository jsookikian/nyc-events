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
  var state = { range: "7", from: "", to: "", free: false, more: false, cats: [], view: (location.hash === "#map" ? "map" : "list"), exclude: loadExclude(), near: null, mi: 0, pick: false, base: loadBase(), today: nyToday() };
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
  function loadBase() { try { var b = localStorage.getItem("nycev.base"); return b === "light" || b === "dark" ? b : "streets"; } catch (_) { return "streets"; } }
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
    else if (t === "free_rsvp") { label = "Free \u00b7 RSVP"; cls = "free"; }
    else if (t === "donation") { label = "Donation"; cls = "free"; }
    else if (t === "free_w_purchase") { label = "Free w/ purchase"; cls = "free"; }
    else if (t === "paid") {
      cls = "paid";
      var lo = e.price_min, hi = e.price_max;
      if (lo != null && hi != null && Number(hi) !== Number(lo)) label = money(lo) + "\u2013" + money(hi);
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
    buildInterests($("interests"), $("clear-interests"));
    buildInterests($("m-interests"), $("m-clear-interests"));
  }
  function buildInterests(box, clearBtn) {
    clear(box);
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
    clearBtn.hidden = state.cats.length === 0;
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
    [["range-chips", true], ["m-range-chips", false]].forEach(function (cfg) {
      var box = clear($(cfg[0]));
      RANGES.forEach(function (r) {
        if (r.id === "custom" && !cfg[1]) return; // custom dates live on the list page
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
    $("m-free").setAttribute("aria-pressed", state.free ? "true" : "false");
    $("m-more").setAttribute("aria-pressed", state.more ? "true" : "false");
    $("ma-free").setAttribute("aria-pressed", state.free ? "true" : "false");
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
  var leafletP = null, map = null;
  var CLUSTER = "https://unpkg.com/leaflet.markercluster@1.5.3/dist/";
  function addScript(src, integrity) {
    return new Promise(function (resolve, reject) {
      var t = document.createElement("script");
      t.src = src; t.crossOrigin = ""; t.integrity = integrity;
      t.onload = resolve; t.onerror = function () { reject(new Error("The map library could not be loaded.")); };
      document.head.appendChild(t);
    });
  }
  function addCss(href, integrity) {
    var l = document.createElement("link");
    l.rel = "stylesheet"; l.href = href; l.crossOrigin = ""; l.integrity = integrity;
    document.head.appendChild(l);
  }
  function loadLeaflet() {
    if (window.L && window.L.markerClusterGroup) return Promise.resolve(window.L);
    if (leafletP) return leafletP;
    addCss(LEAFLET + "leaflet.css", "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=");
    addCss(CLUSTER + "MarkerCluster.css", "sha256-YU3qCpj/P06tdPBJGPax0bm6Q1wltfwjsho5TR4+TYc=");
    leafletP = addScript(LEAFLET + "leaflet.js", "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=")
      .then(function () { return addScript(CLUSTER + "leaflet.markercluster.js", "sha256-Hk4dIpcqOSb0hZjgyvFOP+cEmDXUKKNE/tT542ZbNQg="); })
      .then(function () { return window.L; })
      .catch(function (e) { leafletP = null; throw e; });
    return leafletP;
  }
  function setView(v) {
    if (v === "map" && state.view !== "map") { try { history.pushState({ f: 1 }, "", "#map"); } catch (_) {} }
    else if (v !== "map" && state.view === "map") {
      if (history.state && history.state.f) { history.back(); return; }
      try { history.replaceState(null, "", location.pathname + location.search); } catch (_) {}
    }
    state.view = v;
    renderView();
  }
  window.addEventListener("popstate", function () {
    var v = location.hash === "#map" ? "map" : "list";
    if (v !== state.view) { state.view = v; renderView(); }
  });
  function renderView() {
    var isMap = state.view === "map";
    $("tab-list").setAttribute("aria-selected", isMap ? "false" : "true");
    $("tab-map").setAttribute("aria-selected", isMap ? "true" : "false");
    var was = !$("mapapp").hidden;
    $("mapapp").hidden = !isMap;
    document.documentElement.classList.toggle("f-noscroll", isMap);
    var pg = document.querySelector(".feed-page"); if (pg) pg.inert = isMap;
    if (isMap && !was) setTimeout(function () { $("ma-back").focus(); }, 0);
    if (!isMap && was) setTimeout(function () { $("tab-map").focus(); }, 0);
    if (isMap && data) renderMap();
  }
  $("tab-list").addEventListener("click", function () { setView("list"); });
  $("tab-map").addEventListener("click", function () { setView("map"); });
  $("ma-back").addEventListener("click", function () { setView("list"); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state.view === "map" && !document.querySelector("dialog[open]") && !(window.L && map && map._popup && map._popup.isOpen && map._popup.isOpen())) setView("list");
  });

  // ---------- map app: full-screen map, anchored mini cards, a sheet that follows the viewport ----------
  function miles(a, b) {
    var R = 3958.8, r = Math.PI / 180;
    var dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function nearOn() { return !!(state.near && state.mi > 0); }
  function visible() {
    var events = (data && data.events) || [];
    if (!nearOn()) return events;
    return events.filter(function (e) {
      return e.lat != null && e.lng != null && miles(state.near, { lat: Number(e.lat), lng: Number(e.lng) }) <= state.mi;
    });
  }
  function nearText() { return nearOn() ? " \u00b7 within " + (state.mi === 0.5 ? "\u00bd" : state.mi) + " mi of " + (state.near.label || "the chosen point") : ""; }
  function isMobile() { return window.matchMedia("(max-width: 899px)").matches; }
  function maFilterCount() {
    return (state.free ? 1 : 0) + (state.more ? 1 : 0) + (state.cats.length ? 1 : 0) + (state.range !== "7" ? 1 : 0) +
      (state.exclude.length && data && data.sources && data.sources.some(function (s) { return state.exclude.indexOf(s.slug) !== -1; }) ? 1 : 0);
  }
  function setNear(pt) { state.near = pt; state.pick = false; syncNear(); render(); }
  function syncNear() {
    $("near-radius").hidden = !state.near;
    Array.prototype.forEach.call($("near-radius").querySelectorAll("button[data-mi]"), function (b) {
      b.setAttribute("aria-pressed", String(Number(b.getAttribute("data-mi")) === state.mi));
    });
    $("near-here").setAttribute("aria-pressed", state.near && state.near.label === "your location" ? "true" : "false");
    Array.prototype.forEach.call($("basemaps").querySelectorAll("button"), function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-base") === state.base));
    });
    $("ma-free").setAttribute("aria-pressed", state.free ? "true" : "false");
    var n = maFilterCount(), badge = $("ma-filters-count");
    badge.hidden = n === 0; badge.textContent = String(n);
  }
  Array.prototype.forEach.call($("near-radius").querySelectorAll("button[data-mi]"), function (b) {
    b.addEventListener("click", function () { state.mi = Number(b.getAttribute("data-mi")); syncNear(); render(); });
  });
  $("near-clear").addEventListener("click", function () { state.near = null; state.mi = 0; state.pick = false; syncNear(); render(); });
  $("ma-free").addEventListener("click", function () { state.free = !state.free; syncControls(); schedule(0); });
  $("near-here").addEventListener("click", function () {
    if (!navigator.geolocation) { $("map-note").textContent = "Your browser can't share its location."; return; }
    $("map-note").textContent = "Finding your location\u2026";
    navigator.geolocation.getCurrentPosition(function (pos) {
      state.mi = state.mi || 1;
      setNear({ lat: pos.coords.latitude, lng: pos.coords.longitude, label: "your location" });
    }, function () {
      $("map-note").textContent = "Couldn't get your location. Search an address or drop a pin instead.";
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  });
  $("near-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var q = $("near-addr").value.trim();
    if (!q) return;
    $("map-note").textContent = "Looking up the address\u2026";
    fetch("https://geosearch.planninglabs.nyc/v2/search?size=1&text=" + encodeURIComponent(q))
      .then(function (r) { return r.json(); })
      .then(function (j) {
        var f = j && j.features && j.features[0];
        var c = f && f.geometry && f.geometry.coordinates;
        if (!c) throw new Error("none");
        $("near-addr").blur();
        setNear({ lat: c[1], lng: c[0], label: (f.properties && (f.properties.label || f.properties.name)) || q });
      })
      .catch(function () { $("map-note").textContent = "Couldn't find that address. Try a street address in NYC."; });
  });
  // filters dialog (opened from the map app's top bar)
  var mf = $("mfilters");
  $("ma-filters").addEventListener("click", function () { if (mf.showModal) mf.showModal(); else mf.setAttribute("open", ""); });
  function closeMf() { if (mf.close) mf.close(); else mf.removeAttribute("open"); }
  $("mf-close").addEventListener("click", closeMf);
  $("mf-done").addEventListener("click", closeMf);
  $("m-sources").addEventListener("click", function () { closeMf(); $("filters-open").click(); });
  $("m-free").addEventListener("click", function () { state.free = !state.free; syncControls(); schedule(0); });
  $("m-more").addEventListener("click", function () { state.more = !state.more; syncControls(); schedule(0); });
  $("m-clear-interests").addEventListener("click", function () { state.cats = []; renderInterests(); schedule(0); });
  mf.addEventListener("click", function (ev) { if (ev.target === mf) closeMf(); });

  // ---------- basemaps (OSM only; Light/Dark restyle the tiles with CSS) ----------
  var OSM_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  var BASES = {
    streets: { opts: { maxZoom: 19 } },
    light: { opts: { maxZoom: 19, className: "f-t-light" } },
    dark: { opts: { maxZoom: 19, className: "f-t-dark" } }
  };
  var tiles = null, tilesBase = null, nearLayer = null;
  function applyBase(L) {
    if (!map || tilesBase === state.base) return;
    if (tiles) map.removeLayer(tiles);
    tiles = L.tileLayer(OSM_URL, BASES[state.base].opts).addTo(map);
    tilesBase = state.base;
  }
  function setBase(b) {
    state.base = b;
    try { localStorage.setItem("nycev.base", b); } catch (_) {}
    syncNear();
    if (window.L) applyBase(window.L);
  }
  Array.prototype.forEach.call($("basemaps").querySelectorAll("button"), function (b) {
    b.addEventListener("click", function () { setBase(b.getAttribute("data-base")); });
  });

  // ---------- pins, clusters, mini cards ----------
  var cluster = null, markers = {}, groupsByKey = {}, selKey = null, lastSig = "", controlsAdded = false;
  function isFreeEv(e) { return e.price_tier === "free" || e.price_tier === "free_rsvp" || e.price_tier === "donation" || e.price_tier === "free_w_purchase"; }
  function placeKind(g) { var f = g.ev.filter(isFreeEv).length; return f === g.ev.length ? "free" : f === 0 ? "paid" : "mix"; }
  function shortTime(e) {
    if (e.all_day) return "All day";
    if (!e.local_time) return "TBA";
    var p = e.local_time.split(":"), h = +p[0], m = p[1] || "00";
    return (h % 12 || 12) + (m === "00" ? "" : ":" + m) + (h < 12 ? "a" : "p");
  }
  function pinLabel(g) { return g.ev.length > 1 ? g.ev.length + " events" : shortTime(g.ev[0]); }
  function pinIcon(L, g, on) {
    // a pill (time, or the count for a venue with several dates) coloured by price; its pointer sits on the exact coordinate
    return L.divIcon({
      className: "f-pinwrap",
      html: '<div class="f-pill ' + placeKind(g) + (on ? " on" : "") + '">' + pinLabel(g) + "</div>",
      iconSize: [0, 0], iconAnchor: [0, 0], popupAnchor: [0, -42], tooltipAnchor: [0, -42]
    });
  }
  function clusterIcon(L, c) {
    var n = 0;
    c.getAllChildMarkers().forEach(function (m) { n += m.options.evCount || 1; });
    var size = n > 99 ? 56 : n > 24 ? 48 : 40;
    return L.divIcon({ className: "", html: '<div class="f-cluster" style="width:' + size + "px;height:" + size + 'px">' + n + "</div>", iconSize: [size, size] });
  }
  function whenText(e) {
    var rel = relDay(e.local_date);
    return (rel ? rel + " \u00b7 " : "") + fmtDay(e.local_date, { weekday: "short", month: "short", day: "numeric" }) + " \u00b7 " + fmtTime(e);
  }
  function miniCard(e) {
    var c = el("div", null, "f-mc");
    var top = el("div", null, "f-mc-top");
    top.appendChild(el("span", whenText(e), "w"));
    top.appendChild(priceBadge(e));
    c.appendChild(top);
    var a = el("a", e.title, "t");
    if (!safeHref(a, e.url)) a = el("span", e.title, "t");
    c.appendChild(a);
    if (e.source_name) c.appendChild(el("span", e.source_name, "s"));
    return c;
  }
  function placeSub(g) {
    var f = g.ev[0];
    return f.address ? f.address + (f.borough ? " \u00b7 " + f.borough : "") : (f.borough || "");
  }
  function tipBody(g) {
    var box = el("div", null, "f-tipc");
    box.appendChild(el("strong", g.ev[0].venue_name || "Event location"));
    g.ev.slice(0, 2).forEach(function (e) {
      box.appendChild(el("span", fmtDay(e.local_date, { weekday: "short" }) + " " + fmtTime(e) + " \u00b7 " + e.title, "ln"));
    });
    if (g.ev.length > 2) box.appendChild(el("span", "+" + (g.ev.length - 2) + " more \u00b7 click for details", "more"));
    return box;
  }
  function popBody(g) {
    var box = el("div", null, "f-pop");
    var head = el("div", null, "f-pop-h");
    head.appendChild(el("h3", g.ev[0].venue_name || "Event location"));
    var sub = placeSub(g);
    if (sub) head.appendChild(el("p", sub, "ad"));
    box.appendChild(head);
    var list = el("div", null, "f-pop-l");
    g.ev.slice(0, 4).forEach(function (e) { list.appendChild(miniCard(e)); });
    box.appendChild(list);
    var foot = el("div", null, "f-pop-f");
    if (g.ev.length > 4) {
      var b = el("button", "All " + g.ev.length + " dates", "f-link");
      b.type = "button";
      b.addEventListener("click", function () { setSnap("full"); scrollPanelTo(g.key); });
      foot.appendChild(b);
    }
    var d = el("a", "Directions \u2197", "f-link");
    d.href = "https://www.google.com/maps/dir/?api=1&destination=" + g.lat + "," + g.lng;
    d.target = "_blank"; d.rel = "noopener noreferrer";
    foot.appendChild(d);
    box.appendChild(foot);
    return box;
  }

  // ---------- map controls ----------
  function addMapControls(L) {
    if (controlsAdded) return;
    controlsAdded = true;
    L.control.zoom({ position: "bottomright" }).addTo(map);
    var C = L.Control.extend({
      options: { position: "topright" },
      onAdd: function () {
        var box = L.DomUtil.create("div", "leaflet-bar f-mapctl");
        function btn(label, text, fn) {
          var a = L.DomUtil.create("a", "", box);
          a.href = "#"; a.setAttribute("role", "button"); a.title = label; a.setAttribute("aria-label", label); a.textContent = text;
          L.DomEvent.disableClickPropagation(a);
          L.DomEvent.on(a, "click", function (ev) { L.DomEvent.preventDefault(ev); fn(a); });
          return a;
        }
        btn("Use my location", "\u25ce", function () { $("near-here").click(); });
        btn("Show all places", "\u2922", fitAll);
        var pin = btn("Drop a pin to search around", "\u2316", function (a) {
          state.pick = !state.pick;
          a.classList.toggle("on", state.pick);
          map.getContainer().style.cursor = state.pick ? "crosshair" : "";
          $("map-note").textContent = state.pick ? "Tap the map to set the center." : "";
        });
        btn("Change map style", "\u25d0", function () { setBase(state.base === "streets" ? "light" : state.base === "light" ? "dark" : "streets"); });
        return box;
      }
    });
    new C().addTo(map);
  }
  function fitAll() {
    var L = window.L; if (!L || !map) return;
    var padTL = [40, isMobile() ? 120 : 40], padBR = [40, isMobile() ? 170 : 40];
    if (nearOn() && nearLayer) {
      var bb = null;
      nearLayer.eachLayer(function (l) { if (l.getBounds) bb = l.getBounds(); });
      if (bb) { map.fitBounds(bb, { paddingTopLeft: padTL, paddingBottomRight: padBR }); return; }
    }
    var pts = Object.keys(groupsByKey).map(function (k) { return [groupsByKey[k].lat, groupsByKey[k].lng]; });
    if (state.near && !pts.length) map.setView([state.near.lat, state.near.lng], 14);
    else if (state.near && !nearOn()) map.setView([state.near.lat, state.near.lng], 14);
    else if (pts.length) map.fitBounds(pts, { paddingTopLeft: padTL, paddingBottomRight: padBR, maxZoom: 15 });
    else map.setView([40.73, -73.95], 11);
  }

  // ---------- selection and the list sheet ----------
  function setSelected(key, opts) {
    opts = opts || {};
    var L = window.L, prev = selKey;
    selKey = key;
    if (prev && markers[prev] && groupsByKey[prev]) { markers[prev].setIcon(pinIcon(L, groupsByKey[prev], false)); markers[prev].setZIndexOffset(0); }
    if (key && markers[key]) {
      markers[key].setIcon(pinIcon(L, groupsByKey[key], true));
      markers[key].setZIndexOffset(1000);
      if (opts.focus) {
        var m = markers[key], g = groupsByKey[key];
        cluster.zoomToShowLayer(m, function () {
          map.setView([g.lat, g.lng], Math.max(map.getZoom(), 16), { animate: true });
          m.openPopup();
        });
      }
    }
    if (!key && map && !opts.noClose) map.closePopup();
    updatePanel(opts.scroll);
  }
  function hoverPin(key, on) {
    var m = markers[key]; if (!m || !m._icon) return;
    var d = m._icon.firstChild; if (d) d.classList.toggle("hover", on);
  }
  function scrollPanelTo(key) {
    var ul = $("panel-list");
    var on = ul.querySelector('.f-place[data-key="' + key + '"]');
    if (on) ul.scrollTop = Math.max(0, on.offsetTop - ul.offsetTop - 6);
  }
  var SNAPS = ["peek", "half", "full"];
  function setSnap(s) {
    $("ma-sheet").setAttribute("data-snap", s);
    $("ma-sheet").style.height = "";
    if (map) setTimeout(function () { map.invalidateSize(); }, 260);
  }
  (function () {
    var sheetEl = $("ma-sheet"), grab = $("ma-grab"), startY = 0, startH = 0, dragging = false, moved = 0;
    function heights() { return [120, Math.round(window.innerHeight * 0.48), Math.round(window.innerHeight * 0.88)]; }
    grab.addEventListener("pointerdown", function (e) {
      dragging = true; moved = 0; startY = e.clientY; startH = sheetEl.offsetHeight;
      sheetEl.classList.add("drag");
      try { grab.setPointerCapture(e.pointerId); } catch (_) {}
    });
    grab.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      moved = Math.max(moved, Math.abs(e.clientY - startY));
      var hs = heights();
      sheetEl.style.height = Math.max(hs[0], Math.min(hs[2], startH + (startY - e.clientY))) + "px";
    });
    function end(e) {
      if (!dragging) return;
      dragging = false;
      sheetEl.classList.remove("drag");
      var hs = heights(), cur = sheetEl.offsetHeight, idx = 0;
      if (moved < 6) { // a tap cycles through the sizes
        idx = (SNAPS.indexOf(sheetEl.getAttribute("data-snap")) + 1) % 3;
      } else {
        var best = 1e9; hs.forEach(function (h, i) { if (Math.abs(h - cur) < best) { best = Math.abs(h - cur); idx = i; } });
      }
      setSnap(SNAPS[idx]);
    }
    grab.addEventListener("pointerup", end);
    grab.addEventListener("pointercancel", end);
    grab.addEventListener("click", function (e) { if (e.detail === 0) setSnap(SNAPS[(SNAPS.indexOf(sheetEl.getAttribute("data-snap")) + 1) % 3]); }); // keyboard
  })();

  function groupDistance(g) { return state.near ? miles(state.near, { lat: g.lat, lng: g.lng }) : null; }
  function updatePanel(scrollToSel) {
    if (!map) return;
    var b = map.getBounds();
    var inView = Object.keys(groupsByKey).map(function (k) { return groupsByKey[k]; }).filter(function (g) { return b.contains([g.lat, g.lng]) || g.key === selKey; });
    inView.forEach(function (g) { g.d = groupDistance(g); });
    inView.sort(function (x, y) {
      if (x.d != null && y.d != null && x.d !== y.d) return x.d - y.d;
      return x.ev[0].local_date < y.ev[0].local_date ? -1 : x.ev[0].local_date > y.ev[0].local_date ? 1 : 0;
    });
    var dates = 0; inView.forEach(function (g) { dates += g.ev.length; });
    var head = clear($("panel-head"));
    head.appendChild(el("strong", dates + (dates === 1 ? " event" : " events")));
    head.appendChild(document.createTextNode(" at " + inView.length + (inView.length === 1 ? " place" : " places") + " in view"));
    var ul = $("panel-list"), keep = ul.scrollTop;
    clear(ul);
    if (!inView.length) {
      ul.appendChild(el("li", "Nothing in this part of the map. Zoom out or drag around.", "f-panel-empty"));
      return;
    }
    inView.forEach(function (g) {
      var li = el("li", null, "f-place" + (g.key === selKey ? " on" : ""));
      li.setAttribute("data-key", g.key);
      var top = el("button", null, "f-place-head");
      top.type = "button";
      top.setAttribute("aria-label", "Show " + (g.ev[0].venue_name || "this place") + " on the map");
      var dot = el("span", null, "f-dot " + placeKind(g));
      dot.setAttribute("aria-hidden", "true");
      top.appendChild(dot);
      var txt = el("span", null, "tx");
      txt.appendChild(el("span", g.ev[0].venue_name || "Event location", "nm"));
      var sub = placeSub(g);
      if (g.d != null) sub = (g.d < 0.1 ? "<0.1" : g.d.toFixed(1)) + " mi" + (sub ? " \u00b7 " + sub : "");
      if (sub) txt.appendChild(el("span", sub, "ad"));
      top.appendChild(txt);
      top.addEventListener("click", function () { setSelected(g.key, { focus: true }); if (isMobile()) setSnap("peek"); });
      li.addEventListener("mouseenter", function () { hoverPin(g.key, true); });
      li.addEventListener("mouseleave", function () { hoverPin(g.key, false); });
      li.appendChild(top);
      var evs = el("div", null, "f-place-evs");
      var show = g.key === selKey || g.ev.length <= 3 ? g.ev : g.ev.slice(0, 3);
      show.forEach(function (e) { evs.appendChild(miniCard(e)); });
      if (show.length < g.ev.length) {
        var mb = el("button", "+" + (g.ev.length - show.length) + " more dates", "f-link");
        mb.type = "button"; mb.addEventListener("click", function () { setSelected(g.key); });
        evs.appendChild(mb);
      }
      li.appendChild(evs);
      ul.appendChild(li);
    });
    ul.scrollTop = keep; // a rebuild after panning must not jump the list
    if (scrollToSel) scrollPanelTo(selKey);
  }

  function renderMap() {
    var events = visible();
    var all = (data && data.events) || [];
    var located = events.filter(function (e) { return e.lat != null && e.lng != null; });
    var unlocated = events.length - located.length;
    var bits = [];
    if (nearOn()) bits.push("Within " + (state.mi === 0.5 ? "\u00bd" : state.mi) + " mi of " + (state.near.label || "the point"));
    if (!nearOn() && unlocated) bits.push(unlocated + " without a known location are only in the list");
    if (nearOn() && all.length > events.length) bits.push((all.length - events.length) + " outside the radius or without a location");
    if (!state.pick) $("map-note").textContent = bits.join(" \u00b7 ");
    loadLeaflet().then(function (L) {
      if (state.view !== "map") return;
      if (!map) {
        map = L.map("map", { maxZoom: 19, zoomControl: false, attributionControl: false, scrollWheelZoom: true, tap: true }).setView([40.73, -73.95], 11);
        cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 44, spiderfyOnMaxZoom: true, iconCreateFunction: function (c) { return clusterIcon(L, c); } });
        map.addLayer(cluster);
        nearLayer = L.layerGroup().addTo(map);
        map.on("click", function (ev) {
          if (state.pick) setNear({ lat: ev.latlng.lat, lng: ev.latlng.lng, label: "the dropped pin" });
        });
        map.on("moveend", function () { updatePanel(false); });
        addMapControls(L);
      }
      applyBase(L);
      map.invalidateSize();
      cluster.clearLayers();
      nearLayer.clearLayers();
      markers = {}; groupsByKey = {};
      var order = [];
      function vname(e) { return String(e.venue_name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
      located.forEach(function (e) {
        var pt = { lat: Number(e.lat), lng: Number(e.lng) }, vn = vname(e), g = null;
        for (var i = 0; i < order.length && !g; i++) {
          var c = groupsByKey[order[i]], d = miles(c, pt);
          // the same spot, or the same venue geocoded a few blocks apart (e.g. a park vs. its street address)
          if (d < 0.007 || (vn && vname(c.ev[0]) === vn && d < 0.15)) g = c;
        }
        if (!g) {
          var k = pt.lat.toFixed(5) + "," + pt.lng.toFixed(5);
          g = groupsByKey[k] = { key: k, lat: pt.lat, lng: pt.lng, ev: [] };
          order.push(k);
        }
        g.ev.push(e);
      });
      if (selKey && !groupsByKey[selKey]) selKey = null;
      var canHover = window.matchMedia("(hover: hover)").matches;
      var padBottom = isMobile() ? 200 : 20;
      order.forEach(function (k) {
        var g = groupsByKey[k], n = g.ev.length;
        var m = L.marker([g.lat, g.lng], {
          icon: pinIcon(L, g, k === selKey), evCount: n, keyboard: true, riseOnHover: true
        });
        m.on("add", function () {
          var node = m.getElement();
          if (node) node.setAttribute("aria-label", (g.ev[0].venue_name || "Event location") + ", " + n + (n === 1 ? " event" : " events"));
        });
        m.bindPopup(function () { return popBody(g); }, { className: "f-popup", maxWidth: 330, minWidth: 250, autoPanPaddingTopLeft: [16, 130], autoPanPaddingBottomRight: [16, padBottom], closeButton: true });
        if (canHover) m.bindTooltip(function () { return tipBody(g); }, { direction: "top", offset: [0, 0], opacity: 1, className: "f-tip" });
        m.on("popupopen", function () {
          m.closeTooltip();
          if (selKey !== k) setSelected(k, { scroll: true });
          if (isMobile() && $("ma-sheet").getAttribute("data-snap") === "full") setSnap("half");
        });
        m.on("popupclose", function () { if (selKey === k) setSelected(null, { noClose: true }); });
        markers[k] = m;
        cluster.addLayer(m);
      });
      if (state.near) {
        var c = [state.near.lat, state.near.lng];
        L.marker(c, { icon: L.divIcon({ className: "", html: '<div class="f-here" aria-hidden="true"></div>', iconSize: [18, 18] }), interactive: false, keyboard: false }).addTo(nearLayer);
        if (state.mi > 0) L.circle(c, { radius: state.mi * 1609.344, color: "#2f5d3a", weight: 2, fillOpacity: 0.06, interactive: false }).addTo(nearLayer);
      }
      // refit only when the set of places or the search area changed, so panning and zooming stick
      var sig = order.join("|") + "@" + (state.near ? state.near.lat + "," + state.near.lng + "," + state.mi : "");
      if (sig !== lastSig) { lastSig = sig; fitAll(); }
      updatePanel(false);
    }).catch(function (err) {
      if (window.console) console.error(err);
      $("map-note").textContent = (err && err.message) || "The map could not be loaded.";
    });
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
    $("summary").textContent = "Loading events\u2026";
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
    box.appendChild(stateBox("error", "Couldn\u2019t load events",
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
    syncNear();
    renderView();
    var events = visible();
    var groups = groupSeries(events);
    var box = clear($("results"));
    var r = currentRange();
    var rangeText = fmtDay(r.from, { month: "short", day: "numeric" }) + " \u2013 " + fmtDay(r.to, { month: "short", day: "numeric" });
    if (!groups.length) {
      $("summary").textContent = "0 events \u00b7 " + rangeText + nearText();
      box.appendChild(showEmpty());
      return;
    }
    $("summary").textContent = events.length + (events.length === 1 ? " date" : " dates") + " across " + groups.length +
      (groups.length === 1 ? " listing" : " listings") + " \u00b7 " + rangeText + (data.truncated ? " \u00b7 showing the first " + events.length : "");

    var day = null, list = null;
    groups.forEach(function (g) {
      var d = g.occ[0].local_date;
      if (d !== day) {
        day = d;
        // each day is its own section so its sticky heading scrolls away with it instead of stacking behind later ones
        var sec = el("section", null, "f-daysec");
        var h = el("h2", fmtDay(d, { weekday: "long", month: "short", day: "numeric" }), "f-day");
        var rel = relDay(d);
        if (rel) { h.appendChild(document.createTextNode(" ")); h.appendChild(span(rel, "rel")); }
        sec.appendChild(h);
        list = el("ul", null, "f-list");
        sec.appendChild(list);
        box.appendChild(sec);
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
    if (stale.length) node.textContent += " \u00b7 may be out of date: " + stale.join(", ");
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
    if (sub.length) box.appendChild(el("p", sub.join(" \u00b7 "), "f-addr"));
    if (e.venue_name || e.address) {
      var m = el("a", "Open in Maps \u2197", "f-map");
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
    var go = el("a", "Details at " + (e.source_name || "source") + " \u2197", "f-go");
    if (safeHref(go, e.url)) foot.appendChild(go);
    if (e.link_external) foot.appendChild(span("Heads up: this link leaves the source\u2019s own site (" + (e.link_host || "another site") + ").", "f-ext"));
    if (foot.firstChild) body.appendChild(foot);
    c.appendChild(body);
    return c;
  }

  // Other dates of a series as one quiet line: "Also daily through 12/6", "Also Wednesdays: 12/9 \u00b7 12/16 \u00b7 12/23",
  // or "Also 12/3 \u00b7 12/4 (9pm) \u00b7 12/8\u201312/12". Dates come from the occurrences already in the response.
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
      // a run of 3+ consecutive days at the first date's time collapses to "a\u2013b"
      var k = j;
      while (k + 1 < others.length && !timeDiffers(others[j], first) && !timeDiffers(others[k + 1], first) &&
             dayNum(others[k + 1].local_date) - dayNum(others[k].local_date) === 1) k++;
      if (k - j >= 2) { tokens.push({ text: md(others[j].local_date) + "\u2013" + md(others[k].local_date) }); j = k; continue; }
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
        if (i) text.appendChild(document.createTextNode(" \u00b7 "));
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
