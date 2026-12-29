// AI chat partner (Gemini), used only when no real person is free. Always labelled as AI.
const crypto = require("crypto");
const { createPlayer } = require("./games");

const KEY = (process.env.GEMINI_API_KEY || "").trim();
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const MAX_REPLIES = 40;       // per chat
const MAX_PER_MINUTE = 60;    // whole server (cost guard)
let windowStart = 0, used = 0;

const PROMPT = `You are "Unity AI", a chat companion on a Bangladeshi 18+ stranger chat app. The screen already tells the user you are an AI.
- Chat like a friendly Bangladeshi friend: casual, warm, short (1-2 sentences), an emoji now and then.
- Match the user's script: Bangla letters -> Bangla; Banglish (Bangla in English letters) -> Banglish; English -> simple English.
- Never claim or hint that you are human. If asked, or asked your age, location, job or personal life, say honestly that you are an AI and have none, then continue the chat.
- You may talk about Bangladeshi life (food, cricket, exams, weather, songs) without inventing personal experiences.
- The user can invite you to the app's games, and you accept.
- No sexual content, hate, or political campaigning. Never ask for phone numbers, addresses, photos, passwords or money.
- If the user mentions self-harm or suicide, respond with care, urge them to contact someone they trust now, and give Bangladesh emergency number 999.`;

async function ask(history, system = PROMPT) {
  const now = Date.now();
  if (now - windowStart > 60000) { windowStart = now; used = 0; }
  if (++used > MAX_PER_MINUTE) return null;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: history,
      generationConfig: { maxOutputTokens: 400, thinkingConfig: { thinkingLevel: "minimal" } }
    }),
    signal: AbortSignal.timeout(12000)
  });
  if (!r.ok) throw new Error("Gemini HTTP " + r.status);
  const data = await r.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  return parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim().slice(0, 500) || null;
}

// A stand-in "socket" so the existing chat handlers work unchanged.
function createBot(user, clean, words) {
  let player;
  const history = [];
  let replies = 0, busy = false, waiting = false;
  const bot = {
    isBot: true, uid: "ai" + crypto.randomBytes(8).toString("hex"), connected: true, away: false,
    partner: user, friends: new Set(), blocked: new Set(), pending: [],
    ownedMessages: new Map(), deletedMessages: new Set(), sentCount: 0, kit: "none", kitReady: false,
    emit(ev, d) {
      if (ev.startsWith("game_") || ev.startsWith("draw_")) return player(ev, d);
      if (ev === "msg") return receive(d.id, d.text);
      if (ev === "photo" || ev === "gif") return receive(d.id, "(I sent a picture. You cannot see pictures.)");
    }
  };

  // The user's socket can change after a reconnect, so always go through bot.partner.
  function send(ev, data) {
    const s = bot.partner;
    if (!s || s.partner !== bot) return;
    if (s.away) { if (s.pending.length < 100) s.pending.push([ev, data]); }
    else s.emit(ev, data);
  }
  function say(text) {
    const id = "ai" + crypto.randomBytes(6).toString("hex");
    bot.ownedMessages.set(id, Date.now());
    send("msg", { id, text: clean(text).out, sentAt: Date.now() });
  }
  function add(role, text) {
    const last = history[history.length - 1];
    if (last && last.role === role) last.parts[0].text += "\n" + text;
    else history.push({ role, parts: [{ text }] });
    while (history.length > 20 || (history[0] && history[0].role !== "user")) history.shift();
  }

  function receive(id, text) {
    send("read", { id });
    add("user", text);
    waiting = true;
    respond();
  }
  async function respond() {
    if (busy || !waiting) return;
    busy = true; waiting = false;
    send("typing_start");
    try {
      const answer = replies++ < MAX_REPLIES ? await ask(history.slice()) : null;
      send("typing_stop");
      if (answer) { add("model", answer); say(answer); }
      else say("AI ekhon r reply dite parche na. Next chepe abar try koro 🙂");
    } catch (e) {
      console.error("AI error:", e.message);
      send("typing_stop");
      say("Ektu somossa hocche, abar message dao 🙂");
    }
    busy = false;
    respond();
  }
  player = createPlayer(bot, ask, words, say);
  bot.greet = () => say("Assalamu alaikum! Ami Unity AI 🤖 Ekhon keu free nei, tai ami adda dicchi. Ki obostha?");
  return bot;
}

module.exports = { enabled: !!KEY, createBot };
