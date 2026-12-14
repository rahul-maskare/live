/* =====================================================================
 * Serverless P2P Live Stream (PeerJS / WebRTC)
 *
 *  - Admin registers on the free PeerJS cloud with the fixed id ROOM_ID + "-host".
 *  - Viewers connect to it with a DataConnection and get the queue state live.
 *  - File / camera / screen sources are sent as direct WebRTC MediaStreams.
 *
 * SETUP: 1) change ROOM_ID (same on every device)  2) change ADMIN_PIN
 *  3) replace the shared demo TURN with your own free metered.ca credentials.
 * ADMIN: open  index.html#admin  (or tap "Admin Panel").
 * OPTIONAL FIREBASE: mirror pub() to firebase.database().ref("rooms/"+ROOM_ID)
 *  so viewers can see the queue while the admin is offline.
 * ===================================================================== */
const CONFIG = {
  ROOM_ID: "my-cinema-room-8841",
  ADMIN_PIN: "7489",
  MAX_BITRATE: 25000000,
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  ],
};

const HOST_ID = CONFIG.ROOM_ID + "-host";
const $ = (id) => document.getElementById(id);
const player = $("player"), yt = $("yt");

let isAdmin = false, peer = null, hostConn = null, hls = null;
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

/* ---------- VIEWER ---------- */
function startViewer() {
  if (!window.RTCPeerConnection || !window.Peer) {
    setStatus("Unsupported browser", "wait"); $("idle").hidden = false;
    $("idle").firstElementChild.textContent = "WebRTC: " + (window.RTCPeerConnection ? "yes" : "NO") + ", PeerJS: " + (window.Peer ? "yes" : "NO") + ". " +
      (window.RTCPeerConnection ? "The PeerJS library could not load (network/blocked CDN?)." : "This browser has no WebRTC. Update Android System WebView / Chrome, or use Chrome, Puffin or TV Bro.");
    return;
  }
  setStatus("Connecting…", "wait");
  peer = new Peer({ config: { iceServers: CONFIG.ICE_SERVERS } });
  peer.on("open", connectHost);
  peer.on("call", (call) => {
    const seq = (call.metadata && call.metadata.seq) || 0;
    if (seq < lastSeq) return call.close();
    lastSeq = seq; call.answer();
    call.on("stream", (s) => {
      showStream(s);
      try { call.peerConnection.getReceivers().forEach((r) => { if ("playoutDelayHint" in r) r.playoutDelayHint = 0.1; if ("jitterBufferTarget" in r) r.jitterBufferTarget = 50; }); } catch (_) {} // lower latency
    });
  });
  peer.on("disconnected", () => { setStatus("Reconnecting…", "wait"); try { peer.reconnect(); } catch (_) {} });
  peer.on("error", (e) => {
    if (e.type === "peer-unavailable") { setStatus("Waiting for Host", "wait"); setTimeout(connectHost, 1500); }
    else setTimeout(connectHost, 3000);
  });
}
function connectHost() {
  if (isAdmin || !peer || peer.destroyed || !peer.open) return;
  hostConn = peer.connect(HOST_ID, { reliable: true });
  hostConn.on("open", () => setStatus("Live", "live"));
  hostConn.on("data", onHostMsg);
  hostConn.on("close", () => { setStatus("Reconnecting…", "wait"); setTimeout(connectHost, 1500); });
}
function onHostMsg(m) {
  if (m.t === "ctl") { if (curType === "url") applyCtl(m.a, m.v); return; } // admin video controls (link videos only)
  $("count").textContent = m.viewers;
  applyMirror(m);
  if (m.seq !== lastSeq) { lastSeq = m.seq; showItem(m.slots[m.current]); }
}

/* ---------- ADMIN / HOST ---------- */
const pub = () => ({ slots: state.slots, current: state.current, seq: state.seq, viewers: conns.size, mirror: state.mirror });
function broadcast() { $("count").textContent = conns.size; conns.forEach((c) => c.open && c.send(pub())); }

function startHost() {
  peer = new Peer(HOST_ID, { config: { iceServers: CONFIG.ICE_SERVERS } });
  peer.on("open", () => setStatus("Hosting", "live"));
  peer.on("error", (e) => {
    if (e.type === "unavailable-id") { setStatus("Room already hosted", "wait"); toast("Another admin session already hosts this room. Wait ~30s if you just refreshed."); }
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
  setTimeout(() => { // high bitrate cap, prefer resolution
    try {
      call.peerConnection.getSenders().forEach((s) => {
        if (!s.track || s.track.kind !== "video") return;
        s.track.contentHint = "detail";
        const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = CONFIG.MAX_BITRATE; p.degradationPreference = "maintain-resolution";
        s.setParameters(p).catch(() => {});
      });
    } catch (_) {}
  }, 400);
}
function stopLive() {
  calls.forEach((c) => c.close()); calls.clear();
  if (rawStream) { rawStream.getTracks().forEach((t) => t.stop()); rawStream = null; }
  liveStream = null;
  if (srcNode) { try { srcNode.disconnect(); } catch (_) {} srcNode = null; }
}
const camConstraints = (f, exact) => ({ facingMode: exact ? { exact: f } : { ideal: f }, width: { ideal: 1920 }, height: { ideal: 1080 } });

/* ---- audio: everything sent to viewers goes through one Web Audio graph, so camera mic,
   screen audio and video-file sound all reach viewers, with volume / mute control ---- */
function audioInit() {
  if (actx) return;
  actx = new (window.AudioContext || window.webkitAudioContext)();
  dest = actx.createMediaStreamDestination(); sendGain = actx.createGain(); monGain = actx.createGain();
  sendGain.connect(dest); monGain.connect(actx.destination);          // viewers / admin's own speakers
  meterAn = actx.createAnalyser(); meterAn.fftSize = 256; sendGain.connect(meterAn);
  applyGains();
}
function routeAudio(node, monitor) { // monitor = let the admin hear it too (not for the mic: echo)
  audioInit();
  if (srcNode) { try { srcNode.disconnect(); } catch (_) {} }
  srcNode = node; node.connect(sendGain); if (monitor) node.connect(monGain);
}
async function getCam(f) {
  const v = camConstraints(f);
  try { return await navigator.mediaDevices.getUserMedia({ video: v, audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) {
    if (["NotAllowedError", "NotFoundError", "OverconstrainedError"].includes(e.name)) { toast("Microphone unavailable: streaming video without sound"); return navigator.mediaDevices.getUserMedia({ video: v }); }
    throw e;
  }
}
async function playSlot(i) {
  const it = state.slots[i]; if (!it || !it.type) return;
  if (it.type === "file" && !localFiles[i]) return toast("Select the video file again: browsers can't keep local files after a reload.");
  audioInit(); actx.resume(); // inside the click, so the browser allows audio
  stopLive(); teardown(); $("idle").hidden = true; $("unmute").hidden = true; $("loopCk").checked = false; ytPaused = false;
  try {
    if (it.type === "url") showItem(it);
    else if (it.type === "file") {
      fileVid.hidden = false; player.hidden = true; fileVid.muted = false; fileVid.volume = 1;
      fileVid.src = URL.createObjectURL(localFiles[i]); await fileVid.play();
      rawStream = (fileVid.captureStream || fileVid.mozCaptureStream).call(fileVid);
      if (!fileVid._n) fileVid._n = actx.createMediaElementSource(fileVid); // reliable file audio
      routeAudio(fileVid._n, true);
    } else {
      rawStream = it.type === "camera" ? await getCam(it.facing || "user") : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const at = rawStream.getAudioTracks();
      if (at.length) routeAudio(actx.createMediaStreamSource(new MediaStream(at)), false);
      else toast(it.type === "screen" ? "No audio shared. Tick “Share audio” in the picker." : "No microphone audio captured");
      rawStream.getVideoTracks()[0].onended = stopAll;
    }
    if (rawStream) liveStream = new MediaStream([...rawStream.getVideoTracks(), ...dest.stream.getAudioTracks()]);
    if (liveStream && (it.type === "camera" || it.type === "screen")) { player.muted = true; player.srcObject = liveStream; player.play().catch(() => {}); }
  } catch (e) { toast("Could not start this source: " + e.message); stopLive(); return; }
  curType = it.type; state.current = i; state.seq++;
  applyMirror(state); broadcast();
  if (liveStream) conns.forEach((_, id) => callViewer(id));
  renderSlots();
}
/* Flip front/back camera while live: swap the video track inside existing calls (no reconnect) */
async function flipCamera() {
  const it = state.slots[state.current];
  if (!liveStream || !it || it.type !== "camera") return;
  const old = liveStream.getVideoTracks()[0], from = it.facing || "user", to = from === "user" ? "environment" : "user";
  old.stop(); // most phones can't open two cameras at once
  let nt;
  try {
    try { nt = (await navigator.mediaDevices.getUserMedia({ video: camConstraints(to, true) })).getVideoTracks()[0]; it.facing = to; }
    catch (_) { toast("That camera isn't available"); nt = (await navigator.mediaDevices.getUserMedia({ video: camConstraints(from) })).getVideoTracks()[0]; }
  } catch (e) { toast("Camera error: " + e.message); return stopAll(); }
  nt.contentHint = "detail"; nt.onended = stopAll;
  liveStream.removeTrack(old); liveStream.addTrack(nt); rawStream.removeTrack(old); rawStream.addTrack(nt);
  calls.forEach((c) => { try { c.peerConnection.getSenders().forEach((s) => { if (s.track && s.track.kind === "video") s.replaceTrack(nt); }); } catch (_) {} });
  player.srcObject = liveStream; player.play().catch(() => {});
  broadcast(); renderSlots();
}
function playNext() {
  for (let i = state.current + 1; i < 3; i++) if (state.slots[i].type) return playSlot(i);
  stopAll();
}
function stopAll() { stopLive(); teardown(); $("idle").hidden = false; state.current = -1; state.seq++; applyMirror(state); broadcast(); renderSlots(); }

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
function refreshCtrl() {
  const it = state.slots[state.current], t = isAdmin && it ? it.type : null, live = !!liveStream;
  const show = (id, f) => ($(id).hidden = !f);
  show("ctrl", !!t); show("flipFab", t === "camera" && live);
  if (!t) { clearInterval(meterTimer); meterTimer = 0; return; }
  const yTube = t === "url" && !yt.hidden, media = t === "file" || t === "url";
  show("audioRow", live); show("volRow", live); show("avRow", live); show("monRow", media);
  show("vidCtl", media); show("seekRow", !yTube); show("camRow", t === "camera" && live); show("mirrorRow", t === "camera");
  const vt = live && liveStream.getVideoTracks()[0]; if (vt) $("vidBtn").textContent = vt.enabled ? "🙈 Hide video" : "👁 Show video";
  if (live && !meterTimer) meterTimer = setInterval(drawMeter, 120);
  if (!live) { clearInterval(meterTimer); meterTimer = 0; }
}
function renderSlots() {
  $("slots").innerHTML = state.slots.map((s, i) => {
    const t = s.type, sel = (k) => (t === k ? "sel" : "");
    return `<div class="slot ${i === state.current ? "on" : ""}">
      <div class="top"><b>${i + 1}</b><span class="title">${t ? esc(s.title || t) : "Empty slot"}</span>${i === state.current ? '<span class="chip">Live</span>' : ""}</div>
      <div class="row"><input data-url="${i}" placeholder="Paste YouTube / .mp4 / .m3u8 link" value="${t === "url" ? esc(s.url) : ""}"><button data-a="url" data-i="${i}" class="${sel("url")}">Set</button></div>
      <div class="row">
        <button data-a="file" data-i="${i}" class="${sel("file")}">📁 File</button>
        <button data-a="camera" data-i="${i}" class="${sel("camera")}">📷 Camera</button>
        <button data-a="screen" data-i="${i}" class="${sel("screen")}">🖥 Screen</button></div>
      ${t === "camera" ? `<div class="row"><button data-a="facing" data-i="${i}">🔄 ${s.facing === "environment" ? "Back" : "Front"} camera: tap to switch</button></div>` : ""}
      <div class="row"><button class="go" data-a="play" data-i="${i}">▶ Go live</button>
        <button data-a="up" data-i="${i}" aria-label="Move up">↑</button><button data-a="down" data-i="${i}" aria-label="Move down">↓</button><button data-a="clear" data-i="${i}" aria-label="Clear">✕</button></div>
    </div>`;
  }).join("");
  refreshCtrl();
}
$("slots").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const i = +b.dataset.i, a = b.dataset.a;
  if (a === "url") { const u = document.querySelector(`[data-url="${i}"]`).value.trim(); if (u) setSlot(i, { type: "url", url: u, title: ytId(u) ? "YouTube video" : u.split("/").pop() }); }
  else if (a === "file") { pickIdx = i; $("filePick").click(); }
  else if (a === "camera") setSlot(i, { type: "camera", title: "Live camera", facing: "user" });
  else if (a === "screen") setSlot(i, { type: "screen", title: "Screen share" });
  else if (a === "facing") {
    if (i === state.current && liveStream) flipCamera();
    else { state.slots[i].facing = state.slots[i].facing === "environment" ? "user" : "environment"; broadcast(); renderSlots(); }
  }
  else if (a === "play") playSlot(i);
  else if (a === "up" || a === "down") move(i, a === "up" ? -1 : 1);
  else if (a === "clear") setSlot(i, {});
};
$("filePick").onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  setSlot(pickIdx, { type: "file", title: f.name }); localFiles[pickIdx] = f; e.target.value = "";
};
$("autoNext").onchange = (e) => (autoNext = e.target.checked);
$("mirrorCk").onchange = (e) => { state.mirror = e.target.checked; applyMirror(state); broadcast(); };
$("flipBtn").onclick = flipCamera; $("flipFab").onclick = flipCamera;
$("stopAll").onclick = stopAll;

/* ---------- live controls ---------- */
const meterBuf = new Uint8Array(256), fmt = (t) => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
function drawMeter() { if (!meterAn) return; meterAn.getByteTimeDomainData(meterBuf); let m = 0; for (let i = 0; i < 256; i++) m = Math.max(m, Math.abs(meterBuf[i] - 128)); $("meterI").style.width = Math.min(100, (m / 128) * 150) + "%"; }
function applyGains() { if (sendGain) sendGain.gain.value = $("muteBtn").dataset.m === "1" ? 0 : $("sendVol").value / 100; }
const ytCmd = (func, args) => yt.contentWindow && yt.contentWindow.postMessage(JSON.stringify({ event: "command", func, args: args || [] }), "*");
const mediaEl = () => (!fileVid.hidden ? fileVid : !player.hidden ? player : null);
function applyCtl(a, v) { // runs on the admin AND on viewers (link videos)
  if (!yt.hidden) { if (a === "play") ytCmd("playVideo"); else if (a === "pause") ytCmd("pauseVideo"); return; }
  const el = mediaEl(); if (!el) return;
  if (a === "play") el.play().catch(() => {}); else if (a === "pause") el.pause();
  else if (a === "seek") el.currentTime = v; else if (a === "loop") el.loop = !!v;
}
function ctl(a, v) { applyCtl(a, v); conns.forEach((c) => c.open && c.send({ t: "ctl", a, v })); }
const skipBy = (d) => { const el = mediaEl(); if (el && isFinite(el.duration)) ctl("seek", Math.min(el.duration, Math.max(0, el.currentTime + d))); };
$("sendVol").oninput = applyGains;
$("muteBtn").onclick = () => { const b = $("muteBtn"); b.dataset.m = b.dataset.m === "1" ? "0" : "1"; b.textContent = b.dataset.m === "1" ? "🔇 Unmute audio" : "🎤 Mute audio"; applyGains(); };
$("monVol").oninput = () => { const v = $("monVol").value / 100; if (monGain) monGain.gain.value = v; player.volume = v; ytCmd("setVolume", [v * 100]); };
$("vidBtn").onclick = () => { const t = liveStream && liveStream.getVideoTracks()[0]; if (t) { t.enabled = !t.enabled; $("vidBtn").textContent = t.enabled ? "🙈 Hide video" : "👁 Show video"; } };
$("back10").onclick = () => skipBy(-10); $("fwd10").onclick = () => skipBy(10);
$("playPause").onclick = () => { const el = mediaEl(), was = el ? el.paused : ytPaused; if (!el) ytPaused = !was; ctl(was ? "play" : "pause"); };
$("seek").oninput = () => (dragging = true);
$("seek").onchange = () => { dragging = false; const el = mediaEl(); if (el && isFinite(el.duration)) ctl("seek", ($("seek").value / 1000) * el.duration); };
$("loopCk").onchange = (e) => ctl("loop", e.target.checked);
fileVid.onended = () => { if (isAdmin && autoNext && !fileVid.loop) playNext(); };
setInterval(() => { // progress bar
  if (!isAdmin || $("vidCtl").hidden) return;
  const el = mediaEl(); if (!el || !isFinite(el.duration)) return;
  if (!dragging) $("seek").value = (el.currentTime / el.duration) * 1000;
  $("timeLbl").textContent = fmt(el.currentTime) + " / " + fmt(el.duration);
}, 500);
/* viewer mute button */
$("volBtn").onclick = () => { vmuted = !vmuted; player.muted = vmuted; ytCmd(vmuted ? "mute" : "unMute"); $("volBtn").textContent = vmuted ? "🔇" : "🔊"; };
$("closeDrawer").onclick = () => ($("drawer").hidden = true);

/* ---------- admin login ---------- */
function openLogin() { if (isAdmin) { $("drawer").hidden = false; return; } $("pinModal").hidden = false; $("pin").focus(); }
$("adminBtn").onclick = openLogin;
$("pinCancel").onclick = () => ($("pinModal").hidden = true);
$("pinForm").onsubmit = (e) => {
  e.preventDefault();
  if ($("pin").value !== CONFIG.ADMIN_PIN) { $("pinErr").hidden = false; return; }
  $("pinModal").hidden = true; $("pin").value = ""; $("pinErr").hidden = true;
  isAdmin = true; $("unmute").hidden = true; $("volBtn").hidden = true;
  if (peer) peer.destroy();
  teardown(); $("idle").hidden = false; $("idle").firstElementChild.textContent = "Pick a slot and press Go live.";
  try { const s = JSON.parse(localStorage.getItem("p2p_slots")); if (s && s.length === 3) state.slots = s; } catch (_) {}
  startHost(); renderSlots(); $("drawer").hidden = false;
};
if (location.hash === "#admin" || /\/admin\/?$/.test(location.pathname)) openLogin();
window.addEventListener("hashchange", () => location.hash === "#admin" && openLogin());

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
