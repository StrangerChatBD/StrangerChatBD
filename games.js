// Hard-level AI player for the six existing games. The bot is always Player 2.
const zlib = require("zlib");

const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function ttt(b, me) { // perfect minimax
  if (LINES.some(([x,y,z]) => b[x] && b[x] === b[y] && b[x] === b[z])) return { score: -1 - b.filter((v) => !v).length };
  let best = null;
  for (let i = 0; i < 9; i++) if (!b[i]) {
    b[i] = me;
    const score = -ttt(b, me === "O" ? "X" : "O").score;
    b[i] = null;
    if (!best || score > best.score) best = { score, cell: i };
  }
  return best || { score: 0 };
}

const FOURS = [];
for (let r = 0; r < 6; r++) for (let c = 0; c < 7; c++)
  for (const [dr, dc] of [[0,1],[1,0],[1,1],[1,-1]]) {
    const er = r + 3 * dr, ec = c + 3 * dc;
    if (er < 6 && ec >= 0 && ec < 7) FOURS.push([0,1,2,3].map((k) => (r + k * dr) * 7 + c + k * dc));
  }
function evaluate(b) { // positive is good for the bot ("Y")
  let s = 0;
  for (const w of FOURS) {
    let y = 0, x = 0;
    for (const i of w) { if (b[i] === "Y") y++; else if (b[i]) x++; }
    if (y === 4) return 1e6;
    if (x === 4) return -1e6;
    if (!x) s += [0,1,5,40][y];
    if (!y) s -= [0,1,5,50][x];
  }
  return s;
}
function c4(b, depth, a, z, bot) { // alpha-beta search
  const e = evaluate(b);
  if (Math.abs(e) >= 1e6) return { score: e + Math.sign(e) * depth };
  if (!depth) return { score: e };
  let best = null;
  for (const col of [3,2,4,1,5,0,6]) {
    let r = 5; while (r >= 0 && b[r * 7 + col]) r--;
    if (r < 0) continue;
    b[r * 7 + col] = bot ? "Y" : "R";
    const score = c4(b, depth - 1, a, z, !bot).score;
    b[r * 7 + col] = null;
    if (!best || (bot ? score > best.score : score < best.score)) best = { score, col };
    if (bot) a = Math.max(a, score); else z = Math.min(z, score);
    if (a >= z) break;
  }
  return best || { score: 0 };
}

function png(strokes) { // drawing -> 200x200 grayscale PNG so Gemini can see it
  const N = 200, px = Buffer.alloc((N + 1) * N, 255);
  for (let y = 0; y < N; y++) px[y * (N + 1)] = 0;
  const dot = (x, y) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const X = Math.round(x) + dx, Y = Math.round(y) + dy;
    if (X >= 0 && X < N && Y >= 0 && Y < N) px[Y * (N + 1) + X + 1] = 0; } };
  for (const s of strokes) s.points.forEach((p, i) => {
    const q = s.points[i - 1] || p;
    for (let t = 0; t <= 100; t++) dot((q.x + (p.x - q.x) * t / 100) * N, (q.y + (p.y - q.y) * t / 100) * N);
  });
  const crc = (buf) => { let c = ~0; for (const v of buf) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(N, 0); head.writeUInt32BE(N, 4); head[8] = 8;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(px)), chunk("IEND", Buffer.alloc(0))]);
}

function createPlayer(bot, ask, words, say) {
  let id = null, strokes = [], timer = null, guesses = 0, busy = "", seen = new Set();
  const rpsSeen = [];
  const later = (ms, fn) => { const game = id; setTimeout(() => { if (game && game === id) fn(); }, ms); };
  const move = (d) => bot.move(Object.assign({ gameId: id }, d));
  const gen = async (parts) => {
    try { return await ask([{ role: "user", parts }], "You are playing a party game. Reply with only the answer, clean and family friendly."); }
    catch (e) { console.error("AI game error:", e.message); return null; }
  };
  async function guessDrawing() {
    if (!strokes.length || guesses >= 8) return;
    guesses++;
    const game = id;
    const a = await gen([{ inlineData: { mimeType: "image/png", data: png(strokes).toString("base64") } },
      { text: "Which one of these is drawn? " + words.join(", ") }]);
    if (a && game === id) move({ guess: a.slice(0, 60) });
  }
  return (ev, d) => {
    if (ev === "game_start") { id = d.gameId; strokes = []; guesses = 0; busy = ""; seen = new Set();
      if (d.game === "rps") later(1500, () => {
        const all = ["rock","paper","scissors"], n = all.map((c) => rpsSeen.filter((v) => v === c).length);
        const max = Math.max(...n); // counter the user's favourite from earlier rounds, never peeking
        const i = max ? n.indexOf(max) : Math.floor(Math.random() * 3);
        move({ choice: all[max ? (i + 1) % 3 : i] });
      });
    } else if (ev === "game_state") {
      if (d.results) rpsSeen.push(d.results.choices[0]);
      if (d.game === "ttt" && d.yourTurn) later(900, () => move({ cell: ttt(d.board.slice(), "O").cell }));
      if (d.game === "connect4" && d.yourTurn) later(900, () => move({ column: c4(d.board.slice(), 7, -Infinity, Infinity, true).col }));
      if (d.game === "emoji" && !busy) { busy = "emoji";
        const tried = [], attempt = async () => {
          const game = id;
          const a = await gen([{ text: `Emoji puzzle: ${d.prompt} Pattern: ${d.hint}. Wrong so far: ${tried.join(", ") || "none"}. Answer?` }]);
          if (game !== id) return;
          if (a) { tried.push(a); move({ guess: a.slice(0, 60) }); }
          if (tried.length < 4) later(7000, attempt);
        };
        later(6000, attempt);
      }
      if (d.game === "fms" && d.fms) {
        d.fms.entries.forEach((e, i) => { if (!e.mine && !seen.has(i)) { seen.add(i); if (Math.random() < 0.6) later(700, () => move({ laugh: i })); } });
        if (d.yourTurn && d.fms.starter && busy !== "r" + d.fms.round) { busy = "r" + d.fms.round;
          later(2000, async () => {
            const game = id;
            const a = await gen([{ text: `Finish this sentence in a very funny way, under 80 characters, in Banglish or simple English. Write only the ending: ${d.fms.starter}` }]);
            if (game === id) move({ text: (a || "ar tarpor ami ghumiye porlam").slice(0, 100) });
          });
        }
      }
    } else if (ev === "draw_stroke") {
      strokes.push(d); clearTimeout(timer);
      const game = id; timer = setTimeout(() => { if (game === id) guessDrawing(); }, 2500);
    } else if (ev === "draw_clear") { strokes = []; clearTimeout(timer); }
    else if (ev === "game_over") { id = null;
      say(d.winner === "you" ? "Ami jitlam 😎 arekta hobe?" : d.winner === "opponent" ? "Tumi jitso! Darun 👏" : "Bhalo khela holo 😄");
    } else if (ev === "game_ended") id = null;
  };
}
module.exports = { createPlayer, ttt, c4, png };
