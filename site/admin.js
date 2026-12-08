(function () {
  "use strict";
  // Everything below builds DOM with textContent: event titles and URLs come from scraped pages.
  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  }
  function when(iso) {
    if (!iso) return "never";
    var d = new Date(iso);
    return isNaN(d) ? String(iso) : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function rowsOf(id) {
    var tb = document.querySelector("#" + id + " tbody");
    while (tb.firstChild) tb.removeChild(tb.firstChild);
    return tb;
  }
  function cell(tr, content, cls) {
    var td = el("td", typeof content === "string" || typeof content === "number" ? content : null, cls);
    if (content && content.nodeType) td.appendChild(content);
    tr.appendChild(td);
    return td;
  }
  function safeLink(url, label) {
    if (!/^https?:\/\//i.test(url || "")) return el("span", label || url || "", "muted");
    var a = el("a", label || url);
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    return a;
  }
  function post(body) {
    return fetch("api/admin-action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }

  function render(d) {
    document.getElementById("asof").textContent = "As of " + when(d.now) + " \u00b7 " + d.byStatus.map(function (s) { return s.n + " " + s.status; }).join(" \u00b7 ") + " \u00b7 " + d.unclassified + " unclassified"
      + (d.coverage && d.coverage.pct != null ? " \u00b7 on the map: " + d.coverage.located + "/" + d.coverage.placeable + " upcoming (" + d.coverage.pct + "%)" : "");

    var st = rowsOf("sources");
    d.sources.forEach(function (s) {
      var tr = document.createElement("tr");
      cell(tr, el("span", s.name)).appendChild(el("div", s.slug, "muted"));
      var health = s.stale ? el("span", "stale", "pill bad") : s.last_success_at ? el("span", "ok", "pill ok") : el("span", "never run", "pill warn");
      var c = cell(tr, health);
      if (s.last_error) c.appendChild(el("div", s.last_error, "muted mono"));
      cell(tr, when(s.last_success_at));
      cell(tr, s.last_row_count == null ? "\u2013" : s.last_row_count);
      cell(tr, s.upcoming);
      cell(tr, Number(s.missing) > 0 ? el("span", s.missing, "pill warn") : "0");
      var b = el("button", "Ingest now"); b.dataset.slug = s.slug; b.dataset.kind = "ingest";
      cell(tr, b);
      st.appendChild(tr);
    });

    var at = rowsOf("attention");
    document.getElementById("attn-count").textContent = "(" + d.attention.length + ")";
    if (!d.attention.length) { var e = document.createElement("tr"); cell(e, "Nothing needs review.", "muted"); at.appendChild(e); }
    d.attention.forEach(function (ev) {
      var tr = document.createElement("tr");
      cell(tr, ev.title);
      cell(tr, ev.local_date + (ev.local_time ? " " + ev.local_time : ""));
      cell(tr, ev.price_tier);
      var lc = cell(tr, safeLink(ev.url, ev.link_host || "link"));
      if (ev.link_external) lc.appendChild(el("span", " external", "pill warn"));
      var act = document.createElement("td");
      ["approve", "reject"].forEach(function (dec) {
        var b = el("button", dec === "approve" ? "Approve" : "Reject", dec);
        b.dataset.id = ev.id; b.dataset.decision = dec;
        act.appendChild(b); act.appendChild(document.createTextNode(" "));
      });
      tr.appendChild(act);
      at.appendChild(tr);
    });

    document.getElementById("jobs-summary").textContent = d.jobCounts.map(function (j) { return j.n + " " + j.status; }).join(" \u00b7 ") || "No jobs yet.";
    var jt = rowsOf("jobs");
    d.jobs.forEach(function (j) {
      var tr = document.createElement("tr");
      cell(tr, when(j.created_at));
      cell(tr, j.kind);
      cell(tr, j.slug || "\u2013");
      cell(tr, el("span", j.status, "pill " + (j.status === "done" ? "ok" : j.status === "failed" ? "bad" : "warn")));
      cell(tr, j.attempts);
      cell(tr, j.last_error || j.result || "", "mono");
      jt.appendChild(tr);
    });

    var tl = document.getElementById("ticks");
    while (tl.firstChild) tl.removeChild(tl.firstChild);
    if (!d.ticks.length) tl.appendChild(el("li", "No ticks yet: the schedule has not fired.", "muted"));
    d.ticks.forEach(function (t) { tl.appendChild(el("li", when(t.at) + " \u2014 " + t.note, "mono")); });
  }

  function load() {
    return fetch("api/admin-data").then(function (r) { return r.json(); }).then(function (d) {
      if (d.ok === false) throw new Error(d.error);
      render(d);
    }).catch(function (e) { document.getElementById("asof").textContent = "Failed to load: " + e.message; });
  }

  document.addEventListener("click", function (ev) {
    var b = ev.target.closest("button");
    if (!b) return;
    b.disabled = true;
    var p;
    if (b.dataset.decision) p = post({ action: "review", id: b.dataset.id, decision: b.dataset.decision });
    else if (b.dataset.kind === "ingest") p = post({ action: "enqueue", kind: "ingest", slug: b.dataset.slug });
    else if (b.dataset.queue) p = post({ action: "enqueue", kind: b.dataset.queue });
    else if (b.dataset.retry) p = post({ action: "retry" });
    else { b.disabled = false; return; }
    p.then(load).catch(function () { b.disabled = false; });
  });

  load();
})();
