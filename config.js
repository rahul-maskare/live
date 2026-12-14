/* =====================================================================
 * config.js - the ONLY file you need to edit.
 *
 *  ROOM_ID     : unique name for your stream. Same on every device (it is shared by all
 *                viewers because they load the same site).
 *  ADMIN_PIN   : admin password (client-side only: a light gate, not real security).
 *  ICE_SERVERS : STUN finds a direct path; TURN relays when a direct path is impossible
 *                (mobile data / CGNAT / strict Wi-Fi - very common in India).
 *                !! The shared demo TURN below is often busy. For reliable connections on
 *                !! every network, create a FREE account at https://www.metered.ca (or any TURN
 *                !! provider) and paste YOUR username/credential into the two TURN lines.
 *  PEER_SERVER : null = free PeerJS cloud signalling. To self-host (more reliable), run
 *                `npx peerjs --port 9000` on any host and set
 *                { host: "your.domain", port: 443, path: "/", secure: true }.
 * ===================================================================== */
const CONFIG = {
  ROOM_ID: "my-cinema-room-8841",
  ADMIN_PIN: "7489",
  MAX_BITRATE: 25000000,
  PEER_SERVER: null,
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
    // >>> replace with YOUR TURN credentials for best reliability <<<
    { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  ],
};
