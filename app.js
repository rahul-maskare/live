/* app.js - viewer page + shared player. (Admin code lives in admin.js, networking in net.js) */
const HOST_ID = CONFIG.ROOM_ID + "-host";
const $ = (id) => document.getElementById(id);
const player = $("player"), yt = $("yt");

let isAdmin = false, peer = null, hls = null;
let lastSeq = -1;
let state = { slots: [{}, {}, {}], current: -1, seq: 0, viewers: 0, mirror: true };
const localFiles = [null, null, null];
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
  if (item.type !== "url") return; // streams arrive via WebRTC (viewer) or locally (admin)
  const id = ytId(item.url);
  if (id) {
    yt.hidden = false; player.hidden = true;
    yt.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&enablejsapi=1${isAdmin || unlocked ? "" : "&mute=1"}`;
    yt.onload = () => yt.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1 }), "*");
  } else {
    player.muted = false;
    if (/\.m3u8(\?|$)/i.test(item.url)) loadHls(() => {
      if (window.Hls && Hls.isSupported()) { hls = new Hls(); hls.loadSource(item.url); hls.attachMedia(player); } else player.src = item.url;
      tryPlay();
    });
    else { player.src = item.url; tryPlay(); }
  }
}
function showStream(s) {
  teardown(); $("idle").hidden = true;
  player.muted = vmuted; player.srcObject = s; tryPlay();
  $("unmute").hidden = unlocked;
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

/* ---------- connection log (tap the status badge to see it) ---------- */
const netLog = [];
function nlog(m) { netLog.push(new Date().toLocaleTimeString() + " " + m); if (netLog.length > 40) netLog.shift(); const b = $("logBox"); if (b && !b.hidden) b.textContent = netLog.join("\n"); }
$("status").onclick = () => { const b = $("logBox"); b.hidden = !b.hidden; b.textContent = netLog.join("\n"); };
const peerOpts = () => Object.assign({ debug: 0, config: { iceServers: CONFIG.ICE_SERVERS, iceCandidatePoolSize: 4 } }, CONFIG.PEER_SERVER || {});

/* ---------- VIEWER (uses ViewerNet from net.js) ---------- */
let vnet = null;
function startViewer() {
  if (!window.RTCPeerConnection || !window.Peer) {
    setStatus("Unsupported browser", "wait"); $("idle").hidden = false;
    $("idle").firstElementChild.textContent = "WebRTC: " + (window.RTCPeerConnection ? "yes" : "NO") + ", PeerJS: " + (window.Peer ? "yes" : "NO") + ". " +
      (window.RTCPeerConnection ? "The PeerJS library could not load (network/blocked CDN?)." : "This browser has no WebRTC. Update Android System WebView / Chrome, or use Chrome, Puffin or TV Bro.");
    return;
  }
  vnet = new ViewerNet({
    Peer: window.Peer, hostId: HOST_ID, peerOpts: peerOpts(),
    handlers: {
      onStatus: setStatus, onLog: nlog, onMessage: onHostMsg, onCount: (n) => ($("count").textContent = n),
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
/* viewer mute button */
$("volBtn").onclick = () => { vmuted = !vmuted; player.muted = vmuted; ytCmd(vmuted ? "mute" : "unMute"); $("volBtn").textContent = vmuted ? "🔇" : "🔊"; };
$("closeDrawer").onclick = () => ($("drawer").hidden = true);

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
if (window.Peer) startViewer();
else { // PeerJS 1.5 failed on this browser: fall back to the older 1.3.2 build
  const f = document.createElement("script");
  f.src = "https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.3.2/peerjs.min.js";
  f.onload = f.onerror = startViewer; document.head.appendChild(f);
}
