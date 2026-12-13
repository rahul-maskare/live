/* =====================================================================
 * Serverless P2P Live Stream (PeerJS / WebRTC)
 *
 * HOW SYNC WORKS (no paid backend):
 *  - The admin's browser registers on the free PeerJS cloud signaling
 *    server with a FIXED id:  ROOM_ID + "-host".
 *  - Every viewer connects to that id with a PeerJS DataConnection and
 *    receives the queue/current-slot state live (this is the state sync).
 *  - For local file / camera / screen sources, the admin calls each viewer
 *    with a MediaStream (direct WebRTC, nothing is uploaded anywhere).
 *
 * SETUP ACROSS DIFFERENT NETWORKS:
 *  1. Change ROOM_ID below to something unique (e.g. "myband-live-7731").
 *     Viewers and admin must use the SAME value, so deploy the same files.
 *  2. Change ADMIN_PIN. NOTE: a PIN in client-side JS is only a light
 *     gate, not real security.
 *  3. Free TURN (below) is a shared demo server and may be slow or
 *     rate-limited. For reliability on mobile/corporate networks, create a
 *     free account at metered.ca (or similar) and paste your own TURN creds.
 *
 * OPTIONAL FIREBASE: if you want viewers to see the queue even while the
 *  admin is offline, mirror `pub()` to a Realtime Database path, e.g.
 *  firebase.database().ref("rooms/"+ROOM_ID).set(pub()), and read it with
 *  .on("value") in the viewer. Paste your firebaseConfig where marked
 *  below. Streams of local files/camera still need the admin online.
 *
 * ADMIN URL: open  index.html#admin  (works on every static host).
 *  "/admin" only works if your host rewrites that path to index.html.
 * ===================================================================== */
const CONFIG = {
  ROOM_ID: "my-cinema-room-8841",
  ADMIN_PIN: "1234",
  MAX_BITRATE: 25000000, // 25 Mbps ceiling for the video sender
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    // Free public TURN (demo credentials; replace with your own for production)
    { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  ],
  // FIREBASE_CONFIG: { apiKey: "...", databaseURL: "https://YOUR-APP.firebaseio.com", ... },
};

const HOST_ID = CONFIG.ROOM_ID + "-host";
const $ = (id) => document.getElementById(id);
const player = $("player"), yt = $("yt");

let isAdmin = false, peer = null, hostConn = null, hls = null;
let lastSeq = -1;                       // viewer: last playback "version" shown
let state = { slots: [{}, {}, {}], current: -1, seq: 0, viewers: 0 };
const localFiles = [null, null, null];  // File objects can't be serialized/synced
const conns = new Map(), calls = new Map(); // host: viewerId -> connection / call
let liveStream = null, autoNext = true, pickIdx = 0;

/* ---------- helpers ---------- */
const esc = (s = "") => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ytId = (u) => (u.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/) || [])[1] || null;
function setStatus(t, cls) { const s = $("status"); s.textContent = t; s.className = "badge " + cls; }

/* ---------- player (shared by viewers and admin) ---------- */
function teardown() {
  if (hls) { hls.destroy(); hls = null; }
  yt.src = "about:blank"; yt.hidden = true;
  player.hidden = false; player.pause(); player.removeAttribute("src"); player.srcObject = null; player.load();
}
function showItem(item) {
  teardown();
  $("unmute").hidden = unlocked || isAdmin;
  if (!item || !item.type) { $("idle").hidden = false; return; }
  $("idle").hidden = true;
  if (item.type !== "url") return; // streams arrive through WebRTC (viewer) or locally (admin)
  const id = ytId(item.url);
  if (id) {
    // Privacy-friendly, minimal embed. Viewers start muted so autoplay is allowed.
    yt.hidden = false; player.hidden = true;
    yt.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&enablejsapi=1${isAdmin || unlocked ? "" : "&mute=1"}`;
    yt.onload = () => yt.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1 }), "*");
  } else {
    player.muted = false; // try sound first; tryPlay() falls back to muted if the browser refuses
    if (/\.m3u8(\?|$)/i.test(item.url) && window.Hls && Hls.isSupported()) { hls = new Hls(); hls.loadSource(item.url); hls.attachMedia(player); }
    else player.src = item.url; // .mp4, or HLS natively on Safari
    tryPlay();
  }
}
function showStream(s) { // viewer: attach incoming WebRTC stream
  teardown(); $("idle").hidden = true;
  player.muted = false; player.srcObject = s; tryPlay();
  $("unmute").hidden = unlocked;
}
/* Play with sound if allowed, otherwise fall back to muted autoplay */
function tryPlay() {
  player.play().catch(() => { if (!player.muted) { player.muted = true; player.play().catch(() => {}); } });
}
/* ---------- auto unmute + fullscreen ----------
 * Browsers only allow sound and fullscreen after a user gesture, so the FIRST
 * tap / click / key press (e.g. OK on a TV remote) unlocks both at once. */
let unlocked = false;
const GESTURES = ["pointerdown", "click", "keydown", "touchstart"];
function goFullscreen() {
  const d = document.documentElement, f = d.requestFullscreen || d.webkitRequestFullscreen || d.msRequestFullscreen;
  if (!f || document.fullscreenElement || document.webkitFullscreenElement) return;
  try { const r = f.call(d); if (r && r.catch) r.catch(() => {}); } catch (_) {}
}
function unlock(e) {
  // Admin controls and the fullscreen button keep their own behaviour
  if (e && e.target && e.target.closest && e.target.closest("#adminBtn,#pinModal,#drawer,#fsBtn")) return;
  if (unlocked) return;
  unlocked = true;
  if (!isAdmin) player.muted = false;
  yt.contentWindow && yt.contentWindow.postMessage(JSON.stringify({ event: "command", func: "unMute", args: [] }), "*");
  $("unmute").hidden = true;
  goFullscreen();
  GESTURES.forEach((t) => document.removeEventListener(t, unlock, true));
}
GESTURES.forEach((t) => document.addEventListener(t, unlock, true));
$("unmute").onclick = () => unlock();
player.onended = () => { if (isAdmin && autoNext) playNext(); };
// YouTube end detection (admin only) via the iframe's postMessage events
window.addEventListener("message", (e) => {
  if (!isAdmin || !/youtube/.test(e.origin)) return;
  try { const d = JSON.parse(e.data); if (d.event === "onStateChange" && d.info === 0 && autoNext) playNext(); } catch (_) {}
});
$("fsBtn").onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});

/* ---------- VIEWER ---------- */
function startViewer() {
  if (!window.RTCPeerConnection || !window.Peer) { // old TV browsers / blocked CDN
    setStatus("Unsupported browser", "wait"); $("idle").hidden = false;
    $("idle").firstElementChild.textContent = "WebRTC: " + (window.RTCPeerConnection ? "yes" : "NO") + ", PeerJS: " + (window.Peer ? "yes" : "NO") + ". " +
      (window.RTCPeerConnection ? "The PeerJS library could not load (network/blocked CDN?)." : "This browser has no WebRTC. Update Android System WebView / Chrome, or use Chrome, Puffin or TV Bro.") + " " + (navigator.userAgent.match(/Chrome\/[\d.]+/) || [""])[0];
    return;
  }
  setStatus("Connecting…", "wait");
  peer = new Peer({ config: { iceServers: CONFIG.ICE_SERVERS } });
  peer.on("open", connectHost);
  peer.on("call", (call) => { // host pushes a MediaStream (file / camera / screen)
    const seq = (call.metadata && call.metadata.seq) || 0;
    if (seq < lastSeq) return call.close();
    lastSeq = seq; call.answer();
    call.on("stream", showStream);
  });
  peer.on("disconnected", () => { setStatus("Reconnecting…", "wait"); try { peer.reconnect(); } catch (_) {} });
  peer.on("error", (e) => {
    if (e.type === "peer-unavailable") { setStatus("Waiting for Host", "wait"); setTimeout(connectHost, 3000); }
    else setTimeout(connectHost, 5000);
  });
}
function connectHost() {
  if (isAdmin || !peer || peer.destroyed || !peer.open) return;
  hostConn = peer.connect(HOST_ID, { reliable: true });
  hostConn.on("open", () => setStatus("Live", "live"));
  hostConn.on("data", onHostMsg);
  hostConn.on("close", () => { setStatus("Reconnecting…", "wait"); setTimeout(connectHost, 3000); });
}
function onHostMsg(m) {
  $("count").textContent = m.viewers;
  if (m.seq !== lastSeq) { lastSeq = m.seq; showItem(m.slots[m.current]); }
}

/* ---------- ADMIN / HOST ---------- */
const pub = () => ({ slots: state.slots, current: state.current, seq: state.seq, viewers: conns.size });
function broadcast() { $("count").textContent = conns.size; conns.forEach((c) => c.open && c.send(pub())); }

function startHost() {
  peer = new Peer(HOST_ID, { config: { iceServers: CONFIG.ICE_SERVERS } });
  peer.on("open", () => setStatus("Hosting", "live"));
  peer.on("error", (e) => {
    if (e.type === "unavailable-id") { setStatus("Room already hosted", "wait"); alert("Another admin session is already hosting this room (or wait ~30s if you just refreshed)."); }
    else console.error(e);
  });
  peer.on("connection", (conn) => {
    conn.on("open", () => { conns.set(conn.peer, conn); conn.send(pub()); if (liveStream) callViewer(conn.peer); broadcast(); });
    const drop = () => { conns.delete(conn.peer); calls.delete(conn.peer); broadcast(); };
    conn.on("close", drop); conn.on("error", drop);
  });
}
function callViewer(id) {
  const call = peer.call(id, liveStream, { metadata: { seq: state.seq } });
  calls.set(id, call);
  call.on("close", () => calls.delete(id));
  // Raise the bitrate cap and prefer resolution over framerate = best "original" quality
  setTimeout(() => {
    try {
      call.peerConnection.getSenders().forEach((s) => {
        if (!s.track || s.track.kind !== "video") return;
        s.track.contentHint = "detail";
        const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = CONFIG.MAX_BITRATE; p.degradationPreference = "maintain-resolution";
        s.setParameters(p).catch(() => {});
      });
    } catch (_) {}
  }, 600);
}
function stopLive() {
  calls.forEach((c) => c.close()); calls.clear();
  if (liveStream) { liveStream.getTracks().forEach((t) => t.stop()); liveStream = null; }
}
async function playSlot(i) {
  const it = state.slots[i]; if (!it || !it.type) return;
  if (it.type === "file" && !localFiles[i]) return alert("Select the video file again: browsers can't keep local files after a reload.");
  stopLive(); teardown(); $("idle").hidden = true; $("unmute").hidden = true;
  try {
    if (it.type === "url") showItem(it);
    else if (it.type === "file") {
      player.muted = false; player.src = URL.createObjectURL(localFiles[i]); await player.play();
      liveStream = (player.captureStream || player.mozCaptureStream).call(player); // original-quality capture, no re-encode until WebRTC
    } else {
      liveStream = it.type === "camera"
        ? await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: true })
        : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      player.muted = true; player.srcObject = liveStream; player.play();
      liveStream.getVideoTracks()[0].onended = stopAll;
    }
  } catch (e) { alert("Could not start this source: " + e.message); return; }
  state.current = i; state.seq++;
  broadcast();
  if (liveStream) conns.forEach((_, id) => callViewer(id));
  renderSlots();
}
function playNext() {
  for (let i = state.current + 1; i < 3; i++) if (state.slots[i].type) return playSlot(i);
  stopAll();
}
function stopAll() { stopLive(); teardown(); $("idle").hidden = false; state.current = -1; state.seq++; broadcast(); renderSlots(); }

/* ---------- queue editor ---------- */
function save() { try { localStorage.setItem("p2p_slots", JSON.stringify(state.slots.map((s) => (s.type === "url" ? s : {})))); } catch (_) {} }
function setSlot(i, obj) { state.slots[i] = obj; if (obj.type !== "file") localFiles[i] = null; save(); broadcast(); renderSlots(); }
function move(i, d) {
  const j = i + d; if (j < 0 || j > 2) return;
  [state.slots[i], state.slots[j]] = [state.slots[j], state.slots[i]];
  [localFiles[i], localFiles[j]] = [localFiles[j], localFiles[i]];
  if (state.current === i) state.current = j; else if (state.current === j) state.current = i;
  save(); broadcast(); renderSlots();
}
function renderSlots() {
  const acts = [["url", "Set"], ["file", "📁"], ["camera", "📷"], ["screen", "🖥"], ["play", "▶"], ["up", "↑"], ["down", "↓"], ["clear", "✕"]];
  $("slots").innerHTML = state.slots.map((s, i) => `
    <div class="slot ${i === state.current ? "on" : ""}"><b>${i + 1}</b>
      <div><input data-url="${i}" placeholder="YouTube / .mp4 / .m3u8 URL" value="${s.type === "url" ? esc(s.url) : ""}">
      <small>${s.type ? esc(s.title || s.type) : "Empty slot"}</small>
      <div class="btns">${acts.map(([a, l]) => `<button data-a="${a}" data-i="${i}" title="${a}">${l}</button>`).join("")}</div></div>
    </div>`).join("");
}
$("slots").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const i = +b.dataset.i, a = b.dataset.a;
  if (a === "url") { const u = document.querySelector(`[data-url="${i}"]`).value.trim(); if (u) setSlot(i, { type: "url", url: u, title: ytId(u) ? "YouTube video" : u.split("/").pop() }); }
  else if (a === "file") { pickIdx = i; $("filePick").click(); }
  else if (a === "camera" || a === "screen") setSlot(i, { type: a, title: a === "camera" ? "Live camera" : "Screen share" });
  else if (a === "play") playSlot(i);
  else if (a === "up" || a === "down") move(i, a === "up" ? -1 : 1);
  else if (a === "clear") setSlot(i, {});
};
$("filePick").onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  setSlot(pickIdx, { type: "file", title: f.name }); localFiles[pickIdx] = f; e.target.value = "";
};
$("autoNext").onchange = (e) => (autoNext = e.target.checked);
$("stopAll").onclick = stopAll;
$("closeDrawer").onclick = () => ($("drawer").hidden = true);

/* ---------- admin login ---------- */
function openLogin() { if (isAdmin) { $("drawer").hidden = false; return; } $("pinModal").hidden = false; $("pin").focus(); }
$("adminBtn").onclick = openLogin;
$("pinCancel").onclick = () => ($("pinModal").hidden = true);
$("pinForm").onsubmit = (e) => {
  e.preventDefault();
  if ($("pin").value !== CONFIG.ADMIN_PIN) { $("pinErr").hidden = false; return; }
  $("pinModal").hidden = true; $("pin").value = ""; $("pinErr").hidden = true;
  isAdmin = true; $("unmute").hidden = true;
  if (peer) peer.destroy();           // leave viewer mode, become the host peer
  teardown(); $("idle").hidden = false; $("idle").firstElementChild.textContent = "Pick a slot and press ▶ to go live.";
  try { const s = JSON.parse(localStorage.getItem("p2p_slots")); if (s && s.length === 3) state.slots = s; } catch (_) {}
  startHost(); renderSlots(); $("drawer").hidden = false;
};
if (location.hash === "#admin" || /\/admin\/?$/.test(location.pathname)) openLogin();
window.addEventListener("hashchange", () => location.hash === "#admin" && openLogin());

// Everyone starts as a viewer. If PeerJS 1.5 failed to load/run (old TV engines),
// fall back to the older, more compatible PeerJS 1.3.2 build from cdnjs.
if (window.Peer) startViewer();
else {
  const f = document.createElement("script");
  f.src = "https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.3.2/peerjs.min.js";
  f.onload = f.onerror = startViewer;
  document.head.appendChild(f);
}
