/* app.js - viewer page + shared player. (Admin code lives in admin.js, networking in net.js) */
const HOST_ID = CONFIG.ROOM_ID + "-host";
const $ = (id) => document.getElementById(id);
const player = $("player"), yt = $("yt");

let isAdmin = false, peer = null, hls = null;
let lastSeq = -1;
let state = { slots: [{}], current: -1, seq: 0, viewers: 0, mirror: true };
const localFiles = [null];
const conns = new Map(), calls = new Map();
let liveStream = null, rawStream = null, autoNext = true, pickIdx = 0, curType = null, vmuted = false, dragging = false, ytPaused = false;
let actx, dest, sendGain, monGain, srcNode, meterAn, meterTimer = 0; // Web Audio graph (admin): source -> sendGain -> dest (to viewers)
const fileVid = $("fileVid");

/* ---------- helpers ---------- */
const esc = (s = "") => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ytId = (u) => (u.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/) || [])[1] || null;
function setStatus(t, cls) { const s = $("status"); s.textContent = t; s.className = "badge " + cls; }
let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3500); }
function loadHls(cb) { // HLS.js is fetched only when needed (faster first load)
  if (window.Hls) return cb();
  const s = document.createElement("script");
  s.src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js"; s.onload = s.onerror = cb; document.head.appendChild(s);
}
/* Mirror applies to camera sources only; viewers receive the flag from the host */
function applyMirror(o) { const it = o.slots[o.current]; player.classList.toggle("mirror", !!(it && it.type === "camera" && o.mirror)); }

/* ---------- player ---------- */
function teardown() {
  player.onerror = null; document.body.classList.remove("watching");
  if (hls) { hls.destroy(); hls = null; }
  yt.src = "about:blank"; yt.hidden = true;
  player.hidden = false; player.pause(); player.removeAttribute("src"); player.srcObject = null; player.load();
  player.loop = fileVid.loop = false; fileVid.pause(); fileVid.removeAttribute("src"); fileVid.hidden = true; fileVid.load();
}
function tryPlay() { // sound first, fall back to muted autoplay
  player.play().catch(() => { if (!player.muted) { player.muted = true; player.play().catch(() => {}); } });
}
function showItem(item) {
  teardown(); curType = item && item.type;
  $("unmute").hidden = unlocked || isAdmin;
  if (!item || !item.type) { $("idle").hidden = false; return; }
  $("idle").hidden = true;
  if (item.type !== "url") return; // camera/file/screen arrive through WebRTC
  const L = parseLink(item.url);     // links.js: YouTube, Facebook, Vimeo, .mp4, .m3u8, any other link
  if (!isAdmin) { document.body.classList.add("watching"); goFullscreen(); }
  if (L.kind === "iframe") {
    yt.hidden = false; player.hidden = true;
    yt.src = L.yt ? L.src + (isAdmin || unlocked ? "" : "&mute=1") : L.src;
    if (L.yt) yt.onload = () => yt.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1 }), "*");
    return;
  }
  player.muted = false; // sound first; tryPlay() falls back to muted only if the browser refuses
  if (L.kind === "hls") loadHls(() => {
    if (window.Hls && Hls.isSupported()) { hls = new Hls(); hls.loadSource(L.src); hls.attachMedia(player); } else player.src = L.src;
    tryPlay();
  });
  else {
    if (L.kind === "auto") player.onerror = () => { player.onerror = null; player.pause(); player.hidden = true; yt.hidden = false; yt.src = L.src; }; // not a video file: try as a web page
    player.src = L.src; tryPlay();
  }
}
function showStream(s) {
  teardown(); $("idle").hidden = true;
  player.muted = vmuted; player.srcObject = s; tryPlay();
  $("unmute").hidden = unlocked;
  if (!isAdmin) { document.body.classList.add("watching"); goFullscreen(); }
}
player.onended = () => { if (isAdmin && autoNext) playNext(); };
window.addEventListener("message", (e) => {
  if (!isAdmin || !/youtube/.test(e.origin)) return;
  try { const d = JSON.parse(e.data); if (d.event === "onStateChange" && d.info === 0 && autoNext) playNext(); } catch (_) {}
});
$("fsBtn").onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});

/* ---------- one-press sound + fullscreen (browsers require a gesture) ---------- */
let unlocked = false;
const GESTURES = ["pointerdown", "click", "keydown", "touchstart"];
function goFullscreen() {
  const d = document.documentElement, f = d.requestFullscreen || d.webkitRequestFullscreen || d.msRequestFullscreen;
  if (!f || document.fullscreenElement || document.webkitFullscreenElement) return;
  try { const r = f.call(d); if (r && r.catch) r.catch(() => {}); } catch (_) {}
}
function unlock(e) {
  if (e && e.target && e.target.closest && e.target.closest("#adminBtn,#pinModal,#drawer,#fsBtn,#installBtn,#flipFab,#volBtn")) return;
  if (unlocked) return;
  unlocked = true;
  if (!isAdmin) player.muted = vmuted;
  yt.contentWindow && yt.contentWindow.postMessage(JSON.stringify({ event: "command", func: "unMute", args: [] }), "*");
  $("unmute").hidden = true; goFullscreen();
  GESTURES.forEach((t) => document.removeEventListener(t, unlock, true));
}
GESTURES.forEach((t) => document.addEventListener(t, unlock, true));
$("unmute").onclick = () => unlock();

/* ---------- admin-only connection log (viewers keep no log: nothing slows playback) ---------- */
const netLog = [];
function nlog(m) { netLog.push(new Date().toLocaleTimeString() + " " + m); if (netLog.length > 60) netLog.shift(); const b = $("adminLog"); if (b && b.offsetParent) b.textContent = netLog.join("\n"); }
/* attempts 0-1 use all paths; later attempts alternate with "relay only" (TURN) so a bad direct path can never trap a viewer */
function peerOpts(attempt) {
  const relay = !!CONFIG.RELAY_FALLBACK && attempt >= 2 && Math.floor(attempt / 2) % 2 === 1;
  return Object.assign({ debug: 0, config: { iceServers: CONFIG.ICE_SERVERS, iceCandidatePoolSize: 4, iceTransportPolicy: relay ? "relay" : "all" } }, CONFIG.PEER_SERVER || {});
}
/* optional: fresh TURN credentials from a provider API (CONFIG.TURN_API_URL) */
function loadIce() {
  if (!CONFIG.TURN_API_URL) return Promise.resolve();
  const timeout = new Promise((r) => setTimeout(r, 4000));
  const get = fetch(CONFIG.TURN_API_URL).then((r) => r.json()).then((a) => { if (Array.isArray(a) && a.length) CONFIG.ICE_SERVERS = a.concat(CONFIG.ICE_SERVERS); }).catch(() => {});
  return Promise.race([get, timeout]);
}

/* ---------- VIEWER (uses ViewerNet from net.js) ---------- */
let vnet = null, lastGood = Date.now(), resets = 0;
function startViewer() {
  if (!window.RTCPeerConnection || !window.Peer) {
    setStatus("Unsupported browser", "wait"); $("idle").hidden = false;
    $("idle").firstElementChild.textContent = "WebRTC: " + (window.RTCPeerConnection ? "yes" : "NO") + ", PeerJS: " + (window.Peer ? "yes" : "NO") + ". " +
      (window.RTCPeerConnection ? "The PeerJS library could not load (network/blocked CDN?)." : "This browser has no WebRTC. Update Android System WebView / Chrome, or use Chrome, Puffin or TV Bro.");
    return;
  }
  vnet = new ViewerNet({
    Peer: window.Peer, hostId: HOST_ID, peerOpts: peerOpts, // no onLog: viewers do no logging
    handlers: {
      onStatus: setStatus, onMessage: onHostMsg, onCount: (n) => ($("count").textContent = n),
      onOpen: () => { if (typeof hostAttemptActive === "function" && hostAttemptActive()) abortHost(); }, // a host is live -> this device stays a viewer
      onStream: (s, meta, call) => {
        if (meta.seq && meta.seq < lastSeq) return false;          // stale call from an older broadcast
        if (meta.seq) lastSeq = meta.seq;
        showStream(s); setStatus("Live", "live");
        try { call.peerConnection.getReceivers().forEach((r) => { if ("playoutDelayHint" in r) r.playoutDelayHint = 0.1; if ("jitterBufferTarget" in r) r.jitterBufferTarget = 50; }); } catch (_) {}
      },
    },
  });
  vnet.start();
  window.addEventListener("online", () => vnet.reconnectNow());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) vnet.reconnectNow(); });
  setInterval(watchdog, 5000);
}
/* Retry loop: if the live connection is not established (or stalls), reset it; after 3 resets reload the page. Repeats until live. */
function watchdog() {
  if (isAdmin || !vnet || (typeof hostAttemptActive === "function" && hostAttemptActive())) return;
  if (vnet.connOpen() && (!vnet.wanted || vnet.streamOk)) { lastGood = Date.now(); resets = 0; return; }
  if (Date.now() - lastGood < (vnet.connOpen() ? 25000 : 40000)) return;
  lastGood = Date.now();
  if (++resets >= 3) location.reload(); else vnet.hardReset();
}
function onHostMsg(m) {
  if (m.t === "ctl") { if (curType === "url") applyCtl(m.a, m.v); return; } // admin video controls (link videos only)
  if (m.viewers != null) $("count").textContent = m.viewers;
  applyMirror(m);
  const it = m.slots[m.current], isStream = !!(it && it.type && it.type !== "url");
  if (m.seq !== lastSeq) {
    lastSeq = m.seq; showItem(it);
    if (isStream) { setStatus("Setting up video…", "wait"); vnet.wantStream(); } else vnet.stopWanting();
  } else if (isStream && !vnet.streamOk) vnet.wantStream();    // reconnected but video is not flowing
}

const ytCmd = (func, args) => yt.contentWindow && yt.contentWindow.postMessage(JSON.stringify({ event: "command", func, args: args || [] }), "*");
const mediaEl = () => (!fileVid.hidden ? fileVid : !player.hidden ? player : null);
function applyCtl(a, v) { // runs on the admin AND on viewers (link videos)
  if (!yt.hidden) { if (a === "play") ytCmd("playVideo"); else if (a === "pause") ytCmd("pauseVideo"); return; }
  const el = mediaEl(); if (!el) return;
  if (a === "play") el.play().catch(() => {}); else if (a === "pause") el.pause();
  else if (a === "seek") el.currentTime = v; else if (a === "loop") el.loop = !!v;
}
/* ---------- viewer sound is ALWAYS on (no mute controls exist) ---------- */
function forceSound() {
  if (isAdmin || !unlocked) return;
  if (player.muted) player.muted = false;
  if (fileVid.muted) fileVid.muted = false;
  if (player.volume < 1) player.volume = 1;
  if (!yt.hidden) { ytCmd("unMute"); ytCmd("setVolume", [100]); }
}
player.addEventListener("volumechange", forceSound);
setInterval(forceSound, 2000);
/* hidden admin entry for viewers (no visible button): tap the screen 5 times quickly, or open the page with #admin */
let taps = [];
$("stage").addEventListener("pointerdown", () => {
  const n = Date.now(); taps = taps.filter((t) => n - t < 2000); taps.push(n);
  if (taps.length >= 5 && !isAdmin) { taps = []; if (typeof openLogin === "function") openLogin(); }
});

/* ---------- install to home screen (PWA) + offline shell ---------- */
let installEvt = null;
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; if (!standalone) $("installBtn").hidden = false; });
window.addEventListener("appinstalled", () => ($("installBtn").hidden = true));
if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone) $("installBtn").hidden = false; // iOS has no install prompt
$("installBtn").onclick = async () => {
  if (installEvt) { installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("installBtn").hidden = true; }
  else toast("On iPhone: tap the Share button, then “Add to Home Screen”.");
};
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) navigator.serviceWorker.register("sw.js").catch(() => {});

/* ---------- start: everyone begins as a viewer ---------- */
const iceReady = loadIce();
iceReady.then(() => {
  if (window.Peer) startViewer();
  else { // PeerJS 1.5 failed on this browser: fall back to the older 1.3.2 build
    const f = document.createElement("script");
    f.src = "https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.3.2/peerjs.min.js";
    f.onload = f.onerror = startViewer; document.head.appendChild(f);
  }
});
