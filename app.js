/* Wanderoo vote page.
   Secrets live after the "#" in a personal link, so they never reach the website
   host, and are kept on this phone only. The passcode is exchanged for a token
   once; every request after that carries Authorization: Bearer <token>. */
(() => {
  "use strict";

  const CFG = window.WANDEROO_CONFIG || {};
  const STORE = "wanderoo.v1";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // ---------------- state ----------------
  const state = {
    backends: [],      // { name, url, key, token, status, lastSeen }
    active: 0,
    ws: null,
    polling: null,
    since: 0,
    shotAt: 0,
    shotUrl: null,
    startedAll: false,
    ownSettings: false,
    wasRunning: false,
  };

  const load = () => {
    try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; }
  };
  const save = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        backends: state.backends.map(({ name, url, key, token }) => ({ name, url, key, token })),
        active: state.active,
        url: $("url").value,
        settings: readSettings(false),
      }));
    } catch (e) { /* private mode: run without memory */ }
  };

  const here = () => state.backends[state.active] || null;
  const norm = (s) => String(s || "").trim().replace(/\/+$/, "");

  // ---------------- personal link ----------------
  function readHash() {
    const raw = location.hash.replace(/^#/, "");
    if (!raw) return null;
    const p = new URLSearchParams(raw);
    const url = norm(p.get("join"));
    if (!url) return null;
    return { url, key: p.get("key") || "", name: p.get("name") || "" };
  }

  function boot() {
    const saved = load();
    state.backends = (saved.backends || []).map((b) => ({ ...b, status: null }));
    (CFG.backends || []).forEach((b) => {
      if (!state.backends.some((x) => norm(x.url) === norm(b.url))) {
        state.backends.push({ name: b.name || b.url, url: norm(b.url), key: "", token: "" });
      }
    });

    const join = readHash();
    if (join) {
      const i = state.backends.findIndex((b) => norm(b.url) === join.url);
      if (i >= 0) {
        state.backends[i] = { ...state.backends[i], key: join.key || state.backends[i].key,
                              name: join.name || state.backends[i].name, token: "" };
        state.active = i;
      } else {
        state.backends.push({ name: join.name || "My back end", url: join.url, key: join.key, token: "" });
        state.active = state.backends.length - 1;
      }
      history.replaceState(null, "", location.pathname + location.search);
    } else if (typeof saved.active === "number" && saved.active < state.backends.length) {
      state.active = saved.active;
    }

    if (saved.url) $("url").value = saved.url;
    state.ownSettings = !!saved.settings;
    applySettings(saved.settings || {});
    $("startAll").hidden = state.backends.length < 2;
    $("teamCard").hidden = state.backends.length < 2;
    renderTeam();
    showConfig();
    if (here() && here().key) connect(); else offline("Add your back end in Settings");
  }

  function showConfig() {
    const b = here();
    $("cfgUrl").value = b ? b.url : "";
    $("cfgKey").value = b ? b.key : "";
    $("backendName").textContent = b ? (b.name || "Wanderoo") : "Wanderoo";
  }

  // ---------------- settings ----------------
  function readSettings(includeUrl = true) {
    const s = {
      team: $("team").value.trim() || CFG.team || "Wanderoo",
      cap: +$("cap").value || CFG.cap || 300,
      seconds: +$("seconds").value || CFG.seconds || 180,
      lanes: $("lanes").value ? +$("lanes").value : null,
      maxLanes: $("maxLanes").value ? +$("maxLanes").value : null,
      skipAssets: $("skipAssets").checked,
      headed: $("headed").checked,
      chrome: $("chrome").checked,
    };
    if (includeUrl) s.url = $("url").value.trim();
    return s;
  }

  function applySettings(s) {
    if (s.team) $("team").value = s.team;
    if (s.cap) $("cap").value = s.cap;
    if (s.seconds) $("seconds").value = s.seconds;
    if (s.lanes) $("lanes").value = s.lanes;
    if (s.maxLanes) $("maxLanes").value = s.maxLanes;
    $("skipAssets").checked = !!s.skipAssets;
    $("headed").checked = !!s.headed;
    $("chrome").checked = !!s.chrome;
  }

  // ---------------- transport ----------------
  async function api(backend, path, opts = {}) {
    const b = backend || here();
    if (!b) throw new Error("no back end");
    const headers = Object.assign({}, opts.headers || {});
    if (b.token) headers.Authorization = "Bearer " + b.token;
    if (opts.body) headers["Content-Type"] = "application/json";
    let r = await fetch(b.url + path, { ...opts, headers, mode: "cors", cache: "no-store" });
    if (r.status === 401 && b.key) {
      await signIn(b);
      headers.Authorization = "Bearer " + b.token;
      r = await fetch(b.url + path, { ...opts, headers, mode: "cors", cache: "no-store" });
    }
    return r;
  }

  async function signIn(b) {
    const r = await fetch(b.url + "/api/auth", {
      method: "POST", mode: "cors",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: b.key }),
    });
    if (!r.ok) {
      const detail = r.status === 401 ? "Wrong passcode." : "Could not sign in (" + r.status + ").";
      throw new Error(detail);
    }
    const j = await r.json();
    b.token = j.token;
    if (j.backend) b.name = b.name || "Back end " + j.backend;
    save();
    return b;
  }

  async function connect() {
    const b = here();
    if (!b) return;
    $("conn").textContent = "Connecting…";
    $("conn").className = "conn";
    try {
      if (!b.token) await signIn(b);
      const r = await api(b, "/api/status?since=0");
      if (!r.ok) throw new Error("status " + r.status);
      paint(await r.json());
      online();
      openSocket();
    } catch (e) {
      offline(e.message || "Not connected");
    }
  }

  function online() {
    $("conn").textContent = "Connected";
    $("conn").className = "conn on";
  }

  function offline(why) {
    $("conn").textContent = why || "Not connected";
    $("conn").className = "conn off";
  }

  function openSocket() {
    const b = here();
    closeSocket();
    let ws;
    try {
      ws = new WebSocket(b.url.replace(/^http/, "ws") + "/api/live");
    } catch (e) { return startPolling(); }
    state.ws = ws;
    const guard = setTimeout(() => { if (ws.readyState !== 1) { ws.close(); startPolling(); } }, 4000);
    ws.onopen = () => { clearTimeout(guard); ws.send(JSON.stringify({ token: b.token })); stopPolling(); };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "status") { paint(msg.status); online(); }
      } catch (e) { /* ignore a malformed frame */ }
    };
    ws.onclose = () => { clearTimeout(guard); if (state.ws === ws) { state.ws = null; startPolling(); } };
    ws.onerror = () => { clearTimeout(guard); };
  }

  function closeSocket() {
    if (state.ws) { try { state.ws.close(); } catch (e) {} state.ws = null; }
  }

  function startPolling() {
    if (state.polling) return;
    state.polling = setInterval(async () => {
      try {
        const r = await api(null, "/api/status?since=" + state.since);
        if (!r.ok) throw new Error("status " + r.status);
        paint(await r.json());
        online();
      } catch (e) { offline("Reconnecting…"); }
    }, 1000);
  }

  function stopPolling() {
    if (state.polling) { clearInterval(state.polling); state.polling = null; }
  }

  // ---------------- painting ----------------
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }

  function paint(s) {
    const b = here();
    if (!state.ownSettings) {
      // First connection on this phone: show what this back end is actually set to.
      if (s.cap) $("cap").value = s.cap;
      if (s.limit) $("seconds").value = s.limit;
      if (s.team) $("team").value = s.team;
      state.ownSettings = true;
    }
    if (b) { b.status = s; b.lastSeen = Date.now(); if (s.backend) b.name = b.name || "Back end " + s.backend; }
    const running = !!s.running;

    $("dot").classList.toggle("on", running);
    $("nums").hidden = !running && !s.elapsed;
    $("votes").textContent = s.stats.ok;
    $("ofCap").textContent = "of " + s.cap;
    $("rate").textContent = s.rate;
    $("countdown").textContent = fmt(running ? s.remaining : Math.max(0, s.limit - s.elapsed));
    $("start").disabled = running;
    $("testRun").disabled = running;
    $("runCard").hidden = !running;
    $("startCard").hidden = running;
    if (!running) resetStop();
    if (!running && s.finishReason) {
      $("runHint").textContent = s.finishReason;
      if (state.wasRunning) {
        notify("Wanderoo: finished", s.stats.ok + " votes. " + s.finishReason);
      }
    }
    state.wasRunning = running;

    const bad = (s.stats.fail || 0) + (s.stats.blocked || 0) + (s.stats.screened || 0) + (s.stats.novote || 0);
    const parts = [
      "back end " + s.backend,
      s.lanes + " browser" + (s.lanes === 1 ? "" : "s"),
      s.identities.used + "/" + s.identities.size + " identities",
    ];
    if (bad) parts.push(bad + " failed");
    if (s.ai && s.ai.enabled) parts.push(s.cache.aiAnswered + " answered by Claude, $" + (s.ai.costUsd || 0).toFixed(3));
    else parts.push("rules only");
    $("foot").textContent = parts.join(" · ");

    setAlert(s.alert);
    renderQuestions(s);
    renderChart(s.history || []);
    renderLog(s.logs || []);
    renderTeam();

    $("shotCard").hidden = !s.hasShot;
    $("chartCard").hidden = !(s.history && s.history.length > 2);
    if (s.hasShot && Date.now() - state.shotAt > 1200) refreshShot();
  }

  let lastAlert = null;
  function setAlert(msg) {
    const el = $("alert");
    el.hidden = !msg;
    el.textContent = msg || "";
    if (msg && msg !== lastAlert) notify("Wanderoo: something needs you", msg);
    lastAlert = msg;
  }

  // Notifications: so a phone in a pocket still reports a finished or stuck run.
  function askToNotify() {
    try {
      if ("Notification" in window && Notification.permission === "default") {
        Notification.requestPermission();
      }
    } catch (e) { /* not supported: the page still works */ }
  }

  function notify(title, body) {
    try {
      if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
        new Notification(title, { body: String(body).slice(0, 180), icon: "icon-192.png",
                                  tag: "wanderoo" });
      }
    } catch (e) { /* ignore */ }
  }

  let lastQSig = "";
  function renderQuestions(s) {
    const qs = s.schema || [];
    $("qCard").hidden = qs.length === 0;
    $("qCount").textContent = qs.length;
    const sig = qs.map((q) => q.q + q.answer).join("|");
    if (sig === lastQSig) return;
    lastQSig = sig;
    const team = (s.team || "Wanderoo").toLowerCase().replace(/[^a-z0-9]/g, "");
    const isTeam = (t) => team && String(t).toLowerCase().replace(/[^a-z0-9]/g, "").includes(team);
    $("questions").innerHTML = qs.map((q) => {
      const vote = q.how === "vote" || q.how === "vote via Other" || isTeam(q.answer);
      const opts = (q.opts || []).map((o) => isTeam(o)
        ? '<span class="team">' + esc(o) + "</span>" : esc(o)).join(" · ");
      return '<div class="q">'
        + '<div class="qt">' + esc(q.q)
          + (q.required && !/\*\s*$/.test(q.q) ? ' <span class="req">*</span>' : "") + "</div>"
        + '<div class="meta"><span>' + esc(q.type) + "</span><span>" + esc(q.how) + "</span></div>"
        + (q.answer ? '<div class="ans' + (vote ? " vote" : "") + '">Answered <b>'
            + esc(q.answer) + "</b></div>" : "")
        + (opts ? '<div class="opts">' + opts + "</div>" : "")
        + "</div>";
    }).join("");
  }

  function renderLog(lines) {
    if (!lines.length) return;
    const box = $("log");
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
    box.insertAdjacentHTML("beforeend", lines.map((l) =>
      '<div class="' + esc(l.k) + '"><span class="t">' + esc(l.t) + "</span>" + esc(l.m) + "</div>").join(""));
    state.since = lines[lines.length - 1].i;
    while (box.children.length > 500) box.removeChild(box.firstChild);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  function renderChart(h) {
    const c = $("chart");
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    if (!W) return;
    c.width = W * dpr; c.height = H * dpr;
    const x = c.getContext("2d");
    x.scale(dpr, dpr);
    x.clearRect(0, 0, W, H);
    const pad = 30;
    const maxT = Math.max(10, ...h.map((p) => p[0]));
    const maxV = Math.max(5, ...h.map((p) => p[1]));
    x.strokeStyle = "#262c31"; x.fillStyle = "#8d979f"; x.font = "11px system-ui";
    for (let i = 0; i <= 4; i++) {
      const y = 8 + (H - 20) * (i / 4);
      x.beginPath(); x.moveTo(pad, y); x.lineTo(W, y); x.stroke();
      x.fillText(String(Math.round(maxV * (1 - i / 4))), 2, y + 4);
    }
    if (h.length < 2) return;
    const px = (p) => pad + (W - pad - 4) * (p[0] / maxT);
    const py = (p) => 8 + (H - 20) * (1 - p[1] / maxV);
    const g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "rgba(242,163,58,.35)"); g.addColorStop(1, "rgba(242,163,58,0)");
    x.beginPath(); x.moveTo(px(h[0]), H - 12);
    h.forEach((p) => x.lineTo(px(p), py(p)));
    x.lineTo(px(h[h.length - 1]), H - 12);
    x.fillStyle = g; x.fill();
    x.beginPath();
    h.forEach((p, i) => (i ? x.lineTo(px(p), py(p)) : x.moveTo(px(p), py(p))));
    x.strokeStyle = "#f2a33a"; x.lineWidth = 2; x.stroke();
  }

  async function refreshShot() {
    state.shotAt = Date.now();
    try {
      const r = await api(null, "/api/shot.jpg");
      if (!r.ok) return;
      const blob = await r.blob();
      if (state.shotUrl) URL.revokeObjectURL(state.shotUrl);
      state.shotUrl = URL.createObjectURL(blob);
      $("shot").src = state.shotUrl;
    } catch (e) { /* the next tick will try again */ }
  }

  function renderTeam() {
    if (state.backends.length < 2) return;
    $("teamCard").hidden = false;
    let total = 0, live = 0;
    $("teamStrip").innerHTML = state.backends.map((b, i) => {
      const s = b.status;
      const n = s ? s.stats.ok : 0;
      total += n;
      if (s) live++;
      const where = s ? (s.running ? "voting, " + s.lanes + " browsers" : (s.finishReason || "idle"))
                      : "not connected";
      return '<div class="peer' + (s ? "" : " offline") + '">'
        + '<span class="who">' + esc(b.name || ("Back end " + (i + 1)))
        + (i === state.active ? " (you)" : "") + "</span>"
        + '<span class="meta">' + esc(where) + "</span>"
        + '<span class="n">' + n + "</span></div>";
    }).join("");
    $("teamTotal").textContent = total;
    $("teamCount").textContent = live;
  }

  // Light poll of the other back ends, for the team total only.
  async function pollPeers() {
    for (let i = 0; i < state.backends.length; i++) {
      if (i === state.active) continue;
      const b = state.backends[i];
      if (!b.key) continue;
      try {
        if (!b.token) await signIn(b);
        const r = await api(b, "/api/status?since=999999999");
        if (r.ok) { b.status = await r.json(); b.lastSeen = Date.now(); }
      } catch (e) { b.status = null; }
    }
    renderTeam();
  }

  // ---------------- actions ----------------
  function validUrl(v) {
    if (!/^https?:\/\//i.test(v)) return "Paste the full link, starting with https://";
    try { new URL(v); } catch (e) { return "That does not look like a web address."; }
    return null;
  }

  async function doStart(extra = {}, backend = null) {
    const url = $("url").value.trim();
    const bad = validUrl(url);
    if (bad) {
      $("urlHint").textContent = bad;
      $("urlHint").className = "hint bad";
      $("urlHint").hidden = false;
      return false;
    }
    $("urlHint").hidden = true;
    save();
    const body = JSON.stringify({ ...readSettings(), url, ...extra });
    try {
      const r = await api(backend, "/api/start", { method: "POST", body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) { setAlert(j.msg || j.detail || "Could not start."); return false; }
      $("log").innerHTML = ""; state.since = 0; setAlert(null);
      return true;
    } catch (e) {
      setAlert("Could not reach the back end: " + e.message);
      return false;
    }
  }

  $("paste").onclick = async () => {
    try {
      const t = await navigator.clipboard.readText();
      const link = (t || "").split(/\s+/).find((x) => /^https?:\/\//i.test(x)) || (t || "").trim();
      $("url").value = link;
      $("urlHint").hidden = true;
    } catch (e) {
      $("urlHint").textContent = "This browser would not share the clipboard. Paste by hand.";
      $("urlHint").className = "hint";
      $("urlHint").hidden = false;
      $("url").focus();
    }
  };

  $("start").onclick = () => { askToNotify(); doStart(); };
  $("testRun").onclick = () => doStart({ testRun: true });

  $("startAll").onclick = async () => {
    if (!confirm("Start every back end on this link?")) return;
    state.startedAll = true;
    for (const b of state.backends) {
      if (!b.key) continue;
      try { if (!b.token) await signIn(b); await doStart({}, b); } catch (e) { /* keep going */ }
    }
    pollPeers();
  };

  // Stop uses an in-page two-tap confirm instead of window.confirm(): native
  // dialogs are unreliable on a home-screen (standalone) install, where they often
  // never appear, so a single tap on Stop would seem to do nothing.
  let stopArmedAt = 0;
  function resetStop() {
    stopArmedAt = 0;
    const s = $("stop");
    s.disabled = false;
    s.classList.remove("armed", "stopping");
    s.textContent = "Stop";
  }
  $("stop").onclick = async () => {
    const s = $("stop");
    const now = Date.now();
    if (now - stopArmedAt > 3000) {           // first tap: arm for 3 s
      stopArmedAt = now;
      s.textContent = "Tap again to stop";
      s.classList.add("armed");
      setTimeout(() => { if (Date.now() - stopArmedAt >= 3000 && !s.classList.contains("stopping")) resetStop(); }, 3100);
      return;
    }
    stopArmedAt = 0;                            // second tap: actually stop
    s.classList.remove("armed");
    s.classList.add("stopping");
    s.textContent = "Stopping\u2026";
    s.disabled = true;
    try {
      const r = await api(null, "/api/stop", { method: "POST" });
      if (!r.ok) { const j = await r.json().catch(() => ({})); setAlert(j.detail || "Could not stop."); resetStop(); }
    } catch (e) { setAlert("Could not stop: " + e.message); resetStop(); }
  };

  $("connect").onclick = async () => {
    const url = norm($("cfgUrl").value);
    const key = $("cfgKey").value.trim();
    if (!/^https?:\/\//i.test(url)) { setAlert("The back end address must start with https://"); return; }
    let i = state.backends.findIndex((b) => norm(b.url) === url);
    if (i < 0) { state.backends.push({ name: "", url, key, token: "" }); i = state.backends.length - 1; }
    else { state.backends[i].key = key; state.backends[i].token = ""; }
    state.active = i;
    save();
    $("startAll").hidden = state.backends.length < 2;
    setAlert(null);
    showConfig();
    await connect();
  };

  async function tool(path, label) {
    setAlert(null);
    $("logCard").open = true;
    try {
      const r = await api(null, path, { method: "POST", body: "{}" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setAlert(j.detail || (label + " failed.")); return; }
      if (j.ok === false) setAlert(label + " failed. See the log.");
    } catch (e) { setAlert(label + " could not run: " + e.message); }
  }

  $("health").onclick = () => tool("/api/health", "Health check");
  $("calibrate").onclick = () => tool("/api/calibrate", "Calibrate");

  $("shot").onclick = () => {
    $("lightboxImg").src = $("shot").src;
    $("lightbox").hidden = false;
  };
  $("lightbox").onclick = () => { $("lightbox").hidden = true; };

  ["team", "cap", "seconds", "lanes", "maxLanes", "skipAssets", "headed", "chrome", "url"]
    .forEach((id) => $(id).addEventListener("change", save));
  $("url").addEventListener("keydown", (e) => { if (e.key === "Enter") $("start").click(); });

  // Wake from sleep or a network change: get the full state back.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) connect();
  });
  window.addEventListener("online", connect);

  setInterval(() => { if (state.backends.length > 1) pollPeers(); }, 2500);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  boot();
})();
