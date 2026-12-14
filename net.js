/* =====================================================================
 * net.js - resilient PeerJS signalling layer (no DOM; unit-tested in test/net.test.js)
 *
 * Fixes the "not connected until I refresh" problems:
 *  - viewers retry forever (back-off) until the host appears, with a connect timeout
 *  - heartbeat (ping/pong) detects silently dead links on both sides
 *  - lost signalling server connection is re-established automatically
 *  - viewers ASK for the video stream ("want") and retry until it arrives
 *  - host re-claims its fixed ID after a reload / ghost registration
 * ===================================================================== */
(function (root) {
  "use strict";
  const G = { setTimeout: (f, m) => setTimeout(f, m), clearTimeout: (i) => clearTimeout(i), setInterval: (f, m) => setInterval(f, m), clearInterval: (i) => clearInterval(i), now: () => Date.now() };
  const safe = (f) => { try { f(); } catch (e) { /* ignore */ } };

  /* ------------------------------ VIEWER ------------------------------ */
  class ViewerNet {
    constructor(o) {
      this.Peer = o.Peer; this.hostId = o.hostId; this.peerOpts = o.peerOpts || {}; this.h = o.handlers || {}; this.T = o.timers || G;
      this.peer = null; this.conn = null; this.call = null; this.streamOk = false; this.wanted = false;
      this.stopped = false; this.connecting = false; this.backoff = 500; this.rx = 0; this.t = {}; this.attempt = 0;
    }
    log(m) { this.h.onLog && this.h.onLog("viewer: " + m); }
    status(t, c) { this.h.onStatus && this.h.onStatus(t, c); }
    later(k, f, ms) { this.T.clearTimeout(this.t[k]); this.t[k] = this.T.setTimeout(() => { this.t[k] = null; f(); }, ms); }
    connOpen() { return !!(this.conn && this.conn.open); }
    start() { this.stopped = false; this.createPeer(); }
    stop() {
      this.stopped = true;
      Object.keys(this.t).forEach((k) => { this.T.clearTimeout(this.t[k]); this.T.clearInterval(this.t[k]); });
      this.dropConn(); const p = this.peer; this.peer = null; p && safe(() => p.destroy());
    }
    /* full reset: new peer, new ICE attempt (used by the app watchdog) */
    hardReset() { if (this.stopped) return; this.backoff = 500; this.log("hard reset"); this.createPeer(); }
    /* call when the browser says we are online / the tab is visible again */
    reconnectNow() {
      if (this.stopped) return; this.backoff = 500;
      if (!this.peer || this.peer.destroyed) return this.createPeer();
      if (this.peer.disconnected) safe(() => this.peer.reconnect());
      if (!this.connOpen()) this.connectHost();
    }
    createPeer() {
      if (this.stopped) return;
      const old = this.peer; this.peer = null; old && safe(() => old.destroy());
      this.dropConn(); this.streamOk = false;
      this.status("Connecting…", "wait"); this.log("creating peer");
      const opts = typeof this.peerOpts === "function" ? this.peerOpts(this.attempt) : this.peerOpts; this.attempt++; // function form lets the app switch ICE policy per attempt
      const p = (this.peer = new this.Peer(opts));
      const mine = () => p === this.peer && !this.stopped;
      p.on("open", () => { if (mine()) { this.log("signalling open"); this.connectHost(); } });
      p.on("call", (c) => { if (mine()) this.onCall(c); });
      p.on("disconnected", () => {
        if (!mine()) return; this.log("signalling lost");
        if (!this.connOpen()) this.status("Reconnecting…", "wait");
        const rc = () => { if (!mine() || p.destroyed || !p.disconnected) return; safe(() => p.reconnect()); this.later("rc", rc, 3000); };
        this.later("rc", rc, 1500);
      });
      p.on("close", () => { if (mine()) this.later("peer", () => this.createPeer(), 1500); });
      p.on("error", (e) => {
        if (!mine()) return; const t = e && e.type; this.log("peer error: " + t);
        if (t === "peer-unavailable") { this.dropConn(); this.status("Waiting for Host", "wait"); this.scheduleConnect(); }
        else if (!this.connOpen()) { if (p.destroyed) this.later("peer", () => this.createPeer(), 2000); else if (p.open) this.scheduleConnect(); }
      });
    }
    scheduleConnect() {
      if (this.t.conn) return;
      this.later("conn", () => this.connectHost(), this.backoff);
      this.backoff = Math.min(Math.round(this.backoff * 1.6), 4000);
    }
    connectHost() {
      if (this.stopped || !this.peer || this.peer.destroyed || !this.peer.open) return;
      if (this.connOpen() || this.connecting) return;
      const p = this.peer; let conn;
      try { conn = p.connect(this.hostId, { reliable: true }); } catch (e) { this.scheduleConnect(); return; }
      this.conn = conn; this.connecting = true; this.log("connecting to host");
      this.later("open", () => {                       // never wait forever for a handshake
        if (this.conn === conn && !conn.open) { this.log("connect timeout"); this.dropConn(); this.status("Reconnecting…", "wait"); this.scheduleConnect(); }
      }, 9000);
      conn.on("open", () => {
        if (this.conn !== conn) return;
        this.connecting = false; this.T.clearTimeout(this.t.open); this.backoff = 500; this.rx = this.T.now();
        this.log("connected"); this.status("Live", "live"); this.startHb();
        if (this.wanted && !this.streamOk) this.requestStream();
        this.h.onOpen && this.h.onOpen();
      });
      conn.on("data", (m) => {
        if (this.conn !== conn) return; this.rx = this.T.now();
        if (m && m.t === "pong") { this.h.onCount && this.h.onCount(m.n); return; }
        this.h.onMessage && this.h.onMessage(m);
      });
      const lost = (why) => { if (this.conn !== conn) return; this.log("link lost: " + why); this.dropConn(); this.status("Reconnecting…", "wait"); this.scheduleConnect(); };
      conn.on("close", () => lost("closed")); conn.on("error", () => lost("error"));
    }
    dropConn() { const c = this.conn; this.conn = null; this.connecting = false; this.stopHb(); this.T.clearTimeout(this.t.open); c && safe(() => c.close()); }
    stopHb() { this.T.clearInterval(this.t.hb); this.t.hb = null; }
    startHb() {
      this.stopHb();
      this.t.hb = this.T.setInterval(() => {
        if (!this.connOpen()) return;
        if (this.T.now() - this.rx > 12000) { this.log("heartbeat timeout"); this.dropConn(); this.status("Reconnecting…", "wait"); this.scheduleConnect(); return; }
        this.send({ t: "ping" });
      }, 4000);
    }
    send(m) { safe(() => this.conn && this.conn.open && this.conn.send(m)); }
    /* ---- media: the viewer asks for the stream and keeps asking until it arrives ---- */
    onCall(call) {
      this.log("incoming call"); call.answer();
      const prev = this.call; this.call = call;
      call.on("stream", (s) => {
        if (this.call !== call) return;
        if (this.h.onStream && this.h.onStream(s, call.metadata || {}, call) === false) { safe(() => call.close()); return; }
        this.streamOk = true; this.T.clearTimeout(this.t.want); this.log("stream received");
        if (prev && prev !== call) safe(() => prev.close());
      });
      call.on("close", () => { if (this.call === call) { this.streamOk = false; if (this.wanted) this.requestStream(); } });
      call.on("error", () => { if (this.call === call) this.streamOk = false; });
    }
    wantStream() { this.wanted = true; this.streamOk = false; this.requestStream(); }
    stopWanting() { this.wanted = false; this.T.clearTimeout(this.t.want); }
    requestStream() {
      if (!this.wanted || this.streamOk || this.stopped) return;
      this.log("asking host for stream"); this.send({ t: "want" });
      this.later("want", () => this.requestStream(), 5000);
    }
  }

  /* ------------------------------- HOST ------------------------------- */
  class HostNet {
    constructor(o) {
      this.Peer = o.Peer; this.hostId = o.hostId; this.peerOpts = o.peerOpts || {}; this.h = o.handlers || {}; this.T = o.timers || G;
      this.conns = o.conns || new Map(); this.peer = null; this.stopped = false; this.taken = 0; this.t = {};
    }
    log(m) { this.h.onLog && this.h.onLog("host: " + m); }
    status(t, c) { this.h.onStatus && this.h.onStatus(t, c); }
    later(k, f, ms) { this.T.clearTimeout(this.t[k]); this.t[k] = this.T.setTimeout(() => { this.t[k] = null; f(); }, ms); }
    start() { this.stopped = false; this.claim(); this.T.clearInterval(this.t.reap); this.t.reap = this.T.setInterval(() => this.reap(), 5000); }
    stop() {
      this.stopped = true; Object.keys(this.t).forEach((k) => { this.T.clearTimeout(this.t[k]); this.T.clearInterval(this.t[k]); });
      this.conns.forEach((c) => safe(() => c.close())); this.conns.clear();
      const p = this.peer; this.peer = null; p && safe(() => p.destroy());
    }
    count() { this.h.onViewers && this.h.onViewers(this.conns.size); }
    reap() { // drop viewers that vanished without a close event (closed tab, lost network)
      const now = this.T.now(); let n = 0;
      this.conns.forEach((c, id) => { if (now - (c.rx || 0) > 15000) { this.conns.delete(id); safe(() => c.close()); n++; } });
      if (n) { this.log("removed " + n + " dead viewer(s)"); this.count(); }
    }
    claim() {
      if (this.stopped) return;
      this.status("Starting host…", "wait");
      const p = (this.peer = new this.Peer(this.hostId, this.peerOpts));
      this.h.onPeer && this.h.onPeer(p);
      const mine = () => p === this.peer && !this.stopped;
      p.on("open", () => { if (!mine()) return; this.taken = 0; this.log("registered as host"); this.status("Hosting", "live"); this.h.onReady && this.h.onReady(); });
      p.on("disconnected", () => {
        if (!mine()) return; this.log("signalling lost"); this.status("Host reconnecting…", "wait");
        const rc = () => { if (!mine() || !p.disconnected) return; if (p.destroyed) return this.claim(); safe(() => p.reconnect()); this.later("rc", rc, 3000); };
        this.later("rc", rc, 1500);
      });
      p.on("close", () => { if (mine()) this.later("claim", () => this.claim(), 2000); });
      p.on("error", (e) => {
        if (!mine()) return; const t = e && e.type; this.log("peer error: " + t);
        if (t === "unavailable-id") {
          this.taken++; this.status(this.taken > 4 ? "Room in use by another admin tab" : "Reclaiming room…", "wait");
          this.peer = null; safe(() => p.destroy());
          this.h.onTaken && this.h.onTaken(this.taken); // someone already owns the host id: live host or ghost
          this.later("claim", () => this.claim(), Math.min(2000 + this.taken * 500, 6000));
        }
      });
      p.on("connection", (c) => { if (mine()) this.onConn(c); });
    }
    onConn(conn) {
      conn.on("open", () => {
        const old = this.conns.get(conn.peer); if (old && old !== conn) safe(() => old.close());
        conn.rx = this.T.now(); this.conns.set(conn.peer, conn); this.log("viewer joined"); this.count();
        this.h.onJoin && this.h.onJoin(conn);
      });
      conn.on("data", (m) => {
        conn.rx = this.T.now(); if (!m) return;
        if (m.t === "ping") { safe(() => conn.send({ t: "pong", n: this.conns.size })); return; }
        if (m.t === "want") { this.log("stream requested"); this.h.onWant && this.h.onWant(conn.peer); return; }
        this.h.onMessage && this.h.onMessage(conn.peer, m);
      });
      const gone = () => { if (this.conns.get(conn.peer) === conn) { this.conns.delete(conn.peer); this.log("viewer left"); this.count(); } };
      conn.on("close", gone); conn.on("error", gone);
    }
  }

  root.ViewerNet = ViewerNet; root.HostNet = HostNet;
  if (typeof module !== "undefined" && module.exports) module.exports = { ViewerNet, HostNet };
})(typeof window !== "undefined" ? window : globalThis);
