(function () {
  "use strict";
  // Event text comes from scraped pages and is untrusted: all DOM is built with createElement/textContent,
  // and href is only ever set for http(s) URLs. Keep this file ASCII-only (use \u escapes).

  var API = "api/feed-data";
  var MAIN_BOROUGHS = ["Manhattan", "Brooklyn", "unknown"]; // unknown = borough not listed
  var ALL_BOROUGHS = ["Manhattan", "Brooklyn", "Queens", "Bronx", "Staten Island", "unknown"];
  var WHEN = [
    { id: "today", label: "Today" },
    { id: "tonight", label: "Tonight" },
    { id: "weekend", label: "Weekend" },
    { id: "week", label: "Week" },
    { id: "custom", label: "Dates" }
  ];
  var EVENING = 17 * 60; // "tonight" and Friday-of-the-weekend start at 5 pm

  var $ = function (id) { return document.getElementById(id); };
  var PRICES = ["free", "20", "50"];
  var YMD = /^\d{4}-\d{2}-\d{2}$/; // defined before loadFilters() runs below, which needs it
  function priceLabel(v) { return v === "free" ? "Free" : v ? "Under $" + v : ""; }
  function viewFromHash() { var h = location.hash.slice(1); return h === "map" || h === "saved" || h === "swipe" ? h : "list"; }
  var state = { when: "week", from: "", to: "", price: "", more: false, cats: [], view: viewFromHash(),
    exclude: loadExclude(), near: null, mi: 0, pick: false, base: loadBase(), today: nyToday() };
  loadFilters();
  var data = null;        // last successful response
  var seq = 0;            // guards against out-of-order responses
  var timer = null;

  // ---------- storage (best effort: storage can be blocked) ----------
  function loadExclude() {
    try {
      var v = JSON.parse(localStorage.getItem("nycev.exclude") || "[]");
      return Array.isArray(v) ? v.filter(function (x) { return typeof x === "string"; }) : [];
    } catch (_) { return []; }
  }
  function loadBase() { try { var b = localStorage.getItem("nycev.base"); return b === "light" || b === "streets" ? b : "dark"; } catch (_) { return "dark"; } }
  function saveExclude() { try { localStorage.setItem("nycev.exclude", JSON.stringify(state.exclude)); } catch (_) {} }
  function loadFilters() {
    try {
      var f = JSON.parse(localStorage.getItem("nycev.filters") || "null");
      if (!f || f.v !== 1) return;
      if (WHEN.some(function (w) { return w.id === f.when; })) state.when = f.when;
      if (state.when === "custom") {
        // a saved custom range that has already passed falls back to the week
        if (YMD.test(f.from) && YMD.test(f.to) && f.to >= state.today) { state.from = f.from < state.today ? state.today : f.from; state.to = f.to; }
        else state.when = "week";
      }
      // price: "" (any), "free" or a dollar cap; older saves stored a Free on/off
      state.price = PRICES.indexOf(f.price) !== -1 ? f.price : f.free === true ? "free" : "";
      state.more = f.more === true;
      if (Array.isArray(f.cats)) state.cats = f.cats.filter(function (c) { return typeof c === "string" && /^[a-z0-9/-]{1,80}$/.test(c); }).slice(0, 20);
      var n = f.near;
      if (n && isFinite(n.lat) && isFinite(n.lng) && typeof n.label === "string") {
        state.near = { lat: Number(n.lat), lng: Number(n.lng), label: n.label.slice(0, 120) };
        state.mi = [0, 0.5, 1, 2, 5].indexOf(Number(f.mi)) !== -1 ? Number(f.mi) : 0;
      }
    } catch (_) {}
  }
  function saveFilters() {
    // the device's own location is never stored; a searched address or dropped pin is (the user chose it)
    var near = state.near && state.near.label !== "your location" ? state.near : null;
    var f = { v: 1, when: state.when, from: state.from, to: state.to, price: state.price, more: state.more, cats: state.cats, near: near, mi: near ? state.mi : 0 };
    try { localStorage.setItem("nycev.filters", JSON.stringify(f)); } catch (_) {}
  }

  // ---------- helpers ----------
  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  }
  function span(text, cls) { return el("span", text, cls); }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function nyParts() {
    var p = {};
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
    return p;
  }
  function nyToday() { var p = nyParts(); return p.year + "-" + p.month + "-" + p.day; }
  function nyNowMinutes() { var p = nyParts(); return (+p.hour % 24) * 60 + (+p.minute); }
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
  function minutesOf(e) { if (!e.local_time) return null; var p = e.local_time.split(":"); return (+p[0]) * 60 + (+(p[1] || 0)); }
  // The one time formatter. "7 pm", "7:30 pm", "All day", "Time TBA"; short: "7p", "TBA".
  function timeText(e, short) {
    if (e.all_day) return "All day";
    if (!e.local_time) return short ? "TBA" : "Time TBA";
    var p = e.local_time.split(":"), h = +p[0], m = p[1] || "00";
    var base = (h % 12 || 12) + (m === "00" ? "" : ":" + m);
    return short ? base + (h < 12 ? "a" : "p") : base + " " + (h < 12 ? "am" : "pm");
  }
  function whenText(e) {
    var rel = relDay(e.local_date);
    return (rel ? rel + " \u00b7 " : "") + fmtDay(e.local_date, { weekday: "short", month: "short", day: "numeric" }) + " \u00b7 " + timeText(e);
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
  function isFreeEv(e) { return e.price_tier === "free" || e.price_tier === "free_rsvp" || e.price_tier === "donation"; }
  function tierOf(e) { return e.price_tier === "paid" ? "paid" : isFreeEv(e) ? "free" : "unlisted"; }
  function priceBadge(e) {
    var t = e.price_tier, label;
    if (t === "free") label = "Free";
    else if (t === "free_rsvp") label = "Free \u00b7 RSVP";
    else if (t === "donation") label = "Donation";
    else if (t === "paid") {
      var lo = e.price_min, hi = e.price_max;
      if (lo != null && hi != null && Number(hi) !== Number(lo)) label = money(lo) + "\u2013" + money(hi);
      else if (lo != null) label = money(lo);
      else if (hi != null) label = money(hi);
      else label = "Paid";
    } else label = "Price not listed";
    return el("span", label, "f-badge " + tierOf(e));
  }
  var BOROUGH_RE = /\b(ny|new york|manhattan|brooklyn|queens|bronx|staten island)\b/i;
  // The one maps-link helper: a search for the place, or directions to it.
  function mapsHref(e, directions) {
    var q = [e.venue_name, e.address, e.address ? "" : e.borough].filter(Boolean).join(", ");
    if (q && !BOROUGH_RE.test(q)) q += ", New York, NY";
    var hasPt = e.lat != null && e.lng != null;
    if (!q && !hasPt) return null;
    if (directions) return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(hasPt ? e.lat + "," + e.lng : q);
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q || e.lat + "," + e.lng);
  }
  function placeLine(e) {
    var bits = [];
    if (e.venue_name) bits.push(e.venue_name);
    else if (e.address) bits.push(e.address);
    if (e.borough && !(e.address && !e.venue_name && e.address.toLowerCase().indexOf(e.borough.toLowerCase()) !== -1)) bits.push(e.borough);
    return bits.join(" \u00b7 ");
  }
  var toastTimer = null;
  function toast(msg, action) {
    var t = clear($("toast"));
    t.appendChild(span(msg));
    if (action) {
      var b = el("button", action.label, "f-toast-btn");
      b.type = "button";
      b.addEventListener("click", function () { t.hidden = true; action.fn(); });
      t.appendChild(b);
    }
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, action ? 5000 : 2600);
  }
  function openDlg(d) { if (d.showModal) { if (!d.open) d.showModal(); } else d.setAttribute("open", ""); }
  function closeDlg(d) { if (d.close) { if (d.open) d.close(); } else d.removeAttribute("open"); }

  // ---------- categories ----------
  function catIndex(list) {
    var by = {}, kids = {};
    (list || (data && data.categories) || []).forEach(function (c) { by[c.slug] = c; });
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
    $("clear-interests").hidden = state.cats.length === 0;
    if (!data) { box.appendChild(el("span", "Loading\u2026", "f-hint")); return; }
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
      (idx.kids[parentKey] || []).filter(visible).forEach(function (c) { container.appendChild(chip(c, depth > 0)); });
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
    if (!box.firstChild) box.appendChild(el("span", "No interests to filter by for these dates.", "f-hint"));
  }
  function toggleCat(slug) {
    if (!isSelected(slug)) {
      // picking a child while its ancestor is selected narrows the selection to that child
      state.cats = state.cats.filter(function (c) { return slug.indexOf(c + "/") !== 0; });
      state.cats.push(slug);
    } else state.cats = state.cats.filter(function (c) { return c !== slug && c.indexOf(slug + "/") !== 0; });
    renderInterests();
    schedule(0);
  }

  // ---------- when / filter bar ----------
  function currentRange() {
    var t = state.today;
    if (state.when === "custom") return { from: state.from, to: state.to };
    if (state.when === "today" || state.when === "tonight") return { from: t, to: t };
    if (state.when === "weekend") {
      var dow = parseYmd(t).getDay(); // 0 Sun .. 6 Sat
      if (dow === 0) return { from: t, to: t };
      if (dow === 6) return { from: t, to: addDays(t, 1) };
      var fri = addDays(t, 5 - dow);
      return { from: fri, to: addDays(fri, 2) };
    }
    return { from: t, to: addDays(t, 6) };
  }
  // Time-of-day rules the server doesn't apply: the rest of today, from 5 pm for tonight and the weekend's Friday.
  function timeOk(e) {
    var m = minutesOf(e), loose = e.all_day || m == null;
    if (state.when === "tonight" || (state.when === "weekend" && parseYmd(e.local_date).getDay() === 5)) {
      if (!loose && m < EVENING) return false;
    }
    // drop what already finished today (an hour's grace); multi-day runs stay
    if (e.local_date === state.today && !loose && !e.ongoing && m < nyNowMinutes() - 60) return false;
    return true;
  }
  function renderWhenChips() {
    [["range-chips", ""], ["ma-range-chips", " small"]].forEach(function (cfg) {
      var box = clear($(cfg[0]));
      WHEN.forEach(function (w) {
        if (w.id === "custom" && cfg[0] === "ma-range-chips" && state.when !== "custom") return;
        var b = el("button", w.id === "custom" && state.when === "custom" ? customLabel() : w.label, "f-chip" + cfg[1]);
        b.type = "button";
        b.setAttribute("aria-pressed", state.when === w.id ? "true" : "false");
        b.addEventListener("click", function () { setWhen(w.id); });
        box.appendChild(b);
      });
    });
  }
  function customLabel() {
    if (!YMD.test(state.from) || !YMD.test(state.to)) return "Dates";
    var o = { month: "short", day: "numeric" };
    return state.from === state.to ? fmtDay(state.from, o) : fmtDay(state.from, o) + "\u2013" + fmtDay(state.to, o);
  }
  function setWhen(id) {
    // tapping the active preset again turns it off, back to the default week
    if (id === state.when && id !== "week") id = "week";
    // Dates starts as one day (today); the Date range switch adds an end date
    if (id === "custom" && id !== state.when) { state.from = state.today; state.to = state.today; rangeMode = false; }
    state.when = id;
    syncControls();
    if (id === "custom") { $("custom-range").hidden = false; }
    if (validRange()) schedule(0);
  }
  function validRange() {
    var err = $("range-error");
    if (state.when !== "custom") { err.hidden = true; return true; }
    var ok = YMD.test(state.from) && YMD.test(state.to) && state.to >= state.from;
    err.hidden = ok;
    err.textContent = ok ? "" : rangeMode ? "Pick a start date and an end date that is the same or later." : "Pick a date.";
    return ok;
  }
  function nearOn() { return !!(state.near && state.mi > 0); }
  function miText() { return state.mi === 0.5 ? "\u00bd mi" : state.mi + " mi"; }
  function nearText() { return nearOn() ? " \u00b7 within " + miText() + " of " + (state.near.label || "the chosen point") : ""; }
  function sourcesOff() {
    var srcs = (data && data.sources) || [];
    return state.exclude.filter(function (x) { return srcs.some(function (s) { return s.slug === x; }); }).length;
  }
  // Every active filter, wherever it is set.
  function filterCount() {
    return (state.when !== "week" ? 1 : 0) + (state.price ? 1 : 0) + (state.cats.length ? 1 : 0) + (state.more ? 1 : 0) +
      (sourcesOff() ? 1 : 0) + (nearOn() ? 1 : 0);
  }
  function syncControls() {
    renderWhenChips();
    $("custom-range").hidden = state.when !== "custom";
    if (state.when === "custom" && state.from !== state.to) rangeMode = true;
    $("from-input").value = state.from;
    $("to-input").value = state.to;
    $("from-input").min = $("to-input").min = state.today;
    $("to-wrap").hidden = !rangeMode;
    $("from-label").textContent = rangeMode ? "From" : "Date";
    $("range-toggle").setAttribute("aria-pressed", String(rangeMode));
    // the Free chip doubles as the price status: it names whatever price limit is on, and a tap clears it
    ["free-toggle", "ma-free"].forEach(function (id) {
      $(id).setAttribute("aria-pressed", state.price ? "true" : "false");
      $(id).textContent = priceLabel(state.price) || "Free";
    });
    Array.prototype.forEach.call(document.querySelectorAll("#prices [data-price]"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-price") === state.price ? "true" : "false");
    });
    $("boroughs-toggle").setAttribute("aria-pressed", state.more ? "true" : "false");
    $("boroughs-note").textContent = state.more ? "All five boroughs, plus events with no borough listed" : "Manhattan, Brooklyn, plus events with no borough listed";
    // the location filter set on the map is always visible (and removable) on the list too
    $("near-box").hidden = !state.near;
    if (state.near) $("near-chip").textContent = "Near " + (state.near.label || "the chosen point") + (state.mi > 0 ? " \u00b7 " + miText() : " \u00b7 any distance");
    var n = filterCount();
    [["filters-count", "filters-open"], ["ma-filters-count", "ma-filters"]].forEach(function (p) {
      var badge = $(p[0]);
      badge.hidden = n === 0; badge.textContent = n ? String(n) : "";
      $(p[1]).setAttribute("aria-label", n ? "Filters, " + n + " active" : "Filters");
    });
    syncNear();
  }
  var rangeMode = false;
  $("range-toggle").addEventListener("click", function () {
    rangeMode = !rangeMode;
    // turning the range off goes back to the start date alone
    if (!rangeMode) state.to = state.from;
    syncControls();
    if (validRange()) schedule(0);
    if (rangeMode) $("to-input").focus();
  });
  $("from-input").addEventListener("change", function (e) {
    state.from = e.target.value;
    if (!rangeMode || (state.to && state.to < state.from)) { state.to = state.from; $("to-input").value = state.to; }
    renderWhenChips();
    if (validRange()) schedule(0);
  });
  $("to-input").addEventListener("change", function (e) { state.to = e.target.value; renderWhenChips(); if (validRange()) schedule(0); });
  function setPrice(v) { state.price = v; syncControls(); schedule(0); }
  function toggleFree() { setPrice(state.price ? "" : "free"); }
  $("prices").addEventListener("click", function (e) {
    var b = e.target.closest("[data-price]");
    if (b) setPrice(b.getAttribute("data-price"));
  });
  $("free-toggle").addEventListener("click", toggleFree);
  $("ma-free").addEventListener("click", toggleFree);
  $("boroughs-toggle").addEventListener("click", function () { state.more = !state.more; syncControls(); schedule(0); });
  $("clear-interests").addEventListener("click", function () { state.cats = []; renderInterests(); schedule(0); });
  function clearNear() { state.near = null; state.mi = 0; state.pick = false; syncControls(); saveFilters(); render(); }
  $("near-chip-x").addEventListener("click", clearNear);
  $("near-chip").addEventListener("click", function () { setView("map"); });

  // wide screens: Price, Interests and Boroughs live in the left rail instead of the Filters sheet
  (function () {
    var mq = window.matchMedia("(min-width: 900px)"), rail = $("rail-more"), sbody = document.querySelector("#sheet .f-sheet-body");
    var secs = [$("sec-price"), $("sec-interests"), $("sec-boroughs")];
    function place() {
      if (mq.matches) secs.forEach(function (x, i) { (i ? rail : $("rail-price")).appendChild(x); });
      else for (var i = secs.length - 1; i >= 0; i--) sbody.insertBefore(secs[i], sbody.firstChild);
    }
    if (mq.addEventListener) mq.addEventListener("change", place); else if (mq.addListener) mq.addListener(place);
    place();
  })();

  // keep sticky day headings below the sticky filter bar
  (function () {
    var bar = $("bar");
    function setH() { document.documentElement.style.setProperty("--barh", bar.offsetHeight + "px"); }
    if (window.ResizeObserver) { var barRo = new ResizeObserver(setH); barRo.observe(bar); }
    setH();
  })();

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
  function baseUrl() { return location.pathname + location.search.replace(/([?&])e=[^&]*&?/, "$1").replace(/[?&]$/, ""); }
  function setView(v) {
    if (v === state.view) return;
    var h = v === "list" ? "" : "#" + v;
    if (state.view === "list") { try { history.pushState({ f: 1 }, "", baseUrl() + h); } catch (_) {} }
    else if (v === "list" && history.state && history.state.f) { history.back(); return; }
    else { try { history.replaceState(v === "list" ? null : { f: 1 }, "", baseUrl() + h); } catch (_) {} }
    state.view = v;
    renderView();
  }
  window.addEventListener("popstate", function () {
    var v = viewFromHash();
    if (v !== state.view) { state.view = v; renderView(); }
    syncDetailToUrl();
  });
  function renderView() {
    var isMap = state.view === "map", isSaved = state.view === "saved", isSwipe = state.view === "swipe";
    document.documentElement.setAttribute("data-view", state.view);
    if (isMap && dlg && dlg.open && !isModal(dlg)) closeDetail(false);
    $("tab-swipe").setAttribute("aria-selected", String(isSwipe));
    $("tab-list").setAttribute("aria-selected", String(state.view === "list"));
    $("tab-map").setAttribute("aria-selected", String(isMap));
    $("tab-saved").setAttribute("aria-selected", String(isSaved));
    var was = !$("mapapp").hidden, wasSaved = !$("savedview").hidden;
    $("mapapp").hidden = !isMap;
    $("bar").hidden = isSaved; $("feed").hidden = isSaved || isSwipe; $("savedview").hidden = !isSaved; $("swipeview").hidden = !isSwipe;
    document.documentElement.classList.toggle("f-noscroll", isMap);
    var pg = document.querySelector(".feed-page"); if (pg) pg.inert = isMap;
    if (isMap && !was) setTimeout(function () { $("ma-back").focus(); }, 0);
    if (!isMap && was) setTimeout(function () { $("tab-map").focus(); }, 0);
    if (isMap) { if (data) renderMap(); else $("map-note").textContent = "Loading events\u2026"; }
    if (isSaved) { renderSaved(); if (!wasSaved) window.scrollTo(0, 0); }
    if (isSwipe) renderSwipe();
  }
  $("tab-list").addEventListener("click", function () { setView("list"); });
  $("tab-map").addEventListener("click", function () { setView("map"); });
  $("tab-saved").addEventListener("click", function () { setView("saved"); });
  $("tab-swipe").addEventListener("click", function () { setView("swipe"); });
  $("ma-back").addEventListener("click", function () { setView("list"); });
  document.addEventListener("keydown", function (e) {
    if (state.view === "swipe" && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !document.querySelector("dialog[open]") &&
        !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || "") && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault(); swipeAction(e.key === "ArrowRight" ? "save" : "skip"); return;
    }
    if (e.key !== "Escape" || state.view !== "map" || document.querySelector("dialog[open]")) return;
    if (selKey) setSelected(null); else setView("list");
  });

  // ---------- map app: full-screen map, anchored mini cards, a sheet that follows the viewport ----------
  function miles(a, b) {
    var R = 3958.8, r = Math.PI / 180;
    var dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // Events after the client-side rules (time of day, distance).
  function visible() {
    var events = ((data && data.events) || []).filter(function (e) { return timeOk(e) && !isHidden(e); });
    if (!nearOn()) return events;
    return events.filter(function (e) {
      return e.lat != null && e.lng != null && miles(state.near, { lat: Number(e.lat), lng: Number(e.lng) }) <= state.mi;
    });
  }
  var noteLock = 0; // a status message (location, search) stays up briefly before the coverage note returns
  function mapNote(msg) { $("map-note").textContent = msg; noteLock = Date.now() + 5000; }
  function isMobile() { return window.matchMedia("(max-width: 899px)").matches; }
  function setNear(pt, defaultMi) {
    state.near = pt; state.pick = false;
    if (!state.mi && defaultMi) state.mi = defaultMi;
    syncControls(); saveFilters(); render();
  }
  function syncNear() {
    $("near-radius").hidden = !state.near;
    Array.prototype.forEach.call($("near-radius").querySelectorAll("button[data-mi]"), function (b) {
      b.setAttribute("aria-pressed", String(Number(b.getAttribute("data-mi")) === state.mi));
    });
    $("near-here").setAttribute("aria-pressed", state.near && state.near.label === "your location" ? "true" : "false");
    Array.prototype.forEach.call($("basemaps").querySelectorAll("button"), function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-base") === state.base));
    });
  }
  Array.prototype.forEach.call($("near-radius").querySelectorAll("button[data-mi]"), function (b) {
    b.addEventListener("click", function () { state.mi = Number(b.getAttribute("data-mi")); syncControls(); saveFilters(); render(); });
  });
  $("near-clear").addEventListener("click", clearNear);
  $("near-here").addEventListener("click", function () {
    if (!navigator.geolocation) { mapNote("Your browser can't share its location."); return; }
    $("map-note").textContent = "Finding your location\u2026";
    navigator.geolocation.getCurrentPosition(function (pos) {
      setNear({ lat: pos.coords.latitude, lng: pos.coords.longitude, label: "your location" }, 1);
    }, function () {
      mapNote("Couldn't get your location. Search an address or drop a pin instead.");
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
        setNear({ lat: c[1], lng: c[0], label: (f.properties && (f.properties.label || f.properties.name)) || q }, 1);
      })
      .catch(function () { mapNote("Couldn't find that address. Try a street address in NYC."); });
  });

  // ---------- basemaps: Esri's muted gray canvas (dark is the default; labels are a second layer) or plain OpenStreetMap ----------
  var ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/{name}/MapServer/tile/{z}/{y}/{x}";
  var ESRI_OPTS = { maxZoom: 19, maxNativeZoom: 16 };
  var BASES = {
    dark: { url: ESRI.replace("{name}", "World_Dark_Gray_Base"), ref: ESRI.replace("{name}", "World_Dark_Gray_Reference"), opts: ESRI_OPTS },
    light: { url: ESRI.replace("{name}", "World_Light_Gray_Base"), ref: ESRI.replace("{name}", "World_Light_Gray_Reference"), opts: ESRI_OPTS },
    streets: { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", opts: { maxZoom: 19 } }
  };
  function baseLayer(L) {
    var b = BASES[state.base], t = L.tileLayer(b.url, b.opts);
    // place names stay quiet: only from neighbourhood zoom, and dimmed so the pins lead
    return b.ref ? L.layerGroup([t, L.tileLayer(b.ref, { maxZoom: 19, maxNativeZoom: 16, minZoom: 13, opacity: 0.55 })]) : t;
  }
  function syncAttr() {
    $("ma-attr").innerHTML = state.base === "streets"
      ? '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
      : 'Basemap &copy; Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
    document.documentElement.setAttribute("data-mapbase", state.base);
  }
  var tiles = null, tilesBase = null, nearLayer = null;
  function applyBase(L) {
    if (!map || tilesBase === state.base) return;
    if (tiles) map.removeLayer(tiles);
    tiles = baseLayer(L).addTo(map);
    tilesBase = state.base;
    syncAttr();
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
  // free / paid / unlisted when every date at the place agrees, otherwise "mix"
  function placeKind(g) { var t = tierOf(g.ev[0]); return g.ev.every(function (e) { return tierOf(e) === t; }) ? t : "mix"; }
  function pinLabel(g) { return g.ev.length > 1 ? String(g.ev.length) : timeText(g.ev[0], true); }
  function pinIcon(L, g, on) {
    // a dot coloured by price, centred on the place; a place with several dates shows how many,
    // and the selected place grows a label with its time or count
    var n = g.ev.length;
    return L.divIcon({
      className: "f-pinwrap",
      html: '<div class="f-mpin ' + placeKind(g) + (n > 1 ? " multi" : "") + (on ? " on" : "") + '">' + (n > 1 ? n : "") +
        (on ? '<span class="f-mpin-lbl">' + esc(n > 1 ? shortName(g.ev[0].venue_name) || pinLabel(g) : pinLabel(g)) + "</span>" : "") + "</div>",
      iconSize: [0, 0], iconAnchor: [0, 0], tooltipAnchor: [0, -12]
    });
  }
  function shortName(v) { v = String(v || "").trim(); return v.length > 28 ? v.slice(0, 27) + "\u2026" : v; }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function clusterIcon(L, c) {
    // a white disc sized by event count; the green arc around it is the share that is free
    var n = 0, free = 0;
    c.getAllChildMarkers().forEach(function (m) { n += m.options.evCount || 1; free += m.options.freeCount || 0; });
    var size = Math.round(Math.min(50, 28 + 4.5 * Math.log2(n))), pct = Math.round(100 * free / n);
    return L.divIcon({ className: "", iconSize: [size, size],
      html: '<div class="f-cluster" style="width:' + size + "px;height:" + size + "px;--free:" + pct + '%"><span>' + n + "</span></div>" });
  }
  function detailLink(e, text, cls) {
    var a = el("a", text, cls);
    a.href = "?e=" + encodeURIComponent(e.id);
    a.setAttribute("data-id", e.id);
    a.addEventListener("click", function (ev) {
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button > 0) return; // let new-tab clicks through
      ev.preventDefault();
      openDetail(e, true);
    });
    return a;
  }
  function placeSub(g) {
    var f = g.ev[0];
    return f.address ? f.address + (f.borough ? " \u00b7 " + f.borough : "") : (f.borough || "");
  }
  function tipBody(g) {
    var box = el("div", null, "f-tipc");
    box.appendChild(el("strong", g.ev[0].venue_name || "Event location"));
    g.ev.slice(0, 2).forEach(function (e) {
      box.appendChild(el("span", fmtDay(e.local_date, { weekday: "short" }) + " " + timeText(e) + " \u00b7 " + e.title));
    });
    if (g.ev.length > 2) box.appendChild(el("span", "+" + (g.ev.length - 2) + " more \u00b7 click to see all", "more"));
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
        btn("Show all places", "\u2922", function () { fitAll(false); });
        btn("Drop a pin to search around", "\u2316", function (a) {
          state.pick = !state.pick;
          a.classList.toggle("on", state.pick);
          map.getContainer().style.cursor = state.pick ? "crosshair" : "";
          $("map-note").textContent = state.pick ? "Tap the map to set the center." : "";
        });
        btn("Change map style", "\u25d0", function () { setBase(state.base === "dark" ? "light" : state.base === "light" ? "streets" : "dark"); });
        return box;
      }
    });
    new C().addTo(map);
  }
  // core: fit the middle 90% of places, so a few far-off events don't zoom the whole city out
  function fitAll(core) {
    var L = window.L; if (!L || !map) return;
    var padTL = [40, isMobile() ? 120 : 40], padBR = [40, isMobile() ? 170 : 40];
    if (nearOn() && nearLayer) {
      var bb = null;
      nearLayer.eachLayer(function (l) { if (l.getBounds) bb = l.getBounds(); });
      if (bb) { map.fitBounds(bb, { paddingTopLeft: padTL, paddingBottomRight: padBR }); return; }
    }
    var pts = Object.keys(groupsByKey).map(function (k) { return [groupsByKey[k].lat, groupsByKey[k].lng]; });
    if (state.near && (!pts.length || !nearOn())) map.setView([state.near.lat, state.near.lng], 14);
    else if (pts.length) {
      if (core && pts.length >= 10) {
        var num = function (a, b) { return a - b; };
        var la = pts.map(function (p) { return p[0]; }).sort(num), lo = pts.map(function (p) { return p[1]; }).sort(num);
        var i = Math.floor(pts.length * 0.05), j = Math.ceil(pts.length * 0.95) - 1;
        pts = [[la[i], lo[i]], [la[j], lo[j]]];
      }
      map.fitBounds(pts, { paddingTopLeft: padTL, paddingBottomRight: padBR, maxZoom: 15 });
    }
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
        cluster.zoomToShowLayer(m, function () { map.setView([g.lat, g.lng], Math.max(map.getZoom(), 16), { animate: true }); });
      }
      // a chosen place opens in the sheet (half height on phones) instead of a popup over the map
      if (isMobile()) {
        if ($("ma-sheet").getAttribute("data-snap") !== "half") setSnap("half");
        // keep the chosen tag in the strip of map left above the sheet
        setTimeout(function () {
          var gk = groupsByKey[key]; if (!gk || selKey !== key) return;
          var pt = map.latLngToContainerPoint([gk.lat, gk.lng]), want = Math.max(150, (map.getSize().y - $("ma-sheet").offsetHeight) * 0.55);
          if (Math.abs(pt.y - want) > 40 || pt.x < 30 || pt.x > map.getSize().x - 30) map.panBy([pt.x - map.getSize().x / 2, pt.y - want], { animate: true });
        }, opts.focus ? 700 : 300);
      }
    }
    updatePanel(!!key);
  }
  function hoverPin(key, on) {
    var m = markers[key]; if (!m || !m._icon) return;
    var d = m._icon.firstChild; if (d) d.classList.toggle("hover", on);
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
    function end() {
      if (!dragging) return;
      dragging = false;
      sheetEl.classList.remove("drag");
      var hs = heights(), cur = sheetEl.offsetHeight, idx = 0;
      if (moved < 6) idx = (SNAPS.indexOf(sheetEl.getAttribute("data-snap")) + 1) % 3; // a tap cycles through the sizes
      else { var best = 1e9; hs.forEach(function (h, i) { if (Math.abs(h - cur) < best) { best = Math.abs(h - cur); idx = i; } }); }
      setSnap(SNAPS[idx]);
    }
    grab.addEventListener("pointerup", end);
    grab.addEventListener("pointercancel", end);
    grab.addEventListener("click", function (e) { if (e.detail === 0) setSnap(SNAPS[(SNAPS.indexOf(sheetEl.getAttribute("data-snap")) + 1) % 3]); }); // keyboard
  })();

  function groupDistance(g) { return state.near ? miles(state.near, { lat: g.lat, lng: g.lng }) : null; }
  function placeHeadText(g, box) {
    box.appendChild(el("span", g.ev[0].venue_name || "Event location", "nm"));
    var sub = placeSub(g);
    if (g.d != null) sub = (g.d < 0.1 ? "<0.1" : g.d.toFixed(1)) + " mi" + (sub ? " \u00b7 " + sub : "");
    if (sub) box.appendChild(el("span", sub, "ad"));
  }
  function placeCards(g, limit) {
    var evs = el("ul", null, "f-place-evs");
    var show = limit && g.ev.length > limit + 1 ? g.ev.slice(0, limit) : g.ev;
    show.forEach(function (e) { var li = el("li"); li.appendChild(card({ title: e.title, occ: [e] }, true)); evs.appendChild(li); });
    if (show.length < g.ev.length) {
      var li = el("li");
      var mb = el("button", "+" + (g.ev.length - show.length) + " more at this place", "f-link");
      mb.type = "button"; mb.addEventListener("click", function () { setSelected(g.key); });
      li.appendChild(mb); evs.appendChild(li);
    }
    return evs;
  }
  function updatePanel(toTop) {
    if (!map) return;
    var head = clear($("panel-head")), ul = $("panel-list"), keep = ul.scrollTop;
    clear(ul);
    var sel = selKey && groupsByKey[selKey];
    if (sel) {
      // one place: its name, distance, directions and every date there
      sel.d = groupDistance(sel);
      var back = el("button", "\u2190 All places", "f-link f-back");
      back.type = "button"; back.addEventListener("click", function () { setSelected(null); });
      head.appendChild(back);
      head.appendChild(document.createTextNode(" \u00b7 " + sel.ev.length + (sel.ev.length === 1 ? " event" : " events") + " here"));
      var li = el("li", null, "f-place on");
      li.setAttribute("data-key", sel.key);
      var top = el("div", null, "f-place-head");
      var dot = el("span", null, "f-dot " + placeKind(sel)); dot.setAttribute("aria-hidden", "true");
      top.appendChild(dot);
      var txt = el("span", null, "tx"); placeHeadText(sel, txt); top.appendChild(txt);
      var dh = mapsHref(sel.ev[0], true);
      if (dh) { var da = el("a", "Directions", "f-btn small"); safeHref(da, dh); top.appendChild(da); }
      li.appendChild(top);
      li.appendChild(placeCards(sel, 0));
      ul.appendChild(li);
      ul.scrollTop = toTop ? 0 : keep;
      return;
    }
    var b = map.getBounds();
    var inView = Object.keys(groupsByKey).map(function (k) { return groupsByKey[k]; }).filter(function (g) { return b.contains([g.lat, g.lng]); });
    inView.forEach(function (g) { g.d = groupDistance(g); });
    inView.sort(function (x, y) {
      if (x.d != null && y.d != null && x.d !== y.d) return x.d - y.d;
      return x.ev[0].local_date < y.ev[0].local_date ? -1 : x.ev[0].local_date > y.ev[0].local_date ? 1 : 0;
    });
    var dates = 0; inView.forEach(function (g) { dates += g.ev.length; });
    head.appendChild(el("strong", dates + (dates === 1 ? " event" : " events")));
    head.appendChild(document.createTextNode(" at " + inView.length + (inView.length === 1 ? " place" : " places") + " in view"));
    if (!inView.length) {
      ul.appendChild(el("li", "Nothing in this part of the map. Zoom out or drag around.", "f-panel-empty"));
      return;
    }
    inView.forEach(function (g) {
      var li = el("li", null, "f-place");
      li.setAttribute("data-key", g.key);
      var top = el("button", null, "f-place-head");
      top.type = "button";
      top.setAttribute("aria-label", "Show " + (g.ev[0].venue_name || "this place") + " on the map");
      var dot = el("span", null, "f-dot " + placeKind(g)); dot.setAttribute("aria-hidden", "true");
      top.appendChild(dot);
      var txt = el("span", null, "tx"); placeHeadText(g, txt); top.appendChild(txt);
      top.addEventListener("click", function () { setSelected(g.key, { focus: true }); });
      li.addEventListener("mouseenter", function () { hoverPin(g.key, true); });
      li.addEventListener("mouseleave", function () { hoverPin(g.key, false); });
      li.appendChild(top);
      li.appendChild(placeCards(g, 2));
      ul.appendChild(li);
    });
    ul.scrollTop = keep; // a rebuild after panning must not jump the list
  }

  function renderMap() {
    var events = visible();
    var all = ((data && data.events) || []).filter(timeOk);
    var located = events.filter(function (e) { return e.lat != null && e.lng != null; });
    var unlocated = events.length - located.length;
    var bits = [];
    if (nearOn()) bits.push("Within " + miText() + " of " + (state.near.label || "the point"));
    if (!nearOn() && unlocated) bits.push(unlocated + " without a known location are only in the list");
    if (nearOn() && all.length > events.length) bits.push((all.length - events.length) + " outside the radius or without a location");
    if (!state.pick && Date.now() > noteLock) $("map-note").textContent = bits.join(" \u00b7 ");
    loadLeaflet().then(function (L) {
      if (state.view !== "map") return;
      if (!map) {
        map = L.map("map", { maxZoom: 19, zoomControl: false, attributionControl: false, scrollWheelZoom: true }).setView([40.73, -73.95], 11);
        cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 56, spiderfyOnMaxZoom: true, iconCreateFunction: function (c) { return clusterIcon(L, c); } });
        map.addLayer(cluster);
        nearLayer = L.layerGroup().addTo(map);
        map.on("click", function (ev) {
          if (state.pick) setNear({ lat: ev.latlng.lat, lng: ev.latlng.lng, label: "the dropped pin" }, 1);
          else if (selKey) setSelected(null);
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
      order.forEach(function (k) {
        var g = groupsByKey[k], n = g.ev.length;
        var m = L.marker([g.lat, g.lng], { icon: pinIcon(L, g, k === selKey), evCount: n, freeCount: g.ev.filter(isFreeEv).length, keyboard: true, riseOnHover: true });
        m.on("add", function () {
          var node = m.getElement();
          if (node) node.setAttribute("aria-label", (g.ev[0].venue_name || "Event location") + ", " + n + (n === 1 ? " event" : " events"));
        });
        if (canHover) m.bindTooltip(function () { return tipBody(g); }, { direction: "top", offset: [0, 0], opacity: 1, className: "f-tip" });
        m.on("click", function () { m.closeTooltip(); setSelected(selKey === k ? null : k); });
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
      if (sig !== lastSig) { lastSig = sig; fitAll(true); }
      updatePanel(false);
    }).catch(function (err) {
      if (window.console) console.error(err);
      $("map-note").textContent = (err && err.message) || "The map could not be loaded.";
    });
  }

  // ---------- filters sheet (interests, boroughs, map style, sources) ----------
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
      lab.appendChild(span(String(s.count), "n"));
      li.appendChild(lab);
      list.appendChild(li);
      if (focused === s.slug) cb.focus(); // keep keyboard focus when the list is rebuilt after a toggle
    });
    renderHiddenList();
    var off = sourcesOff();
    $("src-off").textContent = off ? off + " hidden" : "";
    var n = visible().length;
    $("sheet-done").textContent = data ? "Show " + n + (n === 1 ? " event" : " events") : "Show events";
  }
  function openSheet() { openDlg(sheet); }
  $("filters-open").addEventListener("click", openSheet);
  $("ma-filters").addEventListener("click", openSheet);
  $("sheet-close").addEventListener("click", function () { closeDlg(sheet); });
  $("sheet-done").addEventListener("click", function () { closeDlg(sheet); });
  // a click on the dimmed backdrop (the dialog element itself, outside the panel) closes it
  sheet.addEventListener("click", function (e) { if (e.target === sheet) closeDlg(sheet); });
  $("src-all").addEventListener("click", function () { setExclude([]); });
  $("src-none").addEventListener("click", function () { setExclude(((data && data.sources) || []).map(function (s) { return s.slug; })); });
  $("sheet-reset").addEventListener("click", function () {
    state.cats = []; state.more = false; state.price = ""; state.when = "week"; state.near = null; state.mi = 0;
    state.exclude = []; saveExclude();
    syncControls(); renderInterests(); renderSources(); schedule(0);
  });

  // ---------- event detail (?e=<id>): a full-height sheet on phones, a side panel on desktop ----------
  var dlg = $("detail"), detailId = null, detailPushed = false, dmap = null;
  function seriesDates(e) {
    // the dates of this event's series that the current response holds
    if (!e.series_id || !data) return [];
    return data.events.filter(function (x) { return x.series_id === e.series_id; });
  }
  function openDetail(e, push, dates) {
    detailId = e.id;
    if (push) {
      var url = "?e=" + encodeURIComponent(e.id) + location.hash;
      try {
        // the side pane swaps events in place, so Back still closes it in one step
        if (dlg.open && detailPushed && history.state && history.state.d) history.replaceState({ d: e.id, f: history.state.f }, "", url);
        else { history.pushState({ d: e.id, f: history.state && history.state.f }, "", url); detailPushed = true; }
      } catch (_) {}
    }
    renderDetail(e, dates || seriesDates(e));
    if (paned()) { if (!dlg.open) dlg.show(); }
    else openDlg(dlg);
    $("d-body").scrollTop = 0;
    markCurrent();
  }
  function closeDetail(fromHistory) {
    if (!fromHistory && detailPushed && history.state && history.state.d) { detailPushed = false; history.back(); return; } // a second call before popstate must not go back twice
    if (!fromHistory) { try { history.replaceState(history.state && history.state.f ? { f: 1 } : null, "", baseUrl() + location.hash); } catch (_) {} }
    var back = dlg.open && !isModal(dlg) && detailId && document.querySelector('.feed-page [data-id="' + detailId + '"]');
    detailId = null; detailPushed = false;
    closeDlg(dlg);
    markCurrent();
    if (back && document.activeElement && (document.activeElement === document.body || dlg.contains(document.activeElement))) back.focus({ preventScroll: true });
  }
  $("d-close").addEventListener("click", function () { closeDetail(false); });
  // wide screens: the detail is a side pane next to the list instead of a modal sheet
  var wide = window.matchMedia("(min-width: 1100px)");
  function isModal(d) { try { return d.matches(":modal"); } catch (_) { return true; } }
  function paned() { return wide.matches && state.view !== "map"; }
  function markCurrent() {
    var on = dlg.open && !isModal(dlg) ? detailId : null;
    Array.prototype.forEach.call(document.querySelectorAll(".feed-page [data-id]"), function (a) {
      if (a.getAttribute("data-id") === on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
    });
  }
  function onWide() {
    if (!dlg.open) return;
    var want = paned();
    if (want === !isModal(dlg)) return;
    dlg.close();
    if (want) dlg.show(); else dlg.showModal();
    markCurrent();
  }
  if (wide.addEventListener) wide.addEventListener("change", onWide); else if (wide.addListener) wide.addListener(onWide);
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && dlg.open && !isModal(dlg) && !document.querySelector("dialog[open]:modal")) { ev.preventDefault(); closeDetail(false); }
  });
  dlg.addEventListener("cancel", function (ev) { ev.preventDefault(); closeDetail(false); });
  dlg.addEventListener("click", function (ev) { if (ev.target === dlg) closeDetail(false); });
  function urlEventId() { var m = /[?&]e=([^&#]+)/.exec(location.search); return m ? decodeURIComponent(m[1]) : null; }
  function syncDetailToUrl() {
    var id = urlEventId();
    if (!id) { if (dlg.open) closeDetail(true); return; }
    if (dlg.open && id === detailId) return;
    var hit = data && data.events.filter(function (x) { return x.id === id; })[0];
    if (hit) openDetail(hit, false);
    else fetchDetail(id);
  }
  function fetchDetail(id) {
    detailId = id;
    var body = clear($("d-body")); clear($("d-foot"));
    $("d-kicker").textContent = "";
    body.appendChild(el("div", null, "f-skel"));
    openDlg(dlg);
    fetch(API + "?id=" + encodeURIComponent(id), { headers: { Accept: "application/json" } })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (detailId !== id) return;
        if (!j || !j.ok || !j.event) return detailGone();
        if (j.categories && (!data || !data.categories)) detailCats = j.categories;
        var dates = (j.dates || []).map(function (d) { return Object.assign({}, j.event, d); });
        renderDetail(j.event, dates);
      })
      .catch(function () { if (detailId === id) detailGone("Couldn\u2019t load this event. Check your connection and try again."); });
  }
  var detailCats = null;
  function detailGone(msg) {
    var body = clear($("d-body")); clear($("d-foot"));
    $("d-kicker").textContent = "";
    body.appendChild(el("h2", "This event is no longer listed", "f-d-title"));
    body.appendChild(el("p", msg || "It may have ended, been cancelled, or been removed by its source.", "f-d-text"));
  }
  function catLabels(e) {
    var by = catIndex(data && data.categories ? null : detailCats).by, seen = {}, out = [];
    (e.cats || []).forEach(function (s) {
      var c = by[s], t = c ? c.label : s.split("/").pop();
      if (!seen[t]) { seen[t] = 1; out.push(t); }
    });
    return out;
  }
  function thumbSrc(url, w) {
    if (typeof url !== "string" || url.indexOf("https://") !== 0) return null;
    // Squarespace CDN URLs carry a ?format=1500w size hint; ask for a smaller rendition
    return url.replace(/^(https:\/\/images\.squarespace-cdn\.com\/[^?#]*\?(?:[^#]*&)?format=)\d+w/, "$1" + w + "w");
  }
  function imgNode(src, size, cls) {
    var box = el("div", null, cls);
    var img = document.createElement("img");
    img.alt = ""; img.loading = "lazy"; img.decoding = "async"; img.referrerPolicy = "no-referrer";
    if (size) { img.width = size; img.height = size; }
    img.addEventListener("error", function () { if (box.parentNode) box.parentNode.removeChild(box); });
    img.src = src;
    box.appendChild(img);
    return box;
  }
  function section(label, node) {
    var s = el("section", null, "f-d-sec");
    s.appendChild(el("h3", label, "f-label"));
    s.appendChild(node);
    return s;
  }
  function renderDetail(e, dates) {
    var body = clear($("d-body")), foot = clear($("d-foot"));
    dlg.className = "f-sheet f-detail t-" + tierOf(e);
    $("d-kicker").textContent = e.gone ? "No longer listed" : relDay(e.local_date) || fmtDay(e.local_date, { weekday: "long" });
    var src = thumbSrc(e.image_url, 750);
    if (src) body.appendChild(imgNode(src, 0, "f-d-img"));
    body.appendChild(el("h2", (dates.length > 1 && e.series_title) || e.title, "f-d-title")).id = "d-title";
    var top = el("div", null, "f-d-top");
    top.appendChild(el("p", whenText(e), "f-d-when"));
    top.appendChild(priceBadge(e));
    body.appendChild(top);
    var cal = el("div", null, "f-d-cal");
    cal.appendChild(span("Add to calendar", "f-label"));
    var ics = el("button", "Calendar file", "f-btn small");
    ics.type = "button";
    ics.addEventListener("click", function () { downloadIcs([e], fileName(e)); });
    cal.appendChild(ics);
    var gc = el("a", "Google Calendar \u2197", "f-btn small");
    safeHref(gc, gcalHref(e));
    cal.appendChild(gc);
    body.appendChild(cal);

    if (dates.length > 1) {
      var ul = el("ul", null, "f-d-dates");
      dates.forEach(function (o) {
        var li = el("li", null, o.id === e.id ? "on" : "");
        li.appendChild(span(fmtDay(o.local_date, { weekday: "short", month: "short", day: "numeric" }), "d"));
        li.appendChild(span(timeText(o), "t"));
        ul.appendChild(li);
      });
      body.appendChild(section(dates.length + " dates", ul));
    }

    var where = el("div", null, "f-d-where");
    var main = e.venue_name || e.address || e.borough;
    if (!main) where.appendChild(el("p", "Location not listed", "f-addr"));
    else {
      where.appendChild(el("p", main, "f-venue"));
      var sub = [];
      if (e.venue_name && e.address) sub.push(e.address);
      if (e.borough && main !== e.borough && !(e.address && e.address.toLowerCase().indexOf(e.borough.toLowerCase()) !== -1)) sub.push(e.borough);
      if (sub.length) where.appendChild(el("p", sub.join(" \u00b7 "), "f-addr"));
      var mh = mapsHref(e, false);
      if (mh) { var ma = el("a", "Open in Maps \u2197", "f-map"); safeHref(ma, mh); where.appendChild(ma); }
    }
    if (e.lat != null && e.lng != null) { var mm = el("div", null, "f-d-map"); mm.id = "d-map"; mm.setAttribute("aria-hidden", "true"); where.appendChild(mm); }
    body.appendChild(section("Where", where));

    if (e.summary) body.appendChild(section("About", el("p", e.summary, "f-d-text")));
    var cats = catLabels(e);
    if (cats.length) {
      var tags = el("ul", null, "f-tags");
      cats.forEach(function (l) { tags.appendChild(el("li", l, "f-chipx f-cat")); });
      body.appendChild(section("Interests", tags));
    }
    var via = el("p", null, "f-d-via");
    via.appendChild(document.createTextNode("via " + (e.source_name || "the source")));
    if (e.link_external) via.appendChild(el("span", " \u00b7 the link leaves the source\u2019s own site (" + (e.link_host || "another site") + ")", "f-ext"));
    body.appendChild(via);
    var hb = el("button", isHidden(e) ? "Show this event again" : "Not interested? Hide it", "f-link f-d-hide");
    hb.type = "button";
    hb.addEventListener("click", function () { setHidden(e, !isHidden(e)); });
    body.appendChild(hb);

    var go = el("a", "View on " + (e.link_host || e.source_name || "the source") + " \u2197", "f-go");
    if (safeHref(go, e.url)) { go.setAttribute("aria-label", "View this event on " + (e.link_host || e.source_name || "the source") + " (opens a new tab)"); foot.appendChild(go); }
    foot.appendChild(saveButton(e, true));
    var share = el("button", "Share", "f-btn");
    share.type = "button";
    share.addEventListener("click", function () { shareEvent(e); });
    foot.appendChild(share);
    var dh = mapsHref(e, true);
    if (dh) { var da = el("a", "Directions", "f-btn"); safeHref(da, dh); foot.appendChild(da); }
    drawDetailMap(e);
  }
  function drawDetailMap(e) {
    if (dmap) { dmap.remove(); dmap = null; }
    if (e.lat == null || e.lng == null) return;
    loadLeaflet().then(function (L) {
      var box = $("d-map");
      if (!box || detailId !== e.id) return;
      var pt = [Number(e.lat), Number(e.lng)];
      dmap = L.map(box, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false }).setView(pt, 15);
      baseLayer(L).addTo(dmap);
      L.marker(pt, { interactive: false, keyboard: false, icon: L.divIcon({ className: "f-pinwrap", html: '<div class="f-pill ' + tierOf(e).replace("unlisted", "mix") + '">' + timeText(e, true) + "</div>", iconSize: [0, 0], iconAnchor: [0, 0] }) }).addTo(dmap);
    }).catch(function () { var b = $("d-map"); if (b) b.hidden = true; });
  }
  function shareEvent(e) {
    var url = location.origin + location.pathname + "?e=" + encodeURIComponent(e.id);
    if (navigator.share) {
      navigator.share({ title: e.title, text: whenText(e), url: url }).catch(function () {});
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { toast("Link copied"); }, function () { toast(url); });
    } else toast(url);
  }

  // ---------- saved events (this device only) ----------
  // nycev.saved = { v:1, items: { [id]: { savedAt, snap } } }; the snapshot keeps a save readable after a rescrape or removal
  var SNAP_KEYS = ["id", "title", "series_title", "summary", "local_date", "local_time", "all_day", "venue_name", "address", "borough", "price_tier",
    "price_min", "price_max", "url", "link_host", "link_external", "lat", "lng", "image_url", "series_id", "source_name", "cats", "ongoing"];
  var saved = loadSaved(), goneIds = {}, checkedIds = {};
  function loadSaved() {
    try {
      var v = JSON.parse(localStorage.getItem("nycev.saved") || "null");
      if (v && v.v === 1 && v.items && typeof v.items === "object") return v;
    } catch (_) {}
    return { v: 1, items: {} };
  }
  function storeSaved() { try { localStorage.setItem("nycev.saved", JSON.stringify(saved)); } catch (_) {} }
  function snapOf(e) { var o = {}; SNAP_KEYS.forEach(function (k) { if (e[k] !== undefined) o[k] = e[k]; }); return o; }
  function isSaved(id) { return Object.prototype.hasOwnProperty.call(saved.items, id); }
  function refreshSnapshots() {
    var changed = false;
    ((data && data.events) || []).forEach(function (e) {
      // keep the first (earliest) date of a saved event; a multi-day run's date is clamped to the range start
      if (isSaved(e.id) && !e.ongoing) { saved.items[e.id].snap = snapOf(e); delete goneIds[e.id]; changed = true; }
    });
    if (changed) storeSaved();
  }
  var BOOKMARK = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 3.5h12v17l-6-4.2-6 4.2z" stroke-width="2.2" stroke-linejoin="round"/></svg>';
  function saveButton(e, labelled) {
    var b = el("button", null, labelled ? "f-btn f-savebtn" : "f-save");
    b.type = "button";
    b.setAttribute("data-save", e.id);
    b.innerHTML = BOOKMARK; // fixed markup, no event text
    if (labelled) b.appendChild(span("", "lbl"));
    b.addEventListener("click", function (ev) { ev.preventDefault(); ev.stopPropagation(); setSaved(e, !isSaved(e.id)); });
    paintSave(b, e);
    return b;
  }
  function paintSave(b, e) {
    var on = isSaved(e.id);
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", (on ? "Saved: " : "Save ") + (e.title || "this event"));
    var l = b.querySelector(".lbl"); if (l) l.textContent = on ? "Saved" : "Save";
  }
  function setSaved(e, on, quiet) {
    if (on) saved.items[e.id] = { savedAt: new Date().toISOString(), snap: snapOf(e) };
    else delete saved.items[e.id];
    storeSaved();
    Array.prototype.forEach.call(document.querySelectorAll('[data-save="' + (window.CSS && CSS.escape ? CSS.escape(e.id) : e.id) + '"]'), function (b) { paintSave(b, e); });
    updateSavedBadge();
    if (state.view === "saved") renderSaved();
    if (state.view === "swipe") renderSwipe();
    if (!quiet) toast(on ? "Saved" : "Removed from saved", { label: "Undo", fn: function () { setSaved(e, !on, true); } });
  }
  function savedEvents() {
    return Object.keys(saved.items).map(function (id) {
      var e = Object.assign({}, saved.items[id].snap || {});
      e.id = id; e.gone = goneIds[id] === true;
      return e;
    }).filter(function (e) { return YMD.test(e.local_date || ""); }).sort(function (a, b) {
      return a.local_date < b.local_date ? -1 : a.local_date > b.local_date ? 1 : (a.local_time || "99") < (b.local_time || "99") ? -1 : 1;
    });
  }
  function upcomingSaved() { return savedEvents().filter(function (e) { return e.local_date >= state.today; }); }
  function updateSavedBadge() {
    var n = upcomingSaved().length, b = $("saved-count");
    b.hidden = n === 0; b.textContent = n ? String(n) : "";
    $("tab-saved").setAttribute("aria-label", n ? "Saved, " + n + " upcoming" : "Saved");
  }
  // Saves the current response doesn't cover are looked up once each; a missing one is shown as no longer listed.
  function checkSaved(list) {
    var inData = {};
    ((data && data.events) || []).forEach(function (e) { inData[e.id] = 1; });
    var todo = list.filter(function (e) { return !inData[e.id] && !checkedIds[e.id]; }).slice(0, 20);
    if (!todo.length) return;
    todo.forEach(function (e) { checkedIds[e.id] = 1; });
    Promise.all(todo.map(function (e) {
      return fetch(API + "?id=" + encodeURIComponent(e.id), { headers: { Accept: "application/json" } })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || !j.ok) return;
          if (!j.event) goneIds[e.id] = true;
          else if (isSaved(e.id)) { saved.items[e.id].snap = snapOf(j.event); delete goneIds[e.id]; }
        }).catch(function () {});
    })).then(function () { storeSaved(); if (state.view === "saved") renderSaved(); updateSavedBadge(); });
  }
  function renderSaved() {
    var box = clear($("saved-list"));
    var all = savedEvents();
    var up = all.filter(function (e) { return e.local_date >= state.today; });
    var past = all.filter(function (e) { return e.local_date < state.today; }).reverse();
    $("saved-ics").hidden = !up.some(function (e) { return !e.gone; });
    if (!up.length) {
      box.appendChild(stateBox("empty", "Nothing saved yet", "Tap the bookmark on any event to keep it here. Saves stay on this device.", [
        { label: "See tonight", fn: function () { state.when = "tonight"; syncControls(); schedule(0); setView("list"); } },
        { label: "Browse the week", fn: function () { if (state.when !== "week") setWhen("week"); setView("list"); } }
      ]));
    }
    var day = null, list = null;
    up.forEach(function (e) {
      if (e.local_date !== day) {
        day = e.local_date;
        var sec = el("section", null, "f-daysec");
        var h = el("h2", fmtDay(day, { weekday: "long", month: "short", day: "numeric" }), "f-day");
        var rel = relDay(day);
        if (rel) { h.appendChild(document.createTextNode(" ")); h.appendChild(span(rel, "rel")); }
        sec.appendChild(h);
        list = el("ul", null, "f-list");
        sec.appendChild(list);
        box.appendChild(sec);
      }
      list.appendChild(savedRow(e, false));
    });
    if (past.length) {
      var d = el("details", null, "f-past");
      d.appendChild(el("summary", "Past (" + past.length + ")"));
      var pl = el("ul", null, "f-list");
      past.forEach(function (e) { pl.appendChild(savedRow(e, true)); });
      d.appendChild(pl);
      box.appendChild(d);
    }
    checkSaved(up);
  }
  function savedRow(e, withDate) {
    var li = el("li", null, e.gone ? "gone" : "");
    li.appendChild(card({ title: e.title, occ: [e] }, withDate));
    if (!e.gone && e.local_date >= state.today) {
      var c = el("button", "Add to calendar", "f-link f-rowcal");
      c.type = "button";
      c.addEventListener("click", function () { downloadIcs([e], fileName(e)); });
      li.appendChild(c);
    }
    return li;
  }
  $("saved-ics").addEventListener("click", function () {
    var evs = upcomingSaved().filter(function (e) { return !e.gone; });
    if (evs.length) downloadIcs(evs, "nyc-events-saved");
  });

  // ---------- hidden events (this device only) ----------
  // nycev.hidden = { v:1, items: { [key]: { title, local_date, at } } }; key = "s:<series_id>" hides a whole series, else the event id
  var hidden = loadHidden();
  function loadHidden() {
    try {
      var v = JSON.parse(localStorage.getItem("nycev.hidden") || "null");
      if (v && v.v === 1 && v.items && typeof v.items === "object") {
        Object.keys(v.items).forEach(function (k) { var d = v.items[k].local_date; if (d && d < addDays(nyToday(), -1)) delete v.items[k]; });
        return v;
      }
    } catch (_) {}
    return { v: 1, items: {} };
  }
  function storeHidden() { try { localStorage.setItem("nycev.hidden", JSON.stringify(hidden)); } catch (_) {} }
  function hideKey(e) { return e.series_id ? "s:" + e.series_id : e.id; }
  function isHidden(e) { return !!(hidden.items[e.id] || (e.series_id && hidden.items["s:" + e.series_id])); }
  function setHidden(e, on, quiet) {
    var k = hideKey(e);
    if (on) {
      // a series is kept until its last date we know of
      var last = e.local_date;
      ((data && data.events) || []).forEach(function (x) { if (e.series_id && x.series_id === e.series_id && x.local_date > last) last = x.local_date; });
      hidden.items[k] = { title: (e.series_id && e.series_title) || e.title, local_date: last, at: Date.now() };
      if (dlg.open && detailId === e.id) closeDetail(false);
    } else { delete hidden.items[k]; delete hidden.items[e.id]; }
    storeHidden();
    if (data) render();
    if (!quiet) toast(on ? "Hidden" : "Showing it again", { label: "Undo", fn: function () { setHidden(e, !on, true); } });
  }
  function renderHiddenList() {
    var ul = clear($("hid-list")), keys = Object.keys(hidden.items);
    $("hid-count").textContent = keys.length ? String(keys.length) : "";
    $("hid-details").hidden = !keys.length;
    keys.sort(function (a, b) { return hidden.items[b].at - hidden.items[a].at; }).forEach(function (k) {
      var it = hidden.items[k], li = el("li"), row = el("div", null, "f-src-row");
      row.appendChild(span(it.title || "Event", "nm"));
      var b = el("button", "Un-hide", "f-link");
      b.type = "button";
      b.addEventListener("click", function () { delete hidden.items[k]; storeHidden(); renderHiddenList(); schedule(0); });
      row.appendChild(b);
      li.appendChild(row); ul.appendChild(li);
    });
  }

  // ---------- swipe deck: the When preset is the stack; saved, hidden and skipped-this-visit events are left out ----------
  // nycev.swipe = { v:1, seen: { [id]: { a: "skip"|"save", t } } }, trimmed to 90 days, for later "more like this"
  var skipped = {}, swiping = false;
  var signals = (function () {
    try { var v = JSON.parse(localStorage.getItem("nycev.swipe") || "null"); if (v && v.v === 1 && v.seen) return v; } catch (_) {}
    return { v: 1, seen: {} };
  })();
  function signal(id, a) {
    var cut = Date.now() - 90 * 864e5;
    signals.seen[id] = { a: a, t: Date.now() };
    Object.keys(signals.seen).forEach(function (k) { if (!(signals.seen[k].t > cut)) delete signals.seen[k]; });
    try { localStorage.setItem("nycev.swipe", JSON.stringify(signals)); } catch (_) {}
  }
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  function deckItems() {
    return groupSeries(visible()).filter(function (g) { return !skipped[g.key] && !g.occ.some(function (o) { return isSaved(o.id); }); });
  }
  function stackName() {
    return state.when === "custom" ? customLabel() : state.when === "weekend" ? "this weekend" : state.when === "week" ? "this week" : state.when;
  }
  var NEXT = { today: ["weekend", "Try this weekend"], tonight: ["weekend", "Try this weekend"], weekend: ["week", "Try the whole week"], week: ["d30", "Look 30 days out"] };
  function renderSwipe() {
    var deck = clear($("deck")), items = deckItems();
    var btns = [$("sw-skip"), $("sw-hide"), $("sw-save")];
    if (!data) { deck.appendChild(el("div", null, "f-skel f-swskel")); $("swipe-meta").textContent = "Loading events\u2026"; btns.forEach(function (b) { b.disabled = true; }); return; }
    var name = stackName();
    $("swipe-meta").textContent = items.length ? items.length + (items.length === 1 ? " event left" : " events left") + " \u00b7 " + name.charAt(0).toUpperCase() + name.slice(1) + nearText() : "";
    btns.forEach(function (b) { b.disabled = !items.length; });
    if (!items.length) {
      var acts = [], nx = NEXT[state.when];
      if (nx) acts.push({ label: nx[1], fn: function () {
        if (nx[0] === "d30") { state.from = state.today; state.to = addDays(state.today, 29); state.when = "custom"; syncControls(); schedule(0); }
        else setWhen(nx[0]);
      } });
      if (Object.keys(skipped).length) acts.push({ label: "Go over skipped ones", fn: function () { skipped = {}; renderSwipe(); } });
      acts.push({ label: "See saved", fn: function () { setView("saved"); } });
      deck.appendChild(stateBox("empty", "You\u2019re through " + name, "That\u2019s everything that matches your filters here.", acts));
      return;
    }
    if (items[1]) deck.appendChild(swipeCard(items[1], false));
    deck.appendChild(swipeCard(items[0], true));
  }
  function swipeCard(g, top) {
    var e = g.occ[0];
    var c = el("article", null, "f-swcard t-" + tierOf(e) + (top ? " top" : " next"));
    if (!top) { c.setAttribute("aria-hidden", "true"); }
    var src = thumbSrc(e.image_url, 750);
    var band = el("div", null, "f-swband");
    band.appendChild(el("span", timeText(e), "tm"));
    if (src) {
      var pic = imgNode(src, 0, "f-swimg");
      // a broken image falls back to the time band
      pic.querySelector("img").addEventListener("error", function () { if (!band.parentNode) c.insertBefore(band, c.firstChild); });
      c.appendChild(pic);
    } else c.appendChild(band);
    var b = el("div", null, "f-swbody");
    b.appendChild(el("p", whenText(e), "f-swwhen"));
    b.appendChild(el("h3", g.title, "f-swtitle"));
    var where = placeLine(e);
    if (where) b.appendChild(el("p", where, "f-cwhere"));
    var row = el("div", null, "f-crow");
    row.appendChild(priceBadge(e));
    if (g.occ.length > 1) row.appendChild(el("span", "+" + (g.occ.length - 1) + (g.occ.length === 2 ? " date" : " dates"), "f-more"));
    b.appendChild(row);
    if (e.summary) b.appendChild(el("p", e.summary, "f-swsum"));
    c.appendChild(b);
    c.appendChild(el("span", "Save", "f-stamp st-save"));
    c.appendChild(el("span", "Skip", "f-stamp st-skip"));
    if (top) {
      c.tabIndex = 0;
      c.setAttribute("aria-label", g.title + ", " + whenText(e) + ". Press Enter for details.");
      c.addEventListener("keydown", function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openDetail(e, true); } });
      dragHandlers(c, g);
    }
    return c;
  }
  function dragHandlers(c, g) {
    var x0 = 0, y0 = 0, t0 = 0, dx = 0, down = false, moved = false, raf = 0;
    function paint() {
      raf = 0;
      c.style.transform = "translate3d(" + dx + "px," + 0 + "px,0) rotate(" + (dx / 18) + "deg)";
      c.style.setProperty("--save", String(Math.max(0, Math.min(1, dx / 90))));
      c.style.setProperty("--skip", String(Math.max(0, Math.min(1, -dx / 90))));
    }
    c.addEventListener("pointerdown", function (ev) {
      if (swiping || ev.button > 0) return;
      down = true; moved = false; x0 = ev.clientX; y0 = ev.clientY; t0 = Date.now(); dx = 0;
      c.classList.add("drag");
    });
    c.addEventListener("pointermove", function (ev) {
      if (!down) return;
      var mx = ev.clientX - x0, my = ev.clientY - y0;
      if (!moved && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) { moved = true; try { c.setPointerCapture(ev.pointerId); } catch (_) {} }
      if (!moved) { if (Math.abs(my) > 10) down = false; return; } // a vertical move scrolls the page instead
      dx = mx;
      if (!raf) raf = requestAnimationFrame(paint);
    });
    function up(ev) {
      if (!down) return;
      down = false;
      c.classList.remove("drag");
      if (!moved) {
        if (ev.type === "pointerup" && Date.now() - t0 < 600) openDetail(g.occ[0], true);
        return;
      }
      var v = Math.abs(dx) / Math.max(1, Date.now() - t0);
      if (Math.abs(dx) > 100 || (Math.abs(dx) > 40 && v > 0.6)) swipeAction(dx > 0 ? "save" : "skip");
      else { dx = 0; paint(); }
    }
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
  }
  function swipeAction(kind) {
    if (swiping) return;
    var items = deckItems(), g = items[0];
    if (!g) return;
    var e = g.occ[0], c = document.querySelector("#deck .f-swcard.top");
    function done() {
      swiping = false;
      if (kind === "save") { signal(e.id, "save"); setSaved(e, true); }
      else if (kind === "skip") { signal(e.id, "skip"); skipped[g.key] = 1; renderSwipe(); }
      else setHidden(e, true);
      var nt = document.querySelector("#deck .f-swcard.top");
      if (nt && document.activeElement && document.activeElement.closest && document.activeElement.closest("#swipeview")) nt.focus({ preventScroll: true });
    }
    if (!c || reduceMotion.matches) { done(); return; }
    swiping = true;
    var dir = kind === "save" ? 1 : kind === "skip" ? -1 : 0;
    c.classList.add("out");
    c.style.transform = dir ? "translate3d(" + dir * 140 + "vw,0,0) rotate(" + dir * 22 + "deg)" : "scale(.8)";
    c.style.opacity = dir ? "1" : "0";
    setTimeout(done, 230);
  }
  $("sw-skip").addEventListener("click", function () { swipeAction("skip"); });
  $("sw-save").addEventListener("click", function () { swipeAction("save"); });
  $("sw-hide").addEventListener("click", function () { swipeAction("hide"); });

  // ---------- calendar export (.ics built in the browser, Google Calendar link) ----------
  var TZ = "America/New_York";
  var VTIMEZONE = ["BEGIN:VTIMEZONE", "TZID:" + TZ,
    "BEGIN:DAYLIGHT", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0400", "TZNAME:EDT", "DTSTART:19700308T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT",
    "BEGIN:STANDARD", "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "TZNAME:EST", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD",
    "END:VTIMEZONE"];
  function compact(ymd) { return ymd.replace(/-/g, ""); }
  // All-day (or time TBA) events are whole days; timed ones run 2 hours unless the source says otherwise.
  function evTimes(e) {
    if (e.all_day || !e.local_time) return { allDay: true, start: compact(e.local_date), end: compact(addDays(e.local_date, 1)) };
    var m = minutesOf(e), end = m + 120, endDate = e.local_date;
    if (end >= 1440) { end -= 1440; endDate = addDays(endDate, 1); }
    function hm(x) { return pad(Math.floor(x / 60)) + pad(x % 60) + "00"; }
    return { allDay: false, start: compact(e.local_date) + "T" + hm(m), end: compact(endDate) + "T" + hm(end) };
  }
  function placeText(e) { return [e.venue_name, e.address, e.borough].filter(Boolean).join(", "); }
  function icsEsc(t) { return String(t || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;"); }
  function fold(line) {
    // lines over 75 octets continue on the next line after a space; count UTF-8 bytes
    var out = [], cur = "", n = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i], b = ch.charCodeAt(0) < 128 ? 1 : ch.charCodeAt(0) < 2048 ? 2 : 3;
      if (n + b > 74) { out.push(cur); cur = " "; n = 1; }
      cur += ch; n += b;
    }
    out.push(cur);
    return out.join("\r\n");
  }
  function vevent(e, stamp) {
    var t = evTimes(e), L = ["BEGIN:VEVENT", "UID:" + e.id + "@nyc-events", "DTSTAMP:" + stamp];
    if (t.allDay) L.push("DTSTART;VALUE=DATE:" + t.start, "DTEND;VALUE=DATE:" + t.end);
    else L.push("DTSTART;TZID=" + TZ + ":" + t.start, "DTEND;TZID=" + TZ + ":" + t.end);
    L.push("SUMMARY:" + icsEsc(e.title));
    var loc = placeText(e); if (loc) L.push("LOCATION:" + icsEsc(loc));
    var desc = [e.summary, e.url].filter(Boolean).join("\n\n"); if (desc) L.push("DESCRIPTION:" + icsEsc(desc));
    if (/^https?:\/\/[^\s]+$/i.test(e.url || "")) L.push("URL:" + e.url);
    L.push("END:VEVENT");
    return L;
  }
  function icsText(evs) {
    var stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    var L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//nyc-events//saved//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"].concat(VTIMEZONE);
    evs.forEach(function (e) { L = L.concat(vevent(e, stamp)); });
    L.push("END:VCALENDAR");
    return L.map(fold).join("\r\n") + "\r\n";
  }
  function fileName(e) { return (e.title || "event").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "event"; }
  function downloadIcs(evs, name) {
    var url = URL.createObjectURL(new Blob([icsText(evs)], { type: "text/calendar;charset=utf-8" }));
    var a = document.createElement("a");
    a.href = url; a.download = name + ".ics";
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
    toast(evs.length > 1 ? evs.length + " events in the calendar file" : "Calendar file ready");
  }
  function gcalHref(e) {
    var t = evTimes(e);
    var q = "action=TEMPLATE&text=" + encodeURIComponent(e.title || "") + "&dates=" + t.start + "/" + t.end + (t.allDay ? "" : "&ctz=" + encodeURIComponent(TZ));
    var loc = placeText(e); if (loc) q += "&location=" + encodeURIComponent(loc);
    var d = [e.summary, e.url].filter(Boolean).join("\n\n"); if (d) q += "&details=" + encodeURIComponent(d.slice(0, 1500));
    return "https://calendar.google.com/calendar/render?" + q;
  }

  // ---------- fetching ----------
  function schedule(ms) { saveFilters(); clearTimeout(timer); timer = setTimeout(load, ms); }
  function query() {
    var r = currentRange();
    var q = ["from=" + encodeURIComponent(r.from), "to=" + encodeURIComponent(r.to),
      "boroughs=" + encodeURIComponent((state.more ? ALL_BOROUGHS : MAIN_BOROUGHS).join(","))];
    if (state.cats.length) q.push("cats=" + encodeURIComponent(state.cats.join(",")));
    if (state.price) q.push("price=" + encodeURIComponent(state.price));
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
    for (var i = 0; i < 5; i++) box.appendChild(el("div", null, "f-skel"));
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
    var msg = "Something went wrong fetching the listings. " + (err && err.message ? "(" + err.message + ")" : "");
    var box = clear($("results"));
    box.appendChild(stateBox("error", "Couldn\u2019t load events", msg, [{ label: "Try again", fn: function () { load(); } }]));
    if (state.view === "map") $("map-note").textContent = "Couldn\u2019t load events. " + (err && err.message ? "(" + err.message + ")" : "");
    else $("results").querySelector("button").focus();
  }
  function showEmpty() {
    var actions = [];
    if (state.near) actions.push({ label: "Clear location", fn: clearNear });
    if (state.cats.length) actions.push({ label: "Clear interests", fn: function () { state.cats = []; renderInterests(); syncControls(); schedule(0); } });
    if (state.price) actions.push({ label: "Any price", fn: function () { setPrice(""); } });
    if (sourcesOff()) actions.push({ label: "Show all sources", fn: function () { setExclude([]); syncControls(); } });
    if (!state.more) actions.push({ label: "All boroughs", fn: function () { state.more = true; syncControls(); schedule(0); } });
    if (state.when !== "week" && state.when !== "custom") actions.push({ label: "Show the whole week", fn: function () { setWhen("week"); } });
    else actions.push({ label: "Look 30 days out", fn: function () { state.from = state.today; state.to = addDays(state.today, 29); state.when = "custom"; syncControls(); schedule(0); } });
    return stateBox("empty", "Nothing matches yet", "No events for these dates and filters. Try widening them.", actions);
  }

  // ---------- rendering ----------
  function render() {
    setBusy(false);
    refreshSnapshots();
    renderUpdated();
    renderInterests();
    syncControls();
    renderSources();
    renderView();
    var events = visible();
    var groups = groupSeries(events);
    var box = clear($("results"));
    var r = currentRange();
    var o = { weekday: "short", month: "short", day: "numeric" };
    var rangeText = r.from === r.to ? fmtDay(r.from, o) : fmtDay(r.from, o) + " \u2013 " + fmtDay(r.to, o);
    if (state.when === "tonight") rangeText += ", from 5 pm";
    if (!groups.length) {
      $("summary").textContent = "0 events \u00b7 " + rangeText + nearText();
      box.appendChild(showEmpty());
      return;
    }
    $("summary").textContent = groups.length + (groups.length === 1 ? " event" : " events") + " \u00b7 " + rangeText + nearText() +
      (data.truncated ? " \u00b7 showing the first " + events.length + " dates" : "");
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
    if (data.truncated) box.appendChild(el("p", "More events match than can be shown. Narrow the dates or add filters.", "f-hint"));
    markCurrent();
    if (urlEventId() && !dlg.open) syncDetailToUrl();
  }
  function renderUpdated() {
    var srcs = (data.sources || []).filter(function (s) { return s.last_success_at; });
    var newest = srcs.map(function (s) { return new Date(s.last_success_at).getTime(); }).filter(function (t) { return !isNaN(t); })
      .sort(function (a, b) { return b - a; })[0];
    $("updated").textContent = newest ? "Updated " + ago(newest) : "";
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
        if (!g) { g = bySeries[e.series_id] = { key: e.series_id, title: e.series_title || e.title, occ: [] }; groups.push(g); }
        g.occ.push(e);
      } else groups.push({ key: e.id, title: e.title, occ: [e] });
    });
    // a lone date of a series is shown as an ordinary event, with its own title
    groups.forEach(function (g) { if (g.occ.length < 2) g.title = g.occ[0].title; });
    return groups;
  }

  // Compact card: hanging time, title, where, price. The whole card opens the detail sheet.
  function card(g, withDate) {
    var e = g.occ[0];
    var a = detailLink(e, null, "f-card t-" + tierOf(e));
    var tm = el("span", null, "f-ctime");
    if (withDate) tm.appendChild(el("span", relDay(e.local_date) || fmtDay(e.local_date, { weekday: "short", day: "numeric" }), "f-cday"));
    tm.appendChild(document.createTextNode(timeText(e)));
    a.appendChild(tm);
    var body = el("span", null, "f-cbody");
    var tt = el("span", null, "f-ctitle");
    tt.appendChild(span(g.title, "hl")); // .hl carries the saved highlighter
    body.appendChild(tt);
    var where = placeLine(e);
    body.appendChild(el("span", where || "Location not listed", "f-cwhere" + (where ? "" : " none")));
    var row = el("span", null, "f-crow");
    row.appendChild(priceBadge(e));
    if (g.occ.length > 1) row.appendChild(el("span", "+" + (g.occ.length - 1) + (g.occ.length === 2 ? " date" : " dates"), "f-more"));
    body.appendChild(row);
    a.appendChild(body);
    var src = null;
    for (var i = 0; i < g.occ.length && !src; i++) src = thumbSrc(g.occ[i].image_url, 300);
    if (src) a.appendChild(imgNode(src, 64, "f-cthumb"));
    if (e.gone) row.appendChild(el("span", "No longer listed", "f-gone"));
    var wrap = el("div", null, "f-cardwrap");
    wrap.appendChild(a);
    wrap.appendChild(saveButton(e, false));
    return wrap;
  }

  // ---------- init ----------
  updateSavedBadge();
  syncControls();
  renderInterests();
  if (state.view !== "list") renderView();
  if (urlEventId()) syncDetailToUrl();
  load();
})();
