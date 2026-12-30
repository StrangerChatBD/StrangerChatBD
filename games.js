// Hard-level AI player for the games. The bot is always Player 2.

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

function createPlayer(bot, ask, words) {
  let id = null, round = 0, busy = "", seen = new Set();
  const rpsSeen = [];
  // "round" changes on every game_start, so old timers never act on a new turn
  const later = (ms, fn) => { const r = round; setTimeout(() => { if (id && r === round) fn(); }, ms); };
  const move = (d) => bot.move(Object.assign({ gameId: id }, d));
  const gen = async (parts) => {
    try { return await ask([{ role: "user", parts }], "You are playing a party game. Reply with only the answer, clean and family friendly."); }
    catch (e) { console.error("AI game error:", e.message); return null; }
  };
  return (ev, d) => {
    if (ev === "game_start") { id = d.gameId; round++; busy = ""; seen = new Set();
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
    }
    else if (ev === "game_over" || ev === "game_ended") { id = null; }
  };
}
module.exports = { createPlayer, ttt, c4 };
