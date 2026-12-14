/* =====================================================================
 * links.js - turns ANY pasted video link into something viewers can play.
 *   kind "iframe" : embeddable player page (YouTube, Facebook, Vimeo, Dailymotion, Google Drive)
 *   kind "hls"    : .m3u8 live/VOD stream (played with HLS.js)
 *   kind "video"  : direct media file (.mp4 .webm .mov .m4v .mp3 ...)
 *   kind "auto"   : unknown site - tried as a video file first, then as an embedded page
 * Every viewer loads the link itself, so link videos scale to unlimited viewers.
 * Note: a site can refuse to be embedded (e.g. private Facebook videos); that is the site's rule.
 * ===================================================================== */
(function (root) {
  "use strict";
  const ytId = (u) => (u.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/) || [])[1] || null;
  function parseLink(raw) {
    let u = String(raw || "").trim(); if (!u) return { kind: "none", label: "" };
    if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = "https://" + u;
    let m;
    if ((m = ytId(u))) return { kind: "iframe", label: "YouTube", yt: true, src: "https://www.youtube-nocookie.com/embed/" + m + "?autoplay=1&rel=0&modestbranding=1&enablejsapi=1" };
    if (/^https?:\/\/(?:[\w-]+\.)*(?:facebook\.com|fb\.watch|fb\.com)(?:\/|$)/i.test(u))
      return { kind: "iframe", label: "Facebook", src: "https://www.facebook.com/plugins/video.php?href=" + encodeURIComponent(u) + "&show_text=false&autoplay=true&allowfullscreen=true&width=1280" };
    if ((m = (u.match(/vimeo\.com\/(?:.*\/)?(\d+)/) || [])[1])) return { kind: "iframe", label: "Vimeo", src: "https://player.vimeo.com/video/" + m + "?autoplay=1" };
    if ((m = (u.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-z0-9]+)/i) || [])[1])) return { kind: "iframe", label: "Dailymotion", src: "https://www.dailymotion.com/embed/video/" + m + "?autoplay=1" };
    if ((m = (u.match(/drive\.google\.com\/file\/d\/([\w-]+)/) || [])[1])) return { kind: "iframe", label: "Google Drive", src: "https://drive.google.com/file/d/" + m + "/preview" };
    if (/\.m3u8(\?|#|$)/i.test(u)) return { kind: "hls", label: "Live stream (HLS)", src: u };
    if (/\.(mp4|webm|ogv|ogg|mov|m4v|mp3|aac|m4a|wav)(\?|#|$)/i.test(u)) return { kind: "video", label: "Direct video", src: u };
    return { kind: "auto", label: "Web link", src: u };
  }
  root.parseLink = parseLink;
  if (typeof module !== "undefined" && module.exports) module.exports = { parseLink };
})(typeof window !== "undefined" ? window : globalThis);
