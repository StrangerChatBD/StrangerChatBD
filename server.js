const express = require("express");
const compression = require("compression");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const yts = require("yt-search");
const ai = require("./ai");
const AI_WAIT_MS = 10000;

const app = express();
app.set("trust proxy", 1);
// Compress HTML, JSON, scripts, stylesheets and other text assets for faster mobile loading.
app.use(compression({ threshold: 1024 }));
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 8000, maxHttpBufferSize: 900000 });

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: false }));

/* ---------- Settings ---------- */
const SITE_NAME = "StrangerChatBD";
const EMOJIS = ["👍", "❤️", "🙂", "😄", "😢", "😮", "😡"];
const SUSPEND_MS = 15 * 60 * 1000;
const SUSPEND_MIN = Math.round(SUSPEND_MS / 60000);
const MAX_STRIKES = 5;
const RECOVERY_MS = 30 * 1000; // how long a dropped chat is held open for the user to come back
const STRIKE_TTL_MS = 24 * 60 * 60 * 1000;
const FIRST_REPORT_LIMIT = 15;
const NEXT_REPORT_LIMIT = 10;
const ADMIN_KEY = process.env.ADMIN_KEY || "";

const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || "";
const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || "";
const TURNSTILE_HOSTNAMES = (process.env.TURNSTILE_HOSTNAME || "")
  .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

const verifiedSessions = new Map();

/* ---------- Simple IP rate limit for verification ---------- */
const verifyHits = new Map();
function tooManyVerifies(ip) {
  const now = Date.now();
  let h = verifyHits.get(ip);
  if (!h || h.reset < now) {
    h = { n: 0, reset: now + 60 * 1000 };
    verifyHits.set(ip, h);
  }
  h.n++;
  return h.n > 20;
}

/* ---------- Turnstile verify ---------- */
app.post("/api/turnstile/verify", async (req, res) => {
  if (tooManyVerifies(req.ip)) {
    return res.status(429).json({ success: false, error: "Too many attempts. Wait a minute." });
  }
  const token = req.body && req.body.token;
  if (!TURNSTILE_SECRET_KEY || !TURNSTILE_SITE_KEY || !TURNSTILE_HOSTNAMES.length) {
    return res.status(503).json({ success: false, error: "Verification is not configured." });
  }
  if (typeof token !== "string" || !token || token.length > 2048) {
    return res.status(400).json({ success: false, error: "Missing verification token." });
  }
  try {
    const verifyResponse = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: TURNSTILE_SECRET_KEY, response: token }),
      signal: AbortSignal.timeout(8000)
    });
    const verification = await verifyResponse.json();
    if (!verification.success ||
        !TURNSTILE_HOSTNAMES.includes(String(verification.hostname || "").toLowerCase()) ||
        verification.action !== "enter") {
      return res.status(403).json({ success: false, error: "Verification rejected." });
    }
    const ticket = crypto.randomUUID();
    verifiedSessions.set(ticket, Date.now() + 30 * 60 * 1000);
    return res.json({ success: true, ticket });
  } catch (error) {
    console.error("Turnstile verification error:", error.message);
    return res.status(502).json({ success: false, error: "Verification service unavailable." });
  }
});

/* ---------- Pages ---------- */
let indexCache = null;
function getIndex() {
  if (!indexCache) {
    const publicIndex = path.join(__dirname, "public", "index.html");
    const rootIndex = path.join(__dirname, "index.html");
    const indexPath = fs.existsSync(publicIndex) ? publicIndex : rootIndex;
    indexCache = fs.readFileSync(indexPath, "utf8")
      .replace(/__TURNSTILE_SITE_KEY__/g, TURNSTILE_SITE_KEY);
  }
  return indexCache;
}
app.get("/", (req, res) => {
  try {
    res.type("html").send(getIndex());
  } catch (e) {
    console.error("Cannot read index.html:", e.message);
    res.status(500).send(SITE_NAME + " is starting. Please refresh.");
  }
});
for (const page of ["terms", "privacy"]) {
  app.get("/" + page, (req, res) => {
    const inPublic = path.join(__dirname, "public", page + ".html");
    res.sendFile(fs.existsSync(inPublic) ? inPublic : path.join(__dirname, page + ".html"));
  });
}
app.get("/index.html", (req, res) => res.redirect("/"));
app.get("/profile/:uid", (req, res) => {
  const uid = String(req.params.uid || "");
  if (!/^[a-z0-9]{8,40}$/i.test(uid)) return res.status(404).send("Profile not found");
  const isOnline = online.has(uid);
  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#4f46e5"><title>StrangerChatBD profile</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:linear-gradient(145deg,#dfe7ff,#f1e6ff);font:16px system-ui;color:#172033}.card{width:min(88vw,380px);background:#fff;border-radius:24px;padding:28px;text-align:center;box-shadow:0 18px 55px #26315a22}.avatar{width:76px;height:76px;margin:auto;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#4f46e5,#ec4899);color:white;font-size:32px}.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:${isOnline ? '#16a34a' : '#94a3b8'};margin-right:6px}a{display:block;margin-top:20px;padding:13px;border-radius:13px;background:#5548e8;color:#fff;text-decoration:none;font-weight:700}</style></head><body><main class="card"><div class="avatar">友</div><h1>StrangerChatBD</h1><p>Anonymous profile</p><p><span class="dot"></span>${isOnline ? "Online now" : "Currently offline"}</p><p>Profile ID: ${uid.slice(0, 8)}</p><small>Only share this link with people you trust. Never share personal information.</small><a href="/">Open StrangerChatBD</a></main></body></html>`);
});
/* ---------- YouTube music-video search ----------
   Uses yt-search as requested. Search responses are cached and identical
   concurrent searches share one lookup. Playback stays in the official
   YouTube IFrame Player in index.html. */
const youtubeSearchCache = new Map();
const youtubeSearchInflight = new Map();
const youtubeSearchRate = new Map();
const YT_CACHE_TTL_MS = 15 * 60 * 1000;
const YT_RATE_WINDOW_MS = 60 * 1000;
const YT_RATE_LIMIT = 10;
const YT_MAX_CACHE_ENTRIES = 1000;

function allowYoutubeSearch(ip) {
  const now = Date.now();
  let entry = youtubeSearchRate.get(ip);
  if (!entry || now - entry.startedAt >= YT_RATE_WINDOW_MS) {
    entry = { startedAt: now, count: 0 };
    youtubeSearchRate.set(ip, entry);
  }
  entry.count++;
  return entry.count <= YT_RATE_LIMIT;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of youtubeSearchRate) {
    if (now - entry.startedAt >= YT_RATE_WINDOW_MS) youtubeSearchRate.delete(ip);
  }
  for (const [key, entry] of youtubeSearchCache) {
    if (entry.expiresAt <= now) youtubeSearchCache.delete(key);
  }
}, 5 * 60 * 1000).unref();

app.get("/api/youtube/search", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const rawQuery = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!rawQuery) return res.status(400).json({ error: "Enter a song name." });
  if (rawQuery.length > 120) {
    return res.status(400).json({ error: "Song name is too long (maximum 120 characters)." });
  }
  const query = rawQuery.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!query) return res.status(400).json({ error: "Enter a valid song name." });

  const cacheKey = query.toLowerCase();
  const cached = youtubeSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return res.json({ items: cached.items });

  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (!allowYoutubeSearch(ip)) {
    return res.status(429).json({ error: "Too many song searches. Please wait a minute." });
  }

  try {
    let pending = youtubeSearchInflight.get(cacheKey);
    if (!pending) {
      pending = yts({ query, pages: 1 }).then((result) => {
        const videos = Array.isArray(result && result.videos) ? result.videos : [];
        const items = videos
          .filter((video) => video && /^[A-Za-z0-9_-]{11}$/.test(String(video.videoId || "")))
          .slice(0, 6)
          .map((video) => ({
            videoId: String(video.videoId),
            title: String(video.title || "YouTube music video")
              .replace(/[\u0000-\u001f\u007f]/g, " ")
              .replace(/\s+/g, " ")
              .slice(0, 120)
          }));
        youtubeSearchCache.set(cacheKey, { items, expiresAt: Date.now() + YT_CACHE_TTL_MS });
        if (youtubeSearchCache.size > YT_MAX_CACHE_ENTRIES) {
          youtubeSearchCache.delete(youtubeSearchCache.keys().next().value);
        }
        return items;
      }).finally(() => youtubeSearchInflight.delete(cacheKey));
      youtubeSearchInflight.set(cacheKey, pending);
    }
    const items = await pending;
    return res.json({ items });
  } catch (error) {
    console.error("yt-search error:", error && error.message ? error.message : error);
    return res.status(502).json({ error: "YouTube search is temporarily unavailable. Please try again." });
  }
});

/* ---------- KLIPY GIF search (the API key stays on the server) ---------- */
const KLIPY_API_KEY = (process.env.KLIPY_API_KEY || "").trim();
const gifCache = new Map();
const gifRate = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, e] of gifRate) if (e.reset < now) gifRate.delete(ip);
  for (const [k, e] of gifCache) if (e.expiresAt < now) gifCache.delete(k);
}, 5 * 60 * 1000).unref();

app.get("/api/gifs/search", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!KLIPY_API_KEY) return res.status(503).json({ error: "GIF search is not configured." });
  const q = String(req.query.q || "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 50);
  const page = Math.min(20, Math.max(1, parseInt(req.query.page, 10) || 1));
  if (!q) return res.status(400).json({ error: "Type something to search." });
  if (clean(q).hit) return res.status(400).json({ error: "That search isn't allowed." });
  const key = page + ":" + q;
  const cached = gifCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return res.json(cached.body);

  const now = Date.now();
  let rate = gifRate.get(req.ip);
  if (!rate || rate.reset < now) { rate = { n: 0, reset: now + 60 * 1000 }; gifRate.set(req.ip, rate); }
  if (++rate.n > 30) return res.status(429).json({ error: "Too many searches. Please wait a minute." });

  try {
    const params = new URLSearchParams({
      q, page: String(page), per_page: "24", content_filter: "high",
      customer_id: crypto.createHash("sha256").update(String(req.ip)).digest("hex").slice(0, 24)
    });
    const r = await fetch("https://api.klipy.com/api/v1/" + encodeURIComponent(KLIPY_API_KEY) + "/gifs/search?" + params,
      { signal: AbortSignal.timeout(8000) });
    const json = await r.json();
    if (!r.ok || !json.result) throw new Error("KLIPY responded " + r.status);
    const data = json.data || {};
    const pick = (file, sizes) => {
      for (const size of sizes) {
        for (const type of ["webp", "gif"]) {
          const url = file && file[size] && file[size][type] && file[size][type].url;
          if (typeof url === "string" && url.startsWith("https://")) return url;
        }
      }
      return null;
    };
    const items = (Array.isArray(data.data) ? data.data : []).map((g) => ({
      title: String(g.title || "GIF").slice(0, 80),
      preview: pick(g.file, ["sm", "xs", "md", "hd"]),
      url: pick(g.file, ["md", "hd", "sm"])
    })).filter((g) => g.preview && g.url);
    const body = { items, hasNext: !!data.has_next };
    gifCache.set(key, { body, expiresAt: Date.now() + 10 * 60 * 1000 });
    if (gifCache.size > 500) gifCache.delete(gifCache.keys().next().value);
    return res.json(body);
  } catch (error) {
    console.error("KLIPY search error:", error.name);
    return res.status(502).json({ error: "GIF search is unavailable. Please try again." });
  }
});

app.get("/api/stats", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ online: io.engine.clientsCount, waiting: searchingCount() });
});
app.get("/healthz", (req, res) => res.send("ok"));
app.use(express.static(path.join(__dirname, "public"), { index: false }));

/* ---------- Safety language + privacy filters ---------- */
// Identity words (including gay and lesbian) are deliberately NOT profanity.
// This list targets profanity, slurs, explicit sexual terms and common evasions.
const BAD = new RegExp("\\b(" + [
  "f+u+c+k+(?:e?r?s?|ing)?", "motherf(?:u|\\*)?c?k?\\w*", "s+h+i+t+\\w*", "b+i+t+c+h+\\w*",
  "a+s+s+h+o+l+e+\\w*", "bastard\\w*", "c+u+n+t+\\w*", "whore\\w*", "slut\\w*",
  "nigg(?:a|er)\\w*", "fagg?ot\\w*", "retard\\w*", "dickhead\\w*", "motherless\\w*",
  "p+o+r+n+\\w*", "s+e+x+(?:ual|ually)?", "nudes?", "sext(?:ing|s)?", "blowjob\\w*", "handjob\\w*",
  "hentai", "xxx", "cum(?:shot)?", "orgasm\\w*", "masturbat\\w*", "penis", "vagina", "boobs?", "tits?"
].join("|") + ")\\b", "gi");

function clean(text) {
  let hit = false;
  const out = text.replace(BAD, () => { hit = true; return "•••"; });
  return { out, hit };
}

/* numeric video IDs inside links are not phone numbers */
function stripVideoIds(t) {
  return String(t || "").replace(/https?:\/\/(?:www\.)?(?:vimeo\.com\/(?:video\/)?\d{6,10}(?!\d)|(?:facebook\.com\/(?:[\w.]+\/videos\/|reel\/|watch\/?\?v=)|tiktok\.com\/@[\w.]+\/video\/|(?:twitter|x)\.com\/\w+\/status\/)\d{12,25}(?!\d))/gi, " ");
}

function privacyViolation(text) {
  const t = stripVideoIds(text);
  // Ordinary web links are permitted; known suspicious/shortened links are still blocked below.
  // Phone numbers and physical home addresses remain blocked for user safety.
  const candidates = t.match(/\+?\d[\d\s().-]{5,}\d/g) || [];
  if (candidates.some((v) => { const n = v.replace(/\D/g, "").length; return n >= 7 && n <= 15; })) {
    return "Phone numbers aren't allowed. Keep your contact details private.";
  }
  if (/\b(?:my\s+address|address\s*(?:is|:)|home\s+address|i\s+live\s+at)\b/i.test(t) ||
      /\b(?:house|flat|apt|apartment|road|street|block|sector|lane)\s*(?:no\.?|number|#)?\s*[\w-]*\d+/i.test(t)) {
    return "Home addresses aren't allowed. Keep your location private.";
  }
  return null;
}

function isThreatOrHarassment(text) {
  return /\b(?:kill yourself|go die|i(?:'ll| will) find you|i(?:'m| am) going to hurt you|you should die|rape you|i will hurt you)\b/i.test(String(text || ""));
}

/* ---------- Shared links (watch together and /open) ---------- */
const ADULT_HOST = /(porn|xvideos|redtube|youporn|onlyfans|chaturbate|stripchat|hentai|brazzers|spankbang|(^|\.)xxx$|\.(xxx|porn|sex|adult)$)/i;
function safeShareUrl(raw, ownHost) {
  if (typeof raw !== "string" || raw.length > 2000 || /\s/.test(raw)) return null;
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[") || /\.(local|localhost|internal)$/.test(host)) return null;
  if (host === String(ownHost || "").split(":")[0].toLowerCase()) return null;
  if (ADULT_HOST.test(host) || suspiciousUrl.test(u.href) || knownBadUrl.test(u.href)) return null;
  return u.href;
}

/* Does this site allow being shown inside another page? Reads only the response headers. */
const dns = require("dns"), https = require("https"), net = require("net");
const privateNets = new net.BlockList();
[["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.168.0.0",16],["198.18.0.0",15],["224.0.0.0",3]]
  .forEach(([ip, bits]) => privateNets.addSubnet(ip, bits, "ipv4"));
const publicV6 = new net.BlockList(); publicV6.addSubnet("2000::", 3, "ipv6");
const isPublic = (a) => a.family === 6 ? publicV6.check(a.address, "ipv6") : !privateNets.check(a.address, "ipv4");
function publicLookup(host, opts, cb) {
  dns.lookup(host, { all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || !list.every(isPublic)) return cb(new Error("private address"));
    if (opts.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}
function canFrame(url, hops = 0) {
  return new Promise((resolve) => {
    const req = https.get(url, { lookup: publicLookup, signal: AbortSignal.timeout(4000),
      headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36", Accept: "text/html" } }, (res) => {
      const { statusCode, headers } = res;
      res.destroy();
      if (statusCode >= 300 && statusCode < 400 && headers.location && hops < 3) {
        let next; try { next = new URL(headers.location, url); } catch (e) { return resolve(true); }
        if (next.protocol !== "https:" || net.isIP(next.hostname) || next.port) return resolve(true);
        return resolve(canFrame(next.href, hops + 1));
      }
      const ancestors = /frame-ancestors([^;,]*)/i.exec(headers["content-security-policy"] || "");
      if (ancestors) return resolve(/(^|\s)(\*|https:)(\s|$)/.test(ancestors[1]));
      resolve(!/deny|sameorigin/i.test(headers["x-frame-options"] || ""));
    });
    req.on("error", () => resolve(true)); // unknown: let the browser try
  });
}

/* ---------- /watch: list the videos found on a page ---------- */
const zlib = require("zlib");
function getPage(url, hops = 0) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(e); }
    if (u.protocol !== "https:" || net.isIP(u.hostname) || u.hostname.startsWith("[") || u.port) return reject(new Error("blocked"));
    const req = https.get(u, { lookup: publicLookup, signal: AbortSignal.timeout(7000),
      headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36", Accept: "text/html", "Accept-Encoding": "gzip, br" } }, (res) => {
      const { statusCode, headers } = res;
      if (statusCode >= 300 && statusCode < 400 && headers.location && hops < 3) {
        res.destroy();
        let next; try { next = new URL(headers.location, u).href; } catch (e) { return reject(e); }
        return resolve(getPage(next, hops + 1));
      }
      if (statusCode !== 200 || !/html/i.test(headers["content-type"] || "")) { res.destroy(); return reject(new Error("no page")); }
      const enc = headers["content-encoding"];
      const body = enc === "gzip" ? res.pipe(zlib.createGunzip()) : enc === "br" ? res.pipe(zlib.createBrotliDecompress()) : res;
      let html = "", done = false;
      const finish = () => { if (done) return; done = true; res.destroy(); resolve({ html, base: u.href }); };
      body.setEncoding("utf8");
      body.on("data", (c) => { html += c; if (html.length > 2000000) finish(); });
      body.on("end", finish);
      body.on("error", reject);
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}
const unescapeHtml = (v) => String(v || "").replace(/\\\//g, "/").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const attr = (tag, name) => { const m = new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(tag); return m ? unescapeHtml(m[1] || m[2]) : ""; };
const ytId = (url) => (/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/i.exec(url) || [])[1];

const PREVIEW = /(preview|trailer|teaser|sample|hover|[-_\/]thumbs?[-_\/.]|[-_]clip[-_.]|vidthumb)/i;
const VIDEO_PAGE = /\/(videos?|watch|v|movies?|episodes?|clips?)([\/\-_?=]|\.php)/i;
const DIRECT = /\.(mp4|webm|m4v|m3u8)(\?|$)/i;

/* the real picture of an <img>, including lazy-loaded ones */
function imageOf(html) {
  for (const tag of html.match(/<(img|source)\b[^>]*>/gi) || []) {
    for (const name of ["data-src", "data-original", "data-lazy-src", "data-thumb", "data-thumb_url", "data-poster", "data-srcset", "srcset", "src"]) {
      const v = attr(tag, name).trim().split(/\s+/)[0].replace(/,$/, "");
      if (v && !v.startsWith("data:") && !/\.(mp4|webm|m4v|m3u8)(\?|$)|(blank|placeholder|spacer|loading|lazy|1x1|pixel)[^\/]*\.(gif|png|svg|jpe?g|webp)/i.test(v)) return v;
    }
  }
  const bg = /background(?:-image)?\s*:\s*url\(\s*['"]?([^'")]+)/i.exec(unescapeHtml(html)) || /data-(?:bg|thumb|poster)\s*=\s*["']([^"']+)/i.exec(html);
  return bg ? unescapeHtml(bg[1]) : "";
}

/* the full video(s) of one page, best first; preview clips are skipped */
function pageSources(html, base) {
  const list = [], seen = new Set();
  const add = (raw, rank, title, thumb) => {
    if (!raw) return;
    let url; try { url = new URL(unescapeHtml(raw), base).href; } catch (e) { return; }
    const id = ytId(url);
    if (id) url = "https://www.youtube.com/watch?v=" + id;
    else if (!DIRECT.test(url) || PREVIEW.test(new URL(url).pathname)) return;
    if (seen.has(url)) return;
    seen.add(url);
    const q = /(2160|1440|1080|720|540|480|360|240|144)p?(?!\d)/i.exec(new URL(url).pathname);
    list.push({ url, rank, quality: q ? +q[1] : 600, title: title || "", thumb: thumb || "" });
  };
  const plain = html.replace(/\\u002[fF]/g, "/").replace(/\\u0026/g, "&").replace(/\\\//g, "/");
  for (const m of plain.matchAll(/"contentUrl"\s*:\s*"(https:[^"]+)"/g)) add(m[1], 0);
  for (const m of html.matchAll(/<video\b([^>]*)>([\s\S]{0,3000}?)<\/video>/gi)) {
    const open = "<video" + m[1] + ">";
    if (/\sloop\b/i.test(m[1]) && /\smuted\b/i.test(m[1])) continue; // silent looping preview
    const title = attr(open, "title") || attr(open, "data-title"), thumb = attr(open, "poster") || attr(open, "data-poster");
    add(attr(open, "src") || attr(open, "data-src"), 1, title, thumb);
    (m[2].match(/<source\b[^>]*>/gi) || []).forEach((t) => add(attr(t, "src") || attr(t, "data-src"), 1, title, thumb));
  }
  (html.match(/<meta\b[^>]*>/gi) || []).forEach((t) => { if (/^og:video(:url|:secure_url)?$/.test(attr(t, "property"))) add(attr(t, "content"), 2); });
  (html.match(/<iframe\b[^>]*>/gi) || []).forEach((t) => { const src = attr(t, "src") || attr(t, "data-src"); if (ytId(src)) add(src, 2, attr(t, "title")); });
  for (const m of plain.matchAll(/https:\/\/[^"'\s<>\\]{4,600}?\.(?:mp4|webm|m4v|m3u8)(?:\?[^"'\s<>\\]{0,600})?(?=["'\s<>\\])/gi)) add(m[0], 3);
  return list.sort((a, b) => a.rank - b.rank || b.quality - a.quality);
}

async function findVideos(pageUrl, ownHost) {
  const u = new URL(pageUrl);
  const isYouTube = /(^|\.)youtube\.com$/.test(u.hostname) || u.hostname === "youtu.be";
  const found = new Map();
  let pageTitle = "", pageThumb = "";
  const add = (raw, title, thumb, base, page) => {
    let url; try { url = new URL(unescapeHtml(raw), base); } catch (e) { return; }
    url.hash = ""; url = url.href;
    const id = ytId(url);
    if (id) { url = "https://www.youtube.com/watch?v=" + id; thumb = "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg"; }
    if (!safeShareUrl(url, ownHost)) return;
    try { thumb = thumb ? new URL(unescapeHtml(thumb), base).href.replace(/^http:/, "https:") : ""; } catch (e) { thumb = ""; }
    const old = found.get(url);
    if (old) { old.title = old.title || title || ""; old.thumb = old.thumb || thumb; return; }
    if (found.size < 100) found.set(url, { url, title: String(title || "").trim().slice(0, 120), thumb, page: !!page });
  };
  const query = isYouTube && u.pathname === "/results" && u.searchParams.get("search_query");
  if (query) {
    const r = await yts(query.slice(0, 120));
    r.videos.forEach((v) => add(v.url, v.title, v.thumbnail, pageUrl));
  } else if (ytId(pageUrl) || DIRECT.test(u.pathname)) {
    add(pageUrl, "", "", pageUrl);
  } else {
    const { html, base } = await getPage(pageUrl);
    const metas = {};
    (html.match(/<meta\b[^>]*>/gi) || []).forEach((t) => { const k = attr(t, "property") || attr(t, "name"); if (k && !metas[k]) metas[k] = attr(t, "content"); });
    pageTitle = metas["og:title"] || unescapeHtml((/<title[^>]*>([^<]*)/i.exec(html) || [])[1]);
    try { pageThumb = metas["og:image"] ? new URL(metas["og:image"], base).href : ""; } catch (e) {}
    // cards that lead to a video's own page: the full video is there, not on this list page
    for (const m of html.matchAll(/(<a\b[^>]*>)([\s\S]{0,2500}?)<\/a>/gi)) {
      let link; try { link = new URL(attr(m[1], "href"), base); } catch (e) { continue; }
      const inner = m[2];
      const title = attr(m[1], "title") || attr((/<img\b[^>]*>/i.exec(inner) || [""])[0], "alt") || inner.replace(/<[^>]*>/g, " ").replace(/\b\d{1,2}(:\d{2})+\b/g, "").replace(/\s+/g, " ").trim();
      if (ytId(link.href)) { add(link.href, title, imageOf(inner), base); continue; }
      const picture = imageOf(inner);
      const looksVideo = /<video\b|data-(preview|video)/i.test(m[0]) || /\b\d{1,2}:\d{2}\b/.test(inner.replace(/<[^>]*>/g, " ")) || VIDEO_PAGE.test(link.pathname + link.search);
      if (picture && looksVideo && link.hostname === new URL(base).hostname && link.pathname !== new URL(base).pathname) add(link.href, title, picture, base, true);
    }
    const hasCards = [...found.values()].some((v) => v.page);
    pageSources(html, base).forEach((v) => {
      // on a list page, loose files in scripts are previews
      if (!hasCards || v.rank < 3 || ytId(v.url)) add(v.url, v.title, v.thumb, base);
    });
    if (isYouTube) for (const m of html.matchAll(/"videoId":"([\w-]{11})"/g)) add("https://www.youtube.com/watch?v=" + m[1], "", "", base);
  }
  // one entry per video: another quality or a new token of the same file is a repeat
  const seen = new Set();
  const videos = [...found.values()].filter((v) => {
    let key = v.url;
    if (!v.page && !ytId(v.url)) {
      const x = new URL(v.url);
      ["token", "expires", "expiry", "signature", "sig", "hash", "st", "e"].forEach((k) => x.searchParams.delete(k));
      key = x.host + x.pathname.replace(/\.(mp4|webm|m4v|m3u8)$/i, "").replace(/[-_.\/](2160|1440|1080|720|540|480|360|240|144)p?(?=$|\/)/gi, "") + x.search;
    }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // YouTube's public oEmbed fills in missing titles
  await Promise.all(videos.filter((v) => !v.title && ytId(v.url)).map(async (v) => {
    try {
      const r = await fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(v.url), { signal: AbortSignal.timeout(4000) });
      v.title = (await r.json()).title || "";
    } catch (e) {}
  }));
  return videos.map((v, n) => ({ ...v,
    title: v.title || (pageTitle ? pageTitle.slice(0, 100) + (videos.length > 1 ? " (" + (n + 1) + ")" : "") : "Video " + (n + 1)),
    thumb: v.thumb || (videos.length === 1 ? pageThumb : "") }));
}

/* ---------- State ---------- */
let counter = 0;
let queue = [];
const online = new Map();
const profiles = new Map();
const friendships = new Map();
const appeals = [];
const gameInvites = new Map();
const games = new Map();
let gameCounter = 0;
const metrics = { messages:0, spamBlocked:0, suspiciousLinks:0, abusePatterns:0, edits:0, reports:0, matches:0, compliments:0 };
const moderationEvents = [];
function modEvent(type, detail) { moderationEvents.unshift({time:Date.now(),type,detail:String(detail||'').slice(0,160)}); if(moderationEvents.length>80) moderationEvents.pop(); }
const suspiciousUrl = /(?:bit\.ly|tinyurl\.com|t\.co|rb\.gy|cutt\.ly|is\.gd)\//i;
const knownBadUrl = /(?:login|verify|wallet|gift|free-prize)[^\s]{0,40}\.(?:xyz|top|click|buzz|icu|work)\b/i;

/* ---------- Personal-info detection (used to warn the receiver) ---------- */
function detectPii(t) {
  t = stripVideoIds(t);
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(t)) return "an email address";
  const runs = t.match(/\+?\d[\d\s().-]{6,}\d/g) || [];
  for (const r of runs) {
    const n = r.replace(/\D/g, "").length;
    if (n >= 13 && n <= 19) return "a card number";
    if (n >= 9 && n <= 15) return "a phone number";
  }
  if (/\b(?:password|passcode|pin|otp)\b\s*(?:is|:|=)\s*\S+/i.test(t) || /\bmy\s+(?:password|passcode|pin|otp)\b/i.test(t)) return "a password or PIN";
  if (/\b(?:my\s+address|address\s*(?:is|:)|home\s+address|i\s+live\s+at)\b/i.test(t) ||
      /\b(?:house|flat|apt|apartment|road|street|block|sector|lane)\s*(?:no\.?|number|#)?\s*[\w-]*\d+/i.test(t)) return "a home address";
  return null;
}

/* ---------- Anti-spam: rate limit + repeated-message limit ---------- */
const squash = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function antiSpam(s, text, now) {
  if (s.mutedUntil > now) return "You're sending too fast. Try again in a few seconds.";
  s.msgTimes = s.msgTimes.filter((t) => now - t < 10000);
  if (s.msgTimes.length >= 8) {
    s.mutedUntil = now + 8000;
    return "Too many messages too quickly. Please wait a few seconds.";
  }
  const n = squash(text);
  s.recent = s.recent.filter((r) => now - r.t < 30000);
  if (n && s.recent.filter((r) => r.n === n).length >= 2) return "You've already sent that a few times. Please say something new.";
  s.msgTimes.push(now);
  s.recent.push({ n, t: now });
  if (s.recent.length > 12) s.recent.shift();
  return null;
}

/* ---------- Anonymous compliments (preset + moderated: clients can only pick an index) ---------- */
const COMPLIMENTS = [
  { t: "You have a really kind energy ✨", s: 0 },
  { t: "Talking to you made my day brighter ☀️", s: 1 },
  { t: "You're genuinely fun to chat with 😄", s: 2 },
  { t: "You have a great sense of humour 😂", s: 3 },
  { t: "You seem like a wonderful person 💛", s: 0 }
];

/* ---------- Finish My Sentence starters ---------- */
const STARTERS = [
  "The worst superpower would be…", "Nobody expected the teacher to suddenly…", "My secret talent is…",
  "The weirdest thing in my fridge is…", "If cats could talk, the first thing they'd say is…", "The real reason I'm late is…",
  "At 3 AM, I always end up…", "The best excuse for skipping homework is…", "My pet would be a terrible detective because…",
  "The strangest pizza topping ever invented is…", "I knew it was a bad idea when…", "If I were a cartoon villain, my plan would be…"
];
function pickN(arr, n) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a.slice(0, n);
}

/* deliver an event; if the target is temporarily offline (recovery window) it is queued */
function deliver(to, ev, data) {
  if (!to) return false;
  if (to.away) {
    if (to.pending.length < 100) to.pending.push([ev, data]);
    return false;
  }
  to.emit(ev, data);
  return true;
}

function prof(uid) {
  let p = profiles.get(uid);
  if (!p) {
    p = {
      strikes: [], reportedBy: new Set(), reportLimit: FIRST_REPORT_LIMIT,
      suspendedUntil: 0, reason: "", appealPending: false, lastSeen: Date.now()
    };
    profiles.set(uid, p);
  }
  p.lastSeen = Date.now();
  return p;
}

function isSuspended(s) {
  return !!s.uid && prof(s.uid).suspendedUntil > Date.now();
}

function sendSuspended(s) {
  const pr = prof(s.uid);
  s.emit("suspended", { ms: pr.suspendedUntil - Date.now(), reason: pr.reason, pending: pr.appealPending });
}

function suspend(uid, reason) {
  modEvent("Account suspended", reason === "reports" ? "Automatic suspension after reports" : "Automatic suspension after moderation strikes");
  const pr = prof(uid);
  pr.suspendedUntil = Date.now() + SUSPEND_MS;
  pr.reason = reason;
  pr.appealPending = false;
  pr.strikes.forEach((x) => { x.consumed = true; });
  if (reason === "reports") {
    pr.reportedBy = new Set();
    pr.reportLimit = NEXT_REPORT_LIMIT;
  }
  const sock = online.get(uid);
  if (sock) {
    leave(sock);
    sendSuspended(sock);
  }
}

function pushAppeal(a) {
  a.id = ++counter;
  a.status = "pending";
  a.time = Date.now();
  appeals.push(a);
  if (appeals.length > 500) appeals.shift();
}

function resolveAppeal(id, approve) {
  const a = appeals.find((x) => x.id === id && x.status === "pending");
  if (!a) return;
  a.status = approve ? "approved" : "rejected";
  const pr = prof(a.uid);
  const sock = online.get(a.uid);
  if (a.kind === "strike") {
    const st = pr.strikes.find((x) => x.id === a.strikeId);
    if (st && approve) st.revoked = true;
  } else {
    pr.appealPending = false;
    if (approve) {
      pr.suspendedUntil = 0;
      if (sock) sock.emit("unsuspended");
    }
  }
  if (sock) sock.emit("appeal_result", { approved: approve, kind: a.kind });
}

function endGame(gameId, reason) {
  const g = games.get(gameId);
  if (!g) return;
  games.delete(gameId);
  [g.a, g.b].forEach((sock) => {
    if (sock && sock.connected) sock.emit("game_ended", { reason: reason || "The game ended." });
  });
}

const claims = new Map();
function syncFriends(s) {
  const mine = claims.get(s.uid) || new Set();
  [...s.friends].filter((u) => u !== s.uid && /^[a-z0-9]{8,40}$/i.test(u)).forEach((u) => mine.add(u));
  claims.set(s.uid, mine);
  if (!friendships.has(s.uid)) friendships.set(s.uid, new Set());
  const set = friendships.get(s.uid);
  for (const u of mine) {
    const theirs = claims.get(u);
    if (theirs && theirs.has(s.uid)) {
      set.add(u);
      if (!friendships.has(u)) friendships.set(u, new Set());
      friendships.get(u).add(s.uid);
      const other = online.get(u);
      if (other) other.friends.add(s.uid);
    }
  }
  s.friends = new Set(set);
}
const removals = new Map();
function noteRemoval(by, target) {
  if (!removals.has(target)) removals.set(target, new Set());
  removals.get(target).add(by);
}
function removeFriend(s, uid) {
  if (!s.uid || typeof uid !== "string" || !/^[a-z0-9]{8,40}$/i.test(uid) || uid === s.uid) return;
  const other = online.get(uid);
  const theirClaims = claims.get(uid);
  const wasFriend = s.friends.has(uid) || !!(theirClaims && theirClaims.has(s.uid)) || !!(other && other.friends.has(s.uid));
  if (s.partner && s.partner.uid === uid && s.kit === "done") { s.kit = "none"; s.partner.kit = "none"; }
  s.friends.delete(uid);
  dropClaims(s.uid, uid);
  if (friendships.has(s.uid)) friendships.get(s.uid).delete(uid);
  if (friendships.has(uid)) friendships.get(uid).delete(s.uid);
  if (other) {
    other.friends.delete(s.uid);
    other.emit("friend_removed", { uid: s.uid });
    presence(other);
  } else {
    noteRemoval(s.uid, uid);
  }
  s.emit("friend_removed", { uid });
  presence(s);
  if (wasFriend) modEvent("Friend removed", "A user removed a friend connection");
}
function dropClaims(a, b) {
  if (claims.has(a)) claims.get(a).delete(b);
  if (claims.has(b)) claims.get(b).delete(a);
}

function leave(s) {
  clearTimeout(s.aiTimer);
  cancelReserve(s);
  queue = queue.filter((x) => x !== s);
  for (const [id, g] of [...games]) {
    if (g.a === s || g.b === s) endGame(id, "A player left the chat.");
  }
  for (const [id, inv] of [...gameInvites]) {
    if (inv.from === s || inv.to === s) {
      gameInvites.delete(id);
      if (inv.from && inv.from.connected) inv.from.emit("game_invite_cancelled");
      if (inv.to && inv.to.connected) inv.to.emit("game_invite_cancelled");
    }
  }
  const p = s.partner;
  if (p) {
    if (p.away) p.endedWhileAway = true;
    p.emit("partner_online", { online: false });
    p.emit("ended");
    p.partner = null;
    p.kit = "none";
    p.kitReady = false;
  }
  s.partner = null;
  s.kit = "none";
  s.kitReady = false;
  scheduleStats();
}

/* ---------- Connection recovery ---------- */
function expireAway(s) {
  if (!s.away) return;
  s.away = false;
  s.pending = [];
  leave(s); // tells the partner the chat ended
  if (s.uid && online.get(s.uid) === s) {
    online.delete(s.uid);
    notifyFriends(s);
  }
  sendOnline();
}

// moves a live chat session from the old (dropped) socket `o` to the new socket `n`
function adopt(n, o, info) {
  const p = o.partner;
  clearTimeout(o.graceTimer);
  const pending = o.pending || [];
  o.pending = [];
  o.away = false;
  o.partner = null;
  n.partner = p;
  p.partner = n;
  n.kit = o.kit; n.kitReady = o.kitReady; n.sentCount = o.sentCount;
  n.ownedMessages = o.ownedMessages; n.deletedMessages = o.deletedMessages;
  n.complimentCount = o.complimentCount; n.lastCompliment = o.lastCompliment;
  n.msgTimes = o.msgTimes; n.recent = o.recent; n.mutedUntil = o.mutedUntil; n.lastMsg = o.lastMsg;
  n.lastPhotoAt = o.lastPhotoAt || 0;
  for (const g of games.values()) { if (g.a === o) g.a = n; if (g.b === o) g.b = n; }
  for (const inv of gameInvites.values()) { if (inv.from === o) inv.from = n; if (inv.to === o) inv.to = n; }
  Object.assign(info, {
    recovered: true, partnerUid: p.uid,
    ai: !!p.isBot,
    friend: n.friends.has(p.uid) && p.friends.has(n.uid),
    kit: n.kit, kitReady: n.kitReady, partnerOnline: !p.away
  });
  return pending;
}

function afterResume(n, pending) {
  const p = n.partner;
  if (!p) return;
  if (n.kit === "incoming") n.emit("kit_request", { nick: "Friend" });
  pending.forEach(([ev, data]) => {
    n.emit(ev, data);
    if ((ev === "msg" || ev === "photo" || ev === "gif") && p.connected) p.emit("delivery", { id: data.id, status: "delivered" });
  });
  for (const g of games.values()) {
    if (g.a === n || g.b === n) {
      n.emit("game_start", { gameId: g.id, game: g.type, mark: g.type === "ttt" ? (g.a === n ? "X" : "O") : null });
      gameState(g);
    }
  }
  if (!p.away && p.connected) p.emit("partner_online", { online: true });
}

function canMatch(a, b) {
  return a !== b && b.connected && !b.partner && !a.blocked.has(b.uid) && !b.blocked.has(a.uid) && !isSuspended(b);
}

function pair(a, b) {
  metrics.matches++;
  a.partner = b;
  b.partner = a;
  a.sentCount = 0;
  b.sentCount = 0;
  a.complimentCount = 0;
  b.complimentCount = 0;
  const friends = a.friends.has(b.uid) && b.friends.has(a.uid);
  a.kit = b.kit = friends ? "done" : "none";
  a.kitReady = b.kitReady = true;
  a.emit("matched", { friend: friends, partnerUid: b.uid, info: b.info });
  b.emit("matched", { friend: friends, partnerUid: a.uid, info: a.info });
  a.emit("partner_online", { online: true });
  b.emit("partner_online", { online: true });
}


/* ---------- Live matchmaking: every user sees the search + pairing animation ----------
   A match is "reserved" first. Both people get a "pairing" event once each has been
   searching for MIN_SEARCH_MS, play the converge animation, and the real pair() happens
   PAIR_ANIM_MS later, so both screens stay in sync. */
const MIN_SEARCH_MS = 1600;
const PAIR_ANIM_MS = 1250;
let statsTimer = null;
function searchingCount() {
  let n = queue.length;
  for (const u of online.values()) if (u.reserved) n++;
  return n;
}
function scheduleStats() {
  if (statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = null;
    io.emit("stats", { online: io.engine.clientsCount, searching: searchingCount() });
  }, 350);
}
function cancelReserve(s) {
  const r = s.reserved;
  if (!r) return;
  clearTimeout(r.t1);
  clearTimeout(r.t2);
  r.a.reserved = null;
  r.b.reserved = null;
  const o = r.a === s ? r.b : r.a;
  if (o.connected) {
    o.emit("pairing_cancel");
    enqueue(o);
  }
}
function enqueue(s) {
  if (!s.connected) return;
  const idx = queue.findIndex((o) => canMatch(s, o));
  if (idx >= 0) {
    const o = queue.splice(idx, 1)[0];
    reserve(s, o);
  } else if (!queue.includes(s)) {
    queue.push(s);
    // tell people chatting with the AI that a real person is free
    for (const u of online.values()) if (u !== s && u.partner && u.partner.isBot) u.emit("ai_human_waiting");
    if (ai.enabled) { clearTimeout(s.aiTimer); s.aiTimer = setTimeout(() => startAi(s), AI_WAIT_MS); }
  }
  scheduleStats();
}
function startAi(s) {
  if (!queue.includes(s) || !s.connected || s.partner || s.reserved || isSuspended(s)) return;
  queue = queue.filter((x) => x !== s);
  const bot = ai.createBot(s, clean, []);
  bot.move = (d) => gameMove(bot, d);
  s.partner = bot;
  s.kit = "none";
  s.kitReady = false;
  s.sentCount = 0;
  s.emit("matched", { ai: true, friend: false, partnerUid: bot.uid });
  bot.greet();
  scheduleStats();
}
function reserve(a, b) {
  const r = { a, b, t1: null, t2: null };
  a.reserved = r;
  b.reserved = r;
  const now = Date.now();
  const at = Math.max(now, (a.searchAt || now) + MIN_SEARCH_MS, (b.searchAt || now) + MIN_SEARCH_MS);
  r.t1 = setTimeout(() => {
    if (a.reserved !== r) return;
    a.emit("pairing", { ms: PAIR_ANIM_MS });
    b.emit("pairing", { ms: PAIR_ANIM_MS });
    r.t2 = setTimeout(() => {
      if (a.reserved !== r) return;
      a.reserved = null;
      b.reserved = null;
      if (a.connected && b.connected && !a.partner && !b.partner) pair(a, b);
      else {
        if (a.connected && !a.partner) enqueue(a);
        if (b.connected && !b.partner) enqueue(b);
      }
      scheduleStats();
    }, PAIR_ANIM_MS);
  }, at - now);
}

function presence(s) {
  const list = [];
  for (const fu of s.friends) {
    const f = online.get(fu);
    if (f && f.friends.has(s.uid)) list.push(fu);
  }
  s.emit("presence", list);
}

function notifyFriends(s) {
  for (const fu of s.friends) {
    const f = online.get(fu);
    if (f) presence(f);
  }
}

function friendUp(a, b) {
  if (removals.has(a.uid)) removals.get(a.uid).delete(b.uid);
  if (removals.has(b.uid)) removals.get(b.uid).delete(a.uid);
  a.friends.add(b.uid);
  b.friends.add(a.uid);
  if (!claims.has(a.uid)) claims.set(a.uid, new Set());
  if (!claims.has(b.uid)) claims.set(b.uid, new Set());
  claims.get(a.uid).add(b.uid);
  claims.get(b.uid).add(a.uid);
  if (!friendships.has(a.uid)) friendships.set(a.uid, new Set());
  if (!friendships.has(b.uid)) friendships.set(b.uid, new Set());
  friendships.get(a.uid).add(b.uid);
  friendships.get(b.uid).add(a.uid);
  a.kit = b.kit = "done";
  a.emit("friend_added", { uid: b.uid, nick: "Friend" });
  b.emit("friend_added", { uid: a.uid, nick: "Friend" });
  presence(a);
  presence(b);
}

function strike(s, original) {
  const pr = prof(s.uid);
  const now = Date.now();
  const id = ++counter;
  modEvent("Content moderation strike", "A message triggered the language filter");
  pr.strikes.push({ id, time: now, appealed: false, revoked: false, consumed: false });
  pr.strikes = pr.strikes.filter((x) => now - x.time < STRIKE_TTL_MS).slice(-50);
  const active = pr.strikes.filter((x) => !x.revoked && !x.consumed).length;
  s.emit("warn", { strikeId: id, count: Math.min(active, MAX_STRIKES), max: MAX_STRIKES, minutes: SUSPEND_MIN });
  if (active >= MAX_STRIKES) suspend(s.uid, "abuse");
}

function sendOnline() {
  io.emit("online", io.engine.clientsCount);
  scheduleStats();
}

/* ---------- Games ---------- */
const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const makeHint = (a) => [...String(a)].map((c) => (c === " " ? "\u00a0\u00a0" : c === "-" ? "-" : "_")).join(" ");
function fmsView(g, i) {
  return {
    round: g.round, rounds: g.rounds,
    starter: g.round < g.rounds ? g.starters[g.round] : null,
    entries: g.entries.map((e) => ({ starter: e.starter, text: e.text, mine: e.writer === i, laughed: e.laughed }))
  };
}
function gameState(g) {
  const data = { gameId: g.id, game: g.type, board: g.board, turn: g.turn, moves: g.moves || 0 };
  if (g.type === "emoji") { data.prompt = g.prompt.emojis; data.hint = makeHint(g.prompt.answer); }
  if (g.type === "rps") {
    data.chosen = [!!g.choices[0], !!g.choices[1]];
    data.results = g.results || null;
  }
  [g.a, g.b].forEach((sock, i) => {
    if (sock && sock.connected) sock.emit("game_state", Object.assign({}, data, {
      mark: g.type === "ttt" ? (i === 0 ? "X" : "O") : (i === 0 ? "Player 1" : "Player 2"),
      yourTurn: g.turn === i && !(g.type === "rps" && g.choices[i]),
      fms: g.type === "fms" ? fmsView(g, i) : null
    }));
  });
}

const EMOJI_PROMPTS = [
  {emojis:"🦁👑",answer:"lion king"},{emojis:"🕷️👨",answer:"spider-man"},{emojis:"🌧️☂️",answer:"rainy day"},
  {emojis:"🍎📱",answer:"apple"},{emojis:"⭐🌙",answer:"starry night"},{emojis:"🧊❄️👸",answer:"frozen"},
  {emojis:"🦇🌃",answer:"batman"},{emojis:"🐠🔍",answer:"finding nemo"},{emojis:"🏠😱",answer:"home alone"},
  {emojis:"🚀🌕",answer:"moon landing"},{emojis:"🎂🎈",answer:"birthday party"},{emojis:"🏏🏆",answer:"cricket world cup"}
];
function gameWinner(board, n) {
  if (n === 3) {
    const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    for (const l of lines) {
      if (board[l[0]] && board[l[0]] === board[l[1]] && board[l[1]] === board[l[2]]) return board[l[0]];
    }
    return board.every(Boolean) ? "draw" : null;
  }
  for (let r = 0; r < 6; r++) for (let c = 0; c < 7; c++) {
    const v = board[r * 7 + c];
    if (!v) continue;
    for (const [dr, dc] of [[0,1],[1,0],[1,1],[1,-1]]) {
      let ok = true;
      for (let step = 1; step < 4; step++) {
        const rr = r + dr * step, cc = c + dc * step;
        if (rr < 0 || rr >= 6 || cc < 0 || cc >= 7 || board[rr * 7 + cc] !== v) { ok = false; break; }
      }
      if (ok) return v;
    }
  }
  return board.every(Boolean) ? "draw" : null;
}

function finishGame(g, winner, message) {
  g.finished = true;
  [g.a, g.b].forEach((sock, i) => {
    if (sock && sock.connected) sock.emit("game_over", {
      winner: winner === "draw" ? "draw" : (winner === i ? "you" : "opponent"),
      game: g.type,
      message: message || null,
      answer: g.type === "emoji" ? g.prompt.answer : null
    });
  });
  games.delete(g.id);
}

function gameMove(s, d) {
    if (!d || typeof d.gameId !== "string") return;
    const g = games.get(d.gameId);
    if (!g || g.finished || (g.a !== s && g.b !== s)) return;
    const player = g.a === s ? 0 : 1;
    if (g.type === "emoji") {
      if (typeof d.guess !== "string" || d.guess.length > 60 || g.solved) return;
      if (norm(d.guess) === norm(g.prompt.answer)) { g.solved=true; finishGame(g,player); }
      else s.emit("game_hint",{text:"Not quite — try another guess."}); return;
    }
    if (g.type === "fms") {
      if (d.laugh !== undefined) {
        const e = g.entries[Number(d.laugh)];
        if (!e || e.writer === player || e.laughed) return;
        e.laughed = true;
        gameState(g);
        return;
      }
      if (typeof d.text !== "string" || g.turn !== player || g.round >= g.rounds) return;
      const t = d.text.trim().replace(/\s+/g, " ").slice(0, 100);
      if (t.length < 2) return s.emit("game_hint", { text: "Write a little more!" });
      if (clean(t).hit) return s.emit("game_hint", { text: "Keep it friendly — try another ending." });
      if (detectPii(t) || /https?:\/\//i.test(t)) return s.emit("game_hint", { text: "Please leave out links and personal details." });
      g.entries.push({ starter: g.starters[g.round], text: t, writer: player, laughed: false });
      g.round++;
      g.turn = 1 - player;
      g.moves++;
      gameState(g);
      if (g.round >= g.rounds) {
        const n = g.entries.filter((e) => e.laughed).length;
        finishGame(g, "draw", "That's a wrap! 😄 " + n + " laugh" + (n === 1 ? "" : "s"));
      }
      return;
    }
    if (g.type === "ttt") {
      const cell = Number(d.cell);
      if (g.turn !== player || !Number.isInteger(cell) || cell < 0 || cell > 8 || g.board[cell]) return;
      g.board[cell] = player === 0 ? "X" : "O";
      g.moves++;
      const result = gameWinner(g.board, 3);
      if (result) {
        gameState(g);
        finishGame(g, result === "draw" ? "draw" : (result === "X" ? 0 : 1));
      } else {
        g.turn = 1 - player;
        gameState(g);
      }
    } else if (g.type === "connect4") {
      const col = Number(d.column);
      if (g.turn !== player || !Number.isInteger(col) || col < 0 || col > 6) return;
      let row = -1;
      for (let r = 5; r >= 0; r--) if (!g.board[r * 7 + col]) { row = r; break; }
      if (row < 0) return;
      g.board[row * 7 + col] = player === 0 ? "R" : "Y";
      g.moves++;
      const result = gameWinner(g.board, 6);
      if (result) {
        gameState(g);
        finishGame(g, result === "draw" ? "draw" : (result === "R" ? 0 : 1));
      } else {
        g.turn = 1 - player;
        gameState(g);
      }
    } else if (g.type === "rps") {
      if (g.choices[player] || !["rock", "paper", "scissors"].includes(d.choice)) return;
      g.choices[player] = d.choice;
      if (g.choices[0] && g.choices[1]) {
        const a = g.choices[0], b = g.choices[1];
        const winner = a === b ? "draw" :
          ((a === "rock" && b === "scissors") || (a === "paper" && b === "rock") || (a === "scissors" && b === "paper") ? 0 : 1);
        g.results = { choices: g.choices.slice(), winner };
        gameState(g);
        finishGame(g, winner);
      } else {
        gameState(g);
      }
    }
  }

function gameReply(s, d) {
    if (!d || typeof d.id !== "string") return;
    const inv = gameInvites.get(d.id);
    if (!inv || inv.to !== s || inv.expires < Date.now() || inv.from.partner !== s || s.partner !== inv.from) return;
    gameInvites.delete(d.id);
    if (!d.accept) {
      inv.from.emit("game_invite_declined");
      return;
    }
    const g = {
      id: d.id, type: inv.game, a: inv.from, b: s, turn: 0, moves: 0,
      board: inv.game === "ttt" ? Array(9).fill(null) : inv.game === "connect4" ? Array(42).fill(null) : null,
      choices: [null, null], results: null,
      prompt: inv.game === "emoji" ? EMOJI_PROMPTS[Math.floor(Math.random()*EMOJI_PROMPTS.length)] : null,
      finished: false,
      starters: inv.game === "fms" ? pickN(STARTERS, 4) : null, entries: [], round: 0, rounds: 4
    };
    games.set(g.id, g);
    [g.a, g.b].forEach((sock, i) => sock.emit("game_start", {
      gameId: g.id, game: g.type, mark: g.type === "ttt" ? (i === 0 ? "X" : "O") : null
    }));
    gameState(g);
  }

/* ---------- Socket security ---------- */
io.use((socket, next) => {
  const ticket = socket.handshake.auth && socket.handshake.auth.ticket;
  const expires = ticket && verifiedSessions.get(ticket);
  if (!expires || expires < Date.now()) {
    if (ticket) verifiedSessions.delete(ticket);
    return next(new Error("Turnstile verification required"));
  }
  next();
});

setInterval(() => {
  const now = Date.now();
  for (const [ticket, expires] of verifiedSessions) if (expires < now) verifiedSessions.delete(ticket);
  for (const [ip, h] of verifyHits) if (h.reset < now) verifyHits.delete(ip);
  for (const [uid, p] of profiles) {
    const idle = now - p.lastSeen > 24 * 60 * 60 * 1000;
    if (idle && p.suspendedUntil < now && !online.has(uid)) profiles.delete(uid);
  }
}, 60 * 1000).unref();

function recordSafetySignal(s, type) {
  const now = Date.now();
  s.safetySignals = (s.safetySignals || []).filter((x) => now - x.time < 60000);
  s.safetySignals.push({ type, time: now });
  // Keep only counts and categories in memory; never persist message text.
  if (s.safetySignals.length >= 4) {
    s.mutedUntil = Math.max(s.mutedUntil || 0, now + 30000);
    metrics.abusePatterns++;
    metrics.spamBlocked++;
    modEvent("Repeated safety-filter bypass attempts", "Temporary 30-second cooldown; message content not retained");
    s.safetySignals = [];
    return true;
  }
  return false;
}

io.on("connection", (s) => {
  s.uid = null;
  s.nick = "Friend";
  s.friends = new Set();
  s.blocked = new Set();
  s.partner = null;
  s.kit = "none";
  s.kitReady = false;
  s.sentCount = 0;
  s.ownedMessages = new Map();
  s.deletedMessages = new Set();
  s.lastMsg = 0;
  s.lastPhotoAt = 0;
  s.msgTimes = [];
  s.recent = [];
  s.safetySignals = [];
  s.mutedUntil = 0;
  s.complimentCount = 0;
  s.lastCompliment = 0;
  s.away = false;
  s.graceUntil = 0;
  s.graceTimer = null;
  s.pending = [];
  s.endedWhileAway = false;
  s.emit("compliment_list", COMPLIMENTS.map((c) => ({ t: c.t, s: c.s })));
  sendOnline();

  let evCount = 0;
  let evReset = Date.now() + 10000;
  s.use((packet, next) => {
    const now = Date.now();
    if (now > evReset) { evCount = 0; evReset = now + 10000; }
    if (++evCount > 260) return;
    next();
  });

  const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string").slice(0, 500) : []);
  const idOf = (v) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, 40) : "");

  s.info = { name: null, gender: null, age: null };
  s.on("profile", (d) => {
    if (!d) return;
    const age = Number(d.age);
    // letters, spaces, apostrophes and hyphens only, so no phone numbers or links
    let name = typeof d.name === "string" ? d.name.replace(/[^\p{L}\p{M} '-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 20) : "";
    if (clean(name).hit || isThreatOrHarassment(name)) name = "";
    s.info = {
      name: name || null,
      gender: ["Male", "Female"].includes(d.gender) ? d.gender : null,
      age: Number.isInteger(age) && age >= 18 && age <= 100 ? age : null
    };
  });

  s.on("hello", (d) => {
    if (s.uid) return;
    if (!d || typeof d.uid !== "string" || !/^[a-z0-9]{8,40}$/i.test(d.uid)) return;
    s.uid = d.uid;
    s.nick = "Friend";
    let friendsIn = strs(d.friends);
    const goneSet = removals.get(s.uid);
    const goneNow = goneSet ? friendsIn.filter((u) => goneSet.has(u)) : [];
    if (goneSet) { friendsIn = friendsIn.filter((u) => !goneSet.has(u)); removals.delete(s.uid); }
    s.friends = new Set(friendsIn);
    syncFriends(s);
    s.blocked = new Set(strs(d.blocked));
    const old = online.get(s.uid);
    const info = { recovered: false, ended: false };
    let pending = null;
    if (old && old !== s) {
      const resume = typeof d.resume === "string" ? d.resume : "";
      if (old.partner && !isSuspended(s) &&
          (old.away ? old.graceUntil > Date.now() : (resume && old.partner.uid === resume))) {
        if (!old.away) old.emit("session_moved");
        pending = adopt(s, old, info);
      } else if (old.away && old.endedWhileAway) {
        info.ended = true;
      }
    }
    online.set(s.uid, s);
    s.emit("hello_ok", info);
    if (pending) afterResume(s, pending);
    goneNow.forEach((u) => s.emit("friend_removed", { uid: u }));
    strs(d.removed).forEach((u) => removeFriend(s, u));
    s.emit("friends_sync", [...s.friends]);
    presence(s);
    notifyFriends(s);
    if (isSuspended(s)) sendSuspended(s);
  });

  s.on("find", () => {
    if (!s.uid) return;
    if (isSuspended(s)) return sendSuspended(s);
    leave(s);
    s.searchAt = Date.now();
    enqueue(s);
  });

  s.on("end_chat", () => {
    if (!s.uid) return;
    leave(s);
  });

  s.on("msg", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || typeof d.text !== "string") return;
    if (isSuspended(s)) return sendSuspended(s);
    const now = Date.now();
    if (now - s.lastMsg < 300) { s.emit("message_blocked", { id: idOf(d.id), reason: "Slow down a little." }); return; }
    s.lastMsg = now;
    const original = d.text.trim().slice(0, 500);
    const id = idOf(d.id);
    if (!original || !id) return;
    const privacyReason = privacyViolation(original);
    if (privacyReason) {
      metrics.suspiciousLinks++;
      modEvent("Privacy content blocked", privacyReason.startsWith("Phone") ? "Phone-number pattern blocked; content not retained" : "Personal address blocked; content not retained");
      recordSafetySignal(s, "privacy");
      s.emit("message_blocked", { id, reason: privacyReason });
      return;
    }
    const urlCount = (original.match(/https?:\/\//gi) || []).length;
    if (urlCount > 2 || /(.)\1{11,}/u.test(original)) { metrics.spamBlocked++; modEvent("Spam blocked", "Repeated or bulk message pattern"); s.emit("message_blocked", {id, reason:"This message looks like spam. Please rewrite it."}); return; }
    if (suspiciousUrl.test(original) || knownBadUrl.test(original)) { metrics.suspiciousLinks++; modEvent("Suspicious link", "Potentially unsafe link blocked"); s.emit("message_blocked", {id, reason:"This link looks suspicious and was blocked."}); return; }
    const spam = antiSpam(s, original, now);
    if (spam) { metrics.spamBlocked++; modEvent("Spam blocked", "Rate or repeat limit reached"); s.emit("message_blocked", { id, reason: spam }); return; }
    metrics.messages++;
    s.ownedMessages.set(id, now);
    if (s.ownedMessages.size > 300) s.ownedMessages.delete(s.ownedMessages.keys().next().value);
    const { out, hit } = clean(original);
    const threatHit = isThreatOrHarassment(original);
    const reply = d.reply && d.reply.id
      ? { id: idOf(d.reply.id), text: clean(String(d.reply.text || "").slice(0, 100)).out }
      : null;

    s.sentCount++;
    if (hit || threatHit) {
      s.emit("masked", { id, text: threatHit ? "[Message hidden by safety filter]" : out });
      strike(s, original);
      recordSafetySignal(s, "abusive-language");
    }
    if (!s.partner) return;

    if (!s.kitReady && s.kit === "none" && s.sentCount >= 3 && p.sentCount >= 3) {
      s.kitReady = p.kitReady = true;
      s.emit("kit_ready");
      deliver(p, "kit_ready");
    }

    if (s.partner === p) {
      const pii = detectPii(original) || undefined;
      if (deliver(p, "msg", { id, text: threatHit ? "[Message hidden by safety filter]" : out, reply, sentAt: now, pii })) s.emit("delivery", { id, status: "delivered" });
    }
  });

  // Photos are sent as small, pre-compressed data URLs. The server only relays them
  // to the current chat partner; it never stores or processes the image.
  s.on("photo", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s)) return;
    const id = idOf(d.id);
    const dataUrl = typeof d.dataUrl === "string" ? d.dataUrl : "";
    const match = dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!id || s.ownedMessages.has(id) || !match || dataUrl.length > 700000) {
      s.emit("photo_blocked", { id, reason: "Photo format or size is not supported." });
      return;
    }
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length || bytes.length > 500 * 1024) {
      s.emit("photo_blocked", { id, reason: "Photos must be under 500 KB after compression." });
      return;
    }
    const now = Date.now();
    if (now - (s.lastPhotoAt || 0) < 1200) {
      s.emit("photo_blocked", { id, reason: "Please wait a moment before sending another photo." });
      return;
    }
    s.lastPhotoAt = now;
    s.ownedMessages.set(id, now);
    if (s.ownedMessages.size > 300) s.ownedMessages.delete(s.ownedMessages.keys().next().value);
    if (p.away && p.pending.length >= 100) {
      s.emit("photo_blocked", { id, reason: "Your photo could not be queued. Please try again." });
      return;
    }
    const sent = deliver(p, "photo", { id, dataUrl, sentAt: now });
    if (sent) s.emit("delivery", { id, status: "delivered" });
  });

  // GIFs are relayed as a path to a built-in file in /public or as an https link.
  s.on("gif", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s)) return;
    const id = idOf(d.id);
    const src = typeof d.src === "string" ? d.src : "";
    const builtIn = /^\/(meme-(ahare|bishwas|chalak|chupthak|desh|kemne|kottheke|matha)|sticker-bhalo)\.webp$/.test(src);
    const link = src.length <= 1000 && /^https:\/\/[^\s"'<>]+$/i.test(src) && !suspiciousUrl.test(src) && !knownBadUrl.test(src);
    if (!id || s.ownedMessages.has(id) || (!builtIn && !link)) {
      s.emit("message_blocked", { id, reason: "This GIF link is not allowed." });
      return;
    }
    const now = Date.now();
    if (now - (s.lastPhotoAt || 0) < 1200) {
      s.emit("message_blocked", { id, reason: "Please wait a moment before sending another GIF." });
      return;
    }
    s.lastPhotoAt = now;
    s.ownedMessages.set(id, now);
    if (s.ownedMessages.size > 300) s.ownedMessages.delete(s.ownedMessages.keys().next().value);
    if (deliver(p, "gif", { id, src, sentAt: now })) s.emit("delivery", { id, status: "delivered" });
  });

  // YouTube playback is synchronized with tiny control messages only. Video/audio
  // content always streams directly from YouTube to each participant.
  /* /poll /img /wiki /define */
  let cmdTimes = [];
  const sentCards = new Set();
  s.on("cmd", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d) return;
    if (isSuspended(s)) return sendSuspended(s);
    const now = Date.now();
    cmdTimes = cmdTimes.filter((t) => now - t < 30000);
    if (cmdTimes.length >= 10) return s.emit("share_blocked", { reason: "Slow down a little." });
    cmdTimes.push(now);
    const clean = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
    const out = { type: d.type, id: now.toString(36) + Math.random().toString(36).slice(2, 8) };
    if (d.type === "info") { out.title = clean(d.title, 100); out.text = clean(d.text, 400); if (!out.title || !out.text) return; }
    else if (d.type === "remove") { out.id = clean(d.target, 30); if (!sentCards.has(out.id)) return; }
    else if (d.type === "poll") {
      out.question = clean(d.question, 150);
      out.options = (Array.isArray(d.options) ? d.options : []).slice(0, 4).map((v) => clean(v, 60)).filter(Boolean);
      if (!out.question || out.options.length < 2) return;
    } else if (d.type === "img") {
      out.url = clean(d.url, 300);
      if (!/^https:\/\/api\.openverse\.org\/v1\/images\/[\w-]+\/thumb\/$/.test(out.url)) return;
    } else if (d.type === "vote") { out.id = clean(d.poll, 30); out.choice = Number(d.choice) | 0; }
    else return;
    const words = [out.title, out.text, out.question, ...(out.options || [])].filter(Boolean).join(" \n ");
    if (words && (privacyViolation(words) || suspiciousUrl.test(words) || knownBadUrl.test(words))) return s.emit("share_blocked", { reason: "That was blocked for safety." });
    if (["info", "img", "poll"].includes(d.type)) sentCards.add(out.id);
    deliver(p, "cmd", { ...out, mine: false });
    s.emit("cmd", { ...out, mine: true });
  });
  s.on("yt_start", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || typeof d.videoId !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(d.videoId) || isSuspended(s)) return;
    const messageId = idOf(d.messageId);
    const title = typeof d.title === "string" ? d.title.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 120) : "";
    const payload = { videoId: d.videoId, title, messageId: messageId || null, playAt: Date.now() + 2600, vertical: d.vertical === true };
    deliver(p, "yt_start", payload);
    s.emit("yt_start", payload);
  });
  s.on("yt_control", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s)) return;
    const allowed = new Set(["play", "pause", "audio_on", "audio_off"]);
    if (!allowed.has(d.action)) return;
    deliver(p, "yt_control", { action: d.action, sentAt: Date.now() });
  });
  s.on("yt_close", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s)) return;
    const messageId = idOf(d.messageId);
    if (!messageId) return;
    deliver(p, "yt_close", { messageId });
  });

  // Links only: the pages and videos load directly in each person's browser.
  let shareTimes = [];
  s.on("share_open", async (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s)) return;
    const now = Date.now();
    shareTimes = shareTimes.filter((t) => now - t < 30000);
    if (shareTimes.length >= 6) return s.emit("share_blocked", { reason: "Too many links. Please wait a moment." });
    const url = safeShareUrl(d.url, s.handshake.headers.host);
    if (!url) {
      metrics.suspiciousLinks++;
      modEvent("Shared link blocked", "Unsafe or unsupported link; address not retained");
      return s.emit("share_blocked", { reason: "This link is not allowed." });
    }
    shareTimes.push(now);
    const payload = { id: crypto.randomUUID(), url, mode: ["media", "watch"].includes(d.mode) ? d.mode : "web" };
    if (payload.mode === "watch") {
      try { payload.videos = await findVideos(url, s.handshake.headers.host); }
      catch (e) { return s.emit("share_blocked", { reason: "Could not read that page." }); }
      if (s.partner !== p) return;
      if (!payload.videos.length) return s.emit("share_blocked", { reason: "No playable videos found on that page." });
    }
    if (payload.mode === "web") {
      payload.frame = await canFrame(url);
      if (s.partner !== p) return;
    }
    deliver(p, "share_open", { ...payload, mine: false });
    s.emit("share_open", { ...payload, mine: true });
  });
  let resolveTimes = [];
  s.on("watch_resolve", async (d, reply) => {
    if (typeof reply !== "function") return;
    const now = Date.now();
    resolveTimes = resolveTimes.filter((t) => now - t < 30000);
    const url = s.uid && d && !isSuspended(s) && resolveTimes.length < 8 && safeShareUrl(d.url, s.handshake.headers.host);
    if (!url) return reply({});
    resolveTimes.push(now);
    try {
      const { html, base } = await getPage(url);
      const best = pageSources(html, base).find((v) => safeShareUrl(v.url, s.handshake.headers.host));
      reply(best ? { url: best.url } : {});
    } catch (e) { reply({}); }
  });
  s.on("share_control", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s) || !["play", "pause", "seek"].includes(d.action)) return;
    const time = typeof d.time === "number" && d.time >= 0 && d.time < 86400 ? d.time : null;
    deliver(p, "share_control", { id: idOf(d.id), action: d.action, time });
  });
  s.on("share_close", (d) => {
    if (s.uid && s.partner && d) deliver(s.partner, "share_close", { id: idOf(d.id) });
  });

  s.on("read", (d) => { if (s.partner && d) { const id=idOf(d.id); if(s.partner.ownedMessages.has(id)) s.partner.emit("read", {id}); } });
  s.on("edit_msg", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || typeof d.text !== "string") return;
    if (isSuspended(s)) return sendSuspended(s);
    const id = idOf(d.id), original = d.text.trim().slice(0, 500);
    if (!id || !original) return;
    const privacyReason = privacyViolation(original);
    if (privacyReason) { metrics.suspiciousLinks++; modEvent("Edited privacy content blocked", "Personal address or phone-number pattern blocked; content not retained"); recordSafetySignal(s, "privacy"); return s.emit("message_blocked", { id, reason: privacyReason }); }
    const sentAt = s.ownedMessages.get(id);
    if (!sentAt || s.deletedMessages.has(id) || Date.now() - sentAt > 10 * 60 * 1000) return;
    if ((original.match(/https?:\/\//gi) || []).length > 2 || /(.)\1{11,}/u.test(original)) { metrics.spamBlocked++; return s.emit("message_blocked", { reason: "Edited message looks like spam." }); }
    if (suspiciousUrl.test(original) || knownBadUrl.test(original)) { metrics.suspiciousLinks++; modEvent("Suspicious edited link", "Edited message blocked"); return s.emit("message_blocked", { reason: "Edited message contains a suspicious link." }); }
    const { out, hit } = clean(original);
    const threatHit = isThreatOrHarassment(original);
    metrics.edits++; modEvent("Message edited", "Message content not stored in moderation log");
    if (hit || threatHit) { strike(s, original); recordSafetySignal(s, "abusive-language"); }
    if (s.partner !== p) return;
    deliver(p, "edit_msg", { id, text: threatHit ? "[Message hidden by safety filter]" : out, pii: detectPii(original) || undefined });
    s.emit("edit_ok", { id, text: threatHit ? "[Message hidden by safety filter]" : out });
  });

  s.on("react", (d) => {
    if (!s.partner || !d) return;
    if (d.emoji !== "" && !EMOJIS.includes(d.emoji)) return;
    deliver(s.partner, "react", { id: idOf(d.id), emoji: d.emoji });
  });

  s.on("delete", (d) => {
    if (!s.partner || !d) return;
    const id = idOf(d.id);
    if (!id || !s.ownedMessages.has(id)) return;
    s.deletedMessages.add(id);
    deliver(s.partner, "delete", { id });
  });

  s.on("typing_start", () => {
    if (s.partner) s.partner.emit("typing_start");
  });
  s.on("typing_stop", () => {
    if (s.partner) s.partner.emit("typing_stop");
  });
  // Compatibility for clients that have not refreshed yet.
  s.on("typing", () => {
    if (s.partner) s.partner.emit("typing_start");
  });

  s.on("kit", () => {
    const p = s.partner;
    if (!p || !s.kitReady) return;
    if (s.kit === "incoming") return friendUp(s, p);
    if (s.kit !== "none") return;
    s.kit = "sent";
    p.kit = "incoming";
    s.emit("kit_sent");
    p.emit("kit_request", { nick: "Friend" });
  });

  s.on("kit_reply", (d) => {
    const p = s.partner;
    if (!p || !d || s.kit !== "incoming") return;
    if (d.accept) return friendUp(s, p);
    s.blocked.add(p.uid);
    p.blocked.add(s.uid);
    s.kit = p.kit = "done";
    s.emit("block_add", { uid: p.uid });
    p.emit("kit_rejected", { uid: s.uid });
  });

  s.on("unfriend", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string") return;
    removeFriend(s, d.uid.slice(0, 40));
  });

  s.on("block_user", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string" || !/^[a-z0-9]{8,40}$/i.test(d.uid) || d.uid === s.uid) return;
    s.blocked.add(d.uid);
    removeFriend(s, d.uid);
    if (s.partner && s.partner.uid === d.uid) leave(s);
    s.emit("blocked_updated", { uid: d.uid, blocked: true });
    modEvent("User blocked", "A user blocked another account");
  });

  s.on("unblock_user", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string") return;
    s.blocked.delete(d.uid);
    s.emit("blocked_updated", { uid: d.uid, blocked: false });
  });

  s.on("invite", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string") return;
    if (isSuspended(s)) return sendSuspended(s);
    const t = online.get(d.uid);
    if (!s.friends.has(d.uid) || !t || !t.connected || t.away || !t.friends.has(s.uid)) return s.emit("invite_fail");
    t.emit("invite", { uid: s.uid, nick: "Friend" });
  });

  s.on("invite_reply", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string") return;
    const f = online.get(d.uid);
    if (!f || !s.friends.has(d.uid) || !f.friends.has(s.uid)) return;
    if (!d.accept) return f.emit("invite_declined", { nick: "Friend" });
    if (isSuspended(s) || isSuspended(f)) return;
    leave(s);
    leave(f);
    pair(s, f);
  });

  s.on("game_invite", (d) => {
    const p = s.partner;
    const types = ["ttt", "rps", "connect4", "emoji", "fms"];
    if (!s.uid || !p || !p.connected || !d || !types.includes(d.game) || isSuspended(s)) return;
    if ([...games.values()].some((g) => g.a === s || g.b === s || g.a === p || g.b === p) ||
        [...gameInvites.values()].some((x) => x.from === s || x.to === s || x.from === p || x.to === p)) return;
    const id = String(++gameCounter);
    gameInvites.set(id, { from: s, to: p, game: d.game, expires: Date.now() + 30000 });
    p.emit("game_invite", { id, game: d.game, nick: s.nick });
    s.emit("game_invite_sent", { game: d.game });
    if (p.isBot) setTimeout(() => gameReply(p, { id, accept: true }), 1200);
    setTimeout(() => {
      const inv = gameInvites.get(id);
      if (inv) {
        gameInvites.delete(id);
        if (inv.from.connected) inv.from.emit("game_invite_cancelled");
        if (inv.to.connected) inv.to.emit("game_invite_cancelled");
      }
    }, 30000);
  });

  s.on("game_invite_reply", (d) => gameReply(s, d));

  s.on("game_move", (d) => gameMove(s, d));

  s.on("game_close", (d) => {
    if (!d || typeof d.gameId !== "string") return;
    const g = games.get(d.gameId);
    if (g && (g.a === s || g.b === s)) endGame(g.id, "A player closed the game.");
  });

  s.on("compliment", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || isSuspended(s)) return;
    const i = Number(d.i);
    if (!Number.isInteger(i) || i < 0 || i >= COMPLIMENTS.length) return;
    const now = Date.now();
    if (now - s.lastCompliment < 15000) return s.emit("compliment_blocked", { reason: "Give it a moment before sending another compliment." });
    if (s.complimentCount >= 5) return s.emit("compliment_blocked", { reason: "You've sent plenty of compliments in this chat 💛" });
    s.lastCompliment = now;
    s.complimentCount++;
    metrics.compliments++;
    const c = COMPLIMENTS[i];
    deliver(p, "compliment", { id: "c" + now.toString(36) + i, text: c.t, style: c.s });
    s.emit("compliment_sent", { text: c.t, style: c.s });
  });

  s.on("report", () => {
    const p = s.partner;
    if (!s.uid || !p || !p.uid) return;
    metrics.reports++; modEvent("User report", "A chat report was submitted");
    const pr = prof(p.uid);
    if (pr.reportedBy.has(s.uid)) return s.emit("reported", { already: true });
    pr.reportedBy.add(s.uid);
    console.log("REPORT:", s.uid, "reported", p.uid, "(" + pr.reportedBy.size + "/" + pr.reportLimit + ")");
    s.emit("reported", { already: false });
    if (pr.reportedBy.size >= pr.reportLimit) suspend(p.uid, "reports");
  });

  s.on("appeal", (d) => {
    if (!s.uid || !d) return;
    const pr = prof(s.uid);
    if (d.kind === "strike") {
      const st = pr.strikes.find((x) => x.id === d.strikeId);
      if (!st || st.appealed) return;
      st.appealed = true;
      pushAppeal({ uid: s.uid, nick: s.nick, kind: "strike", strikeId: st.id, text: "A message triggered the language-safety filter. Message content was not retained." });
    } else if (d.kind === "suspension") {
      if (!isSuspended(s) || pr.appealPending) return;
      pr.appealPending = true;
      const why = pr.reason === "reports" ? "user reports" : "abusive language";
      pushAppeal({ uid: s.uid, nick: s.nick, kind: "suspension", text: "Suspended for: " + why });
      s.emit("appeal_ok");
    }
  });

  s.on("disconnect", (reason) => {
    const intentional = reason === "client namespace disconnect" || reason === "server namespace disconnect";
    if (s.uid && s.partner && online.get(s.uid) === s && !intentional && !isSuspended(s)) {
      // network drop: keep the chat open for a short time so the user can reconnect
      s.away = true;
      s.graceUntil = Date.now() + RECOVERY_MS;
      s.partner.emit("partner_online", { online: false, grace: true, ms: RECOVERY_MS });
      s.graceTimer = setTimeout(() => expireAway(s), RECOVERY_MS);
      sendOnline();
      return;
    }
    leave(s);
    if (s.uid && online.get(s.uid) === s) {
      online.delete(s.uid);
      notifyFriends(s);
    }
    sendOnline();
  });
});

/* ---------- Admin ---------- */
function esc(t) {
  return String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function sameKey(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

app.get("/admin/data", (req,res) => {
  if(!ADMIN_KEY||!sameKey(req.query.key,ADMIN_KEY)) return res.status(404).json({error:"Not found"});
  res.setHeader("Cache-Control","no-store");
  res.json({online:online.size,waiting:queue.length,activeChats:Math.floor([...online.values()].filter(x=>x.partner).length/2),metrics,moderation:moderationEvents.slice(0,35),pendingAppeals:appeals.filter(a=>a.status==="pending").length,uptimeSeconds:Math.floor(process.uptime())});
});

app.get("/admin", (req, res) => {
  if (!ADMIN_KEY || !sameKey(req.query.key, ADMIN_KEY)) return res.status(404).send("Not found");
  const key = esc(req.query.key);
  const pending = appeals.filter((a) => a.status === "pending");
  const rows = pending.map((a) =>
    '<div style="border:1px solid #ccc;border-radius:10px;padding:10px;margin:10px 0">' +
    "<b>" + esc(a.kind) + "</b> from " + esc(a.nick) + " (" + esc(a.uid.slice(0, 6)) + ")<br>" +
    '<div style="margin:8px 0;padding:8px;background:#f3f3f3;border-radius:8px">' + esc(a.text) + "</div>" +
    '<form method="post" action="/admin/resolve">' +
    '<input type="hidden" name="key" value="' + key + '">' +
    '<input type="hidden" name="id" value="' + a.id + '">' +
    '<button name="action" value="approve" style="padding:8px 14px">Approve</button> ' +
    '<button name="action" value="reject" style="padding:8px 14px">Reject</button>' +
    "</form></div>"
  ).join("") || "<p>No pending appeals.</p>";
  res.send('<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + SITE_NAME + ' Admin</title>' +
    '<style>body{font:15px system-ui;max-width:980px;margin:auto;padding:18px;background:#f4f6fb;color:#182033}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}.card,.panel{background:white;padding:16px;border:1px solid #e5e7eb;border-radius:15px}.num{font-size:28px;font-weight:800}.panel{margin:14px 0}small{color:#64748b}</style>' +
    '<body><h1>' + SITE_NAME + ' · Admin</h1><p><small>Live analytics and moderation overview. Refreshes every 5 seconds.</small></p><div class="cards" id="cards"></div><div class="panel"><h2>Real-time moderation activity</h2><div id="events">Loading…</div></div><div class="panel"><h2>Pending appeals</h2>' + rows + '</div><script>const key=' + JSON.stringify(req.query.key) + ';async function refresh(){try{const d=await (await fetch("/admin/data?key="+encodeURIComponent(key),{cache:"no-store"})).json();const vals=[["Online",d.online],["Active chats",d.activeChats],["Waiting",d.waiting],["Matches",d.metrics.matches],["Messages",d.metrics.messages],["Edited",d.metrics.edits],["Spam blocked",d.metrics.spamBlocked],["Suspicious links",d.metrics.suspiciousLinks],["Abuse patterns",d.metrics.abusePatterns||0],["Compliments",d.metrics.compliments],["Reports",d.metrics.reports],["Pending appeals",d.pendingAppeals]];document.getElementById("cards").innerHTML=vals.map(x=>"<div class=card><small>"+x[0]+"</small><div class=num>"+x[1]+"</div></div>").join("");document.getElementById("events").innerHTML=d.moderation.length?d.moderation.map(e=>"<p><b>"+new Date(e.time).toLocaleTimeString()+" · "+e.type+"</b><br><small>"+e.detail.replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]))+"</small></p>").join(""):"No moderation events yet.";}catch(e){document.getElementById("events").textContent="Unable to load analytics."}}refresh();setInterval(refresh,5000);</script></body>');
});

app.post("/admin/resolve", (req, res) => {
  const b = req.body || {};
  if (!ADMIN_KEY || !sameKey(b.key, ADMIN_KEY)) return res.status(404).send("Not found");
  resolveAppeal(Number(b.id), b.action === "approve");
  res.redirect("/admin?key=" + encodeURIComponent(b.key));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(SITE_NAME + " running on port " + PORT));