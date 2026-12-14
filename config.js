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
 *  TURN_API_URL: easiest reliable setup. Free Metered account -> TURN Server -> copy the credentials API URL here;
 *                fresh relay credentials are then fetched automatically on every page load.
 *  PEER_SERVER : null = free PeerJS cloud signalling. To self-host (more reliable), run
 *                `npx peerjs --port 9000` on any host and set
 *                { host: "your.domain", port: 443, path: "/", secure: true }.
 * ===================================================================== */
const CONFIG = {
  ROOM_ID: "my-cinema-room-8841",
  ADMIN_PIN: "7489",
  MAX_BITRATE: 25000000,
  MIN_BITRATE: 300000,          // never go below this per viewer
  HOST_UPLOAD_BPS: 12000000,    // host upload shared between camera/file viewers (more viewers = lower quality each, never a failure)
  RELAY_FALLBACK: true,         // after failed attempts, viewers retry forcing the TURN relay (fixes mobile-data / CGNAT)
  TURN_API_URL: "",             // optional: Metered "credentials" URL, e.g. https://YOURAPP.metered.live/api/v1/turn/credentials?apiKey=KEY
  PEER_SERVER: null,
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
    // >>> replace with YOUR TURN credentials for best reliability <<<
    { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
    { urls: "turns:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" }, // TLS: passes strict firewalls
  ],
};
