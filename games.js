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

function png(strokes) { // drawing -> grayscale PNG (same shape as the canvas) so Gemini can see it
  const W = 360, H = 260, px = Buffer.alloc((W + 1) * H, 255);
  for (let y = 0; y < H; y++) px[y * (W + 1)] = 0;
  for (const s of strokes) {
    const ink = String(s.color).toLowerCase() === "#ffffff" ? 255 : 0;
    const r = Math.max(1, Math.round((s.width || 4) / 3));
    s.points.forEach((p, i) => {
      const q = s.points[i - 1] || p;
      for (let t = 0; t <= 150; t++) {
        const x = Math.round((q.x + (p.x - q.x) * t / 150) * W), y = Math.round((q.y + (p.y - q.y) * t / 150) * H);
        for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++)
          if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < H) px[(y + dy) * (W + 1) + x + dx + 1] = ink;
      }
    });
  }
  const crc = (buf) => { let c = ~0; for (const v of buf) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(px)), chunk("IEND", Buffer.alloc(0))]);
}

// Ready-made sketches, one per word. Lines are "x,y x,y"; circles are "o x y r" (0-100).
const ART = {
  "sunflower": "o 50 32 11;50,21 45,6 55,6 50,21;60,27 75,15 79,27 61,34;58,41 70,55 56,57 51,43;42,41 30,55 44,57 49,43;40,27 25,15 21,27 39,34;50,57 50,95;50,80 68,70 50,88",
  "bicycle": "o 25 65 18;o 75 65 18;25,65 42,40 66,40 50,65 25,65;42,40 50,65;75,65 64,30 74,28;42,40 40,33;34,33 47,33",
  "airplane": "10,52 75,44 90,50 75,56 10,52;48,48 30,18 42,18 64,45;48,55 30,85 42,85 64,55;15,51 8,35 18,36 26,50",
  "ice cream": "30,45 50,95 70,45 30,45;o 40 35 13;o 60 35 13;o 50 20 13;38,55 60,70;62,55 42,70",
  "rainbow": "10,80 15,48 32,28 50,22 68,28 85,48 90,80;20,80 24,54 36,39 50,33 64,39 76,54 80,80;30,80 34,60 42,49 50,45 58,49 66,60 70,80",
  "guitar": "o 40 70 20;o 50 50 13;o 42 66 6;52,44 78,14;58,50 84,20;76,8 90,18 84,24 72,14 76,8",
  "turtle": "20,65 28,42 45,32 62,42 70,65 20,65;o 80 58 9;28,65 24,80 34,80 36,65;55,65 57,80 67,80 63,65;20,62 10,68 22,65;45,32 45,65;30,50 62,50",
  "castle": "15,90 15,35 22,35 22,42 30,42 30,35 37,35 37,55 63,55 63,35 70,35 70,42 78,42 78,35 85,35 85,90 15,90;42,90 42,72 50,66 58,72 58,90;50,55 50,30 64,35 50,40",
  "rickshaw": "o 28 72 16;o 78 75 13;28,72 45,55 65,55 78,75;14,50 20,20 40,18 48,38;16,50 48,50 48,62;65,55 64,42 72,40;55,55 55,45",
  "river boat": "12,55 88,55 72,72 28,72 12,55;30,55 36,38 64,38 70,55;78,55 92,25;5,80 15,76 25,80 35,76 45,80 55,76 65,80 75,76 85,80 95,76",
  "mango": "50,25 70,30 80,50 72,75 50,85 32,80 22,65 28,52 42,45 50,25;50,25 48,12;48,14 68,6 72,18 52,20",
  "cricket bat": "62,10 72,16 56,42 48,37 62,10;48,37 62,45 38,90 24,82 48,37;o 75 75 9;69,69 81,81",
  "elephant": "o 58 45 26;o 30 40 17;16,45 10,70 14,82 22,78 19,70 27,55;o 26 34 2;36,28 50,30 46,55 36,52;42,68 42,90 52,90 52,71;68,69 68,90 78,90 78,63;83,42 94,58",
  "umbrella": "10,50 20,28 35,17 50,14 65,17 80,28 90,50 10,50;50,14 50,8;50,50 50,85 45,92 38,88",
  "butterfly": "50,25 50,80;50,40 22,15 12,35 22,50 50,52;50,40 78,15 88,35 78,50 50,52;50,55 25,62 28,80 42,82 50,65;50,55 75,62 72,80 58,82 50,65;50,25 40,10;50,25 60,10",
  "pizza": "15,25 50,92 85,25;15,25 30,16 50,13 70,16 85,25 15,25;o 38 38 7;o 62 40 7;o 50 62 7"
};
function sketch(word) {
  const fit = (x, y) => ({ x: 0.14 + x * 0.0072, y: y * 0.01 }); // keeps circles round
  return (ART[word] || "").split(";").map((part) => {
    if (part[0] === "o") {
      const [, cx, cy, r] = part.split(" ").map(Number);
      return Array.from({ length: 25 }, (_, i) => fit(cx + r * Math.cos(i / 24 * 2 * Math.PI), cy + r * Math.sin(i / 24 * 2 * Math.PI)));
    }
    return part.split(" ").map((p) => fit(...p.split(",").map(Number)));
  });
}

function createPlayer(bot, ask, words) {
  let id = null, round = 0, strokes = [], timer = null, wrong = [], busy = "", looking = false, seen = new Set();
  const rpsSeen = [];
  // "round" changes on every game_start, so old timers never act on a new turn
  const later = (ms, fn) => { const r = round; setTimeout(() => { if (id && r === round) fn(); }, ms); };
  const move = (d) => bot.move(Object.assign({ gameId: id }, d));
  const note = (text) => { const u = bot.partner; if (u && u.connected) u.emit("game_note", { text }); };
  const gen = async (parts) => {
    try { return await ask([{ role: "user", parts }], "You are playing a party game. Reply with only the answer, clean and family friendly."); }
    catch (e) { console.error("AI game error:", e.message); return null; }
  };
  async function guessDrawing() {
    if (looking || !strokes.length || wrong.length >= 10) return;
    looking = true;
    const r = round;
    const a = await gen([{ inlineData: { mimeType: "image/png", data: png(strokes).toString("base64") } },
      { text: `This is a quick hand-drawn sketch. It is one of: ${words.join(", ")}. Already wrong: ${wrong.join(", ") || "none"}. Which one is it?` }]);
    looking = false;
    if (!a || !id || r !== round) return;
    const guess = a.slice(0, 60);
    note("AI guesses: " + guess);
    wrong.push(guess);
    move({ guess });
  }
  function draw(word) {
    sketch(word).forEach((points, i) => later(1200 + i * 900, () => move({ points, color: "#202536", width: 4 })));
  }
  return (ev, d) => {
    if (ev === "game_start") { id = d.gameId; round++; strokes = []; wrong = []; busy = ""; looking = false; seen = new Set(); clearTimeout(timer);
      if (d.game === "rps") later(1500, () => {
        const all = ["rock","paper","scissors"], n = all.map((c) => rpsSeen.filter((v) => v === c).length);
        const max = Math.max(...n); // counter the user's favourite from earlier rounds, never peeking
        const i = max ? n.indexOf(max) : Math.floor(Math.random() * 3);
        move({ choice: all[max ? (i + 1) % 3 : i] });
      });
    } else if (ev === "game_state") {
      if (d.results) rpsSeen.push(d.results.choices[0]);
      if (d.game === "draw" && d.drawer && busy !== "draw") { busy = "draw"; draw(d.word); }
      if (d.game === "ttt" && d.yourTurn) later(900, () => move({ cell: ttt(d.board.slice(), "O").cell }));
      if (d.game === "connect4" && d.yourTurn) later(900, () => move({ column: c4(d.board.slice(), 7, -Infinity, Infinity, true).col }));
      if (d.game === "emoji" && !busy) { busy = "emoji";
        const tried = [], attempt = async () => {
          const r = round;
          const a = await gen([{ text: `Emoji puzzle: ${d.prompt} Pattern: ${d.hint}. Wrong so far: ${tried.join(", ") || "none"}. Answer?` }]);
          if (r !== round || !id) return;
          if (a) { tried.push(a); move({ guess: a.slice(0, 60) }); }
          if (tried.length < 4) later(7000, attempt);
        };
        later(6000, attempt);
      }
      if (d.game === "fms" && d.fms) {
        d.fms.entries.forEach((e, i) => { if (!e.mine && !seen.has(i)) { seen.add(i); if (Math.random() < 0.6) later(700, () => move({ laugh: i })); } });
        if (d.yourTurn && d.fms.starter && busy !== "r" + d.fms.round) { busy = "r" + d.fms.round;
          later(2000, async () => {
            const r = round;
            const a = await gen([{ text: `Finish this sentence in a very funny way, under 80 characters, in Banglish or simple English. Write only the ending: ${d.fms.starter}` }]);
            if (r === round && id) move({ text: (a || "ar tarpor ami ghumiye porlam").slice(0, 100) });
          });
        }
      }
    } else if (ev === "draw_stroke") {
      if (busy === "draw") return; // the AI's own sketch
      strokes.push(d); clearTimeout(timer);
      const r = round; timer = setTimeout(() => { if (r === round && id) guessDrawing(); }, 1500);
    } else if (ev === "draw_clear") { strokes = []; clearTimeout(timer); }
    else if (ev === "game_over" || ev === "game_ended") { id = null; clearTimeout(timer); }
  };
}
module.exports = { createPlayer, ttt, c4, png, sketch };
