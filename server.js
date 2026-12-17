const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server);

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
    indexCache = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8")
      .replace(/__TURNSTILE_SITE_KEY__/g, TURNSTILE_SITE_KEY);
  }
  return indexCache;
}
app.get("/", (req, res) => {
  try {
    res.type("html").send(getIndex());
  } catch (e) {
    console.error("Cannot read public/index.html:", e.message);
    res.status(500).send(SITE_NAME + " is starting. Please refresh.");
  }
});
app.get("/index.html", (req, res) => res.redirect("/"));
app.get("/healthz", (req, res) => res.send("ok"));
app.use(express.static(path.join(__dirname, "public"), { index: false }));

/* ---------- Bad words ---------- */
const BAD = new RegExp("\\b(" + [
  "f+u+c+k\\w*", "motherf\\w*", "s+h+i+t+\\w*", "bitch\\w*", "asshole\\w*", "bastard\\w*",
  "cunt\\w*", "whore\\w*", "slut\\w*", "nigg(?:a|er)\\w*", "fagg?ot\\w*", "retard\\w*", "dickhead\\w*"
].join("|") + ")\\b", "gi");

function clean(text) {
  let hit = false;
  const out = text.replace(BAD, () => { hit = true; return "***"; });
  return { out, hit };
}

/* ---------- State ---------- */
let counter = 0;
let queue = [];
const online = new Map();
const profiles = new Map();
const appeals = [];
const gameInvites = new Map();
const games = new Map();
let gameCounter = 0;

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

function leave(s) {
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
    p.emit("ended");
    p.partner = null;
    p.kit = "none";
    p.kitReady = false;
  }
  s.partner = null;
  s.kit = "none";
  s.kitReady = false;
}

function canMatch(a, b) {
  return a !== b && b.connected && !b.partner && !a.blocked.has(b.uid) && !b.blocked.has(a.uid) && !isSuspended(b);
}

function pair(a, b) {
  a.partner = b;
  b.partner = a;
  a.sentCount = 0;
  b.sentCount = 0;
  const friends = a.friends.has(b.uid) && b.friends.has(a.uid);
  a.kit = b.kit = friends ? "done" : "none";
  a.kitReady = b.kitReady = friends;
  a.emit("matched", { friend: friends });
  b.emit("matched", { friend: friends });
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
  a.friends.add(b.uid);
  b.friends.add(a.uid);
  a.kit = b.kit = "done";
  a.emit("friend_added", { uid: b.uid, nick: b.nick });
  b.emit("friend_added", { uid: a.uid, nick: a.nick });
  presence(a);
  presence(b);
}

function strike(s, original) {
  const pr = prof(s.uid);
  const now = Date.now();
  const id = ++counter;
  pr.strikes.push({ id, text: original, time: now, appealed: false, revoked: false, consumed: false });
  pr.strikes = pr.strikes.filter((x) => now - x.time < STRIKE_TTL_MS).slice(-50);
  const active = pr.strikes.filter((x) => !x.revoked && !x.consumed).length;
  s.emit("warn", { strikeId: id, count: Math.min(active, MAX_STRIKES), max: MAX_STRIKES, minutes: SUSPEND_MIN });
  if (active >= MAX_STRIKES) suspend(s.uid, "abuse");
}

function sendOnline() {
  io.emit("online", io.engine.clientsCount);
}

/* ---------- Games ---------- */
function gameState(g) {
  const data = { gameId: g.id, game: g.type, board: g.board, turn: g.turn, moves: g.moves || 0 };
  if (g.type === "rps") {
    data.chosen = [!!g.choices[0], !!g.choices[1]];
    data.results = g.results || null;
  }
  [g.a, g.b].forEach((sock, i) => {
    if (sock && sock.connected) sock.emit("game_state", Object.assign({}, data, {
      mark: g.type === "ttt" ? (i === 0 ? "X" : "O") : (i === 0 ? "Player 1" : "Player 2"),
      yourTurn: g.turn === i && !(g.type === "rps" && g.choices[i])
    }));
  });
}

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

function finishGame(g, winner) {
  g.finished = true;
  [g.a, g.b].forEach((sock, i) => {
    if (sock && sock.connected) sock.emit("game_over", {
      winner: winner === "draw" ? "draw" : (winner === i ? "you" : "opponent"),
      game: g.type
    });
  });
  games.delete(g.id);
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

io.on("connection", (s) => {
  s.uid = null;
  s.nick = "Guest";
  s.friends = new Set();
  s.blocked = new Set();
  s.partner = null;
  s.kit = "none";
  s.kitReady = false;
  s.sentCount = 0;
  s.lastMsg = 0;
  sendOnline();

  let evCount = 0;
  let evReset = Date.now() + 10000;
  s.use((packet, next) => {
    const now = Date.now();
    if (now > evReset) { evCount = 0; evReset = now + 10000; }
    if (++evCount > 80) return;
    next();
  });

  const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string").slice(0, 500) : []);
  const idOf = (v) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, 40) : "");

  s.on("hello", (d) => {
    if (s.uid) return;
    if (!d || typeof d.uid !== "string" || !/^[a-z0-9]{8,40}$/i.test(d.uid)) return;
    s.uid = d.uid;
    s.nick = String(d.nick || "Guest").replace(/[^\w ]/g, "").slice(0, 20) || "Guest";
    s.friends = new Set(strs(d.friends));
    s.blocked = new Set(strs(d.blocked));
    online.set(s.uid, s);
    presence(s);
    notifyFriends(s);
    if (isSuspended(s)) sendSuspended(s);
  });

  s.on("find", () => {
    if (!s.uid) return;
    if (isSuspended(s)) return sendSuspended(s);
    leave(s);
    const idx = queue.findIndex((o) => canMatch(s, o));
    if (idx >= 0) {
      const o = queue.splice(idx, 1)[0];
      pair(s, o);
    } else {
      queue.push(s);
    }
  });

  s.on("msg", (d) => {
    const p = s.partner;
    if (!s.uid || !p || !d || typeof d.text !== "string") return;
    if (isSuspended(s)) return sendSuspended(s);
    const now = Date.now();
    if (now - s.lastMsg < 300) return;
    s.lastMsg = now;
    const original = d.text.trim().slice(0, 500);
    const id = idOf(d.id);
    if (!original || !id) return;
    const { out, hit } = clean(original);
    const reply = d.reply && d.reply.id
      ? { id: idOf(d.reply.id), text: String(d.reply.text || "").slice(0, 100) }
      : null;

    s.sentCount++;
    if (hit) {
      s.emit("masked", { id, text: out });
      strike(s, original);
    }
    if (!s.partner) return;

    if (!s.kitReady && s.kit === "none" && s.sentCount >= 3 && p.sentCount >= 3) {
      s.kitReady = p.kitReady = true;
      s.emit("kit_ready");
      p.emit("kit_ready");
    }

    if (s.partner === p) p.emit("msg", { id, text: out, reply });
  });

  s.on("react", (d) => {
    if (!s.partner || !d) return;
    if (d.emoji !== "" && !EMOJIS.includes(d.emoji)) return;
    s.partner.emit("react", { id: idOf(d.id), emoji: d.emoji });
  });

  s.on("delete", (d) => {
    if (!s.partner || !d) return;
    s.partner.emit("delete", { id: idOf(d.id) });
  });

  s.on("typing", () => {
    if (s.partner) s.partner.emit("typing");
  });

  s.on("kit", () => {
    const p = s.partner;
    if (!p || !s.kitReady) return;
    if (s.kit === "incoming") return friendUp(s, p);
    if (s.kit !== "none") return;
    s.kit = "sent";
    p.kit = "incoming";
    s.emit("kit_sent");
    p.emit("kit_request", { nick: s.nick });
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

  s.on("invite", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string") return;
    if (isSuspended(s)) return sendSuspended(s);
    const t = online.get(d.uid);
    if (!s.friends.has(d.uid) || !t || !t.friends.has(s.uid)) return s.emit("invite_fail");
    t.emit("invite", { uid: s.uid, nick: s.nick });
  });

  s.on("invite_reply", (d) => {
    if (!s.uid || !d || typeof d.uid !== "string") return;
    const f = online.get(d.uid);
    if (!f || !s.friends.has(d.uid) || !f.friends.has(s.uid)) return;
    if (!d.accept) return f.emit("invite_declined", { nick: s.nick });
    if (isSuspended(s) || isSuspended(f)) return;
    leave(s);
    leave(f);
    pair(s, f);
  });

  s.on("game_invite", (d) => {
    const p = s.partner;
    const types = ["ttt", "rps", "connect4"];
    if (!s.uid || !p || !p.connected || !d || !types.includes(d.game) || isSuspended(s)) return;
    if ([...games.values()].some((g) => g.a === s || g.b === s || g.a === p || g.b === p) ||
        [...gameInvites.values()].some((x) => x.from === s || x.to === s || x.from === p || x.to === p)) return;
    const id = String(++gameCounter);
    gameInvites.set(id, { from: s, to: p, game: d.game, expires: Date.now() + 30000 });
    p.emit("game_invite", { id, game: d.game, nick: s.nick });
    s.emit("game_invite_sent", { game: d.game });
    setTimeout(() => {
      const inv = gameInvites.get(id);
      if (inv) {
        gameInvites.delete(id);
        if (inv.from.connected) inv.from.emit("game_invite_cancelled");
        if (inv.to.connected) inv.to.emit("game_invite_cancelled");
      }
    }, 30000);
  });

  s.on("game_invite_reply", (d) => {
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
      choices: [null, null], results: null, finished: false
    };
    games.set(g.id, g);
    [g.a, g.b].forEach((sock, i) => sock.emit("game_start", {
      gameId: g.id, game: g.type, mark: g.type === "ttt" ? (i === 0 ? "X" : "O") : null
    }));
    gameState(g);
  });

  s.on("game_move", (d) => {
    if (!d || typeof d.gameId !== "string") return;
    const g = games.get(d.gameId);
    if (!g || g.finished || (g.a !== s && g.b !== s)) return;
    const player = g.a === s ? 0 : 1;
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
  });

  s.on("game_close", (d) => {
    if (!d || typeof d.gameId !== "string") return;
    const g = games.get(d.gameId);
    if (g && (g.a === s || g.b === s)) endGame(g.id, "A player closed the game.");
  });

  s.on("report", () => {
    const p = s.partner;
    if (!s.uid || !p || !p.uid) return;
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
      pushAppeal({ uid: s.uid, nick: s.nick, kind: "strike", strikeId: st.id, text: st.text });
    } else if (d.kind === "suspension") {
      if (!isSuspended(s) || pr.appealPending) return;
      pr.appealPending = true;
      const why = pr.reason === "reports" ? "user reports" : "abusive language";
      pushAppeal({ uid: s.uid, nick: s.nick, kind: "suspension", text: "Suspended for: " + why });
      s.emit("appeal_ok");
    }
  });

  s.on("disconnect", () => {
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
    '<body style="font-family:sans-serif;max-width:600px;margin:auto;padding:12px"><h2>' + SITE_NAME + ' appeals</h2>' + rows + "</body>");
});

app.post("/admin/resolve", (req, res) => {
  const b = req.body || {};
  if (!ADMIN_KEY || !sameKey(b.key, ADMIN_KEY)) return res.status(404).send("Not found");
  resolveAppeal(Number(b.id), b.action === "approve");
  res.redirect("/admin?key=" + encodeURIComponent(b.key));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(SITE_NAME + " running on port " + PORT));
