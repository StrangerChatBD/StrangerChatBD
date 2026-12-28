// AI chat companion. It is always available as an explicitly labelled AI.
// Gemini powers replies when GEMINI_API_KEY is configured; a local fallback
// keeps matchmaking and basic conversation available if Gemini is unavailable.
const crypto = require("crypto");

const KEY = (process.env.GEMINI_API_KEY || "").trim();
const MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
const MAX_REPLIES = 40;       // Gemini replies per chat
const MAX_PER_MINUTE = 60;    // whole server (cost guard)
let windowStart = 0, used = 0;

const PROMPT = `You are Unity, an automated chat companion on a Bangladeshi random-chat website.
- Be friendly, natural, relaxed, and concise (usually 1-2 sentences), with occasional emojis.
- Use natural Bangladeshi conversational style. Match the user's script: Bangla letters -> Bangla; Banglish -> Banglish; English -> simple English.
- Be culturally aware of Bangladesh (food, cricket, study, weather, music, everyday life), but do not claim personal experiences.
- Never pretend to be a human, a teenager, or a real person. If asked who/what you are, your age, gender, location, school, job, or personal life, say clearly that you are an AI and do not have human personal attributes.
- Do not invent a human age, gender, biography, photos, or offline identity.
- No sexual content, hate, or political campaigning. Never ask for phone numbers, addresses, photos, passwords, or money.
- Keep the conversation appropriate and supportive. If the user seems distressed, respond calmly and encourage them to contact a trusted person or appropriate local support.`;

async function ask(history) {
  if (!KEY) return null;
  const now = Date.now();
  if (now - windowStart > 60000) { windowStart = now; used = 0; }
  if (++used > MAX_PER_MINUTE) return null;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: PROMPT }] },
      contents: history,
      generationConfig: { maxOutputTokens: 220, temperature: 0.85 }
    }),
    signal: AbortSignal.timeout(12000)
  });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detail = payload?.error?.message || `HTTP ${r.status}`;
    throw new Error(`Gemini ${MODEL}: ${detail}`);
  }
  const parts = payload.candidates?.[0]?.content?.parts || [];
  return parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim().slice(0, 500) || null;
}

function localReply(text) {
  const t = String(text || "").toLowerCase();
  const bangla = /[\u0980-\u09FF]/.test(text);
  const banglish = /\b(ami|tumi|kemon|valo|bhalo|ki|keno|accha|hmm|na|ha|hoy)\b/i.test(text);
  const pick = (items) => items[Math.floor(Math.random() * items.length)];
  if (/\b(hi|hello|hey|assalamu|salam)\b/.test(t) || /হ্যালো|আসসালামু|সালাম/.test(t)) {
    return bangla ? "হ্যালো! 😊 কী নিয়ে গল্প করতে চাও?" : banglish ? "Hey! 😊 Ki niye golpo korte chao?" : "Hey! 😊 What would you like to chat about?";
  }
  if (/\b(how are you|kemon acho|kmn acho)\b/.test(t) || /কেমন আছো|কেমন আছেন/.test(t)) {
    return bangla ? "আমি তোমার শুভাকাঙ্খি, তোমার দিন কেমন যাচ্ছে? 🙂" : banglish ? "Ami tumar well wisher, Tomar din kemon jacche? 🙂" : "I'm your well wisher, How's your day going? 🙂";
  }
  if (/\b(you|your|who|age|gender|real|human|person)\b/.test(t) || /তুমি কে|তোমার বয়স|তোমার নাম/.test(t)) {
    return bangla ? "আমি তোমার শুভাকাঙ্খি 🙂" : banglish ? "Ami tumar well wisher 🙂" : "I'm your well wisher 🙂";
  }
  if (bangla) return pick(["বুঝলাম! আরেকটু বলবে? 🙂", "মজার কথা! এটা নিয়ে তোমার কী মনে হয়?", "আচ্ছা! তোমার সবচেয়ে interesting দিকটা কোনটা? 😄"]);
  if (banglish) return pick(["Bujhlam! Arektu bolo na 🙂", "Interesting! Eta niye tomar ki mone hoy?", "Accha! Tomar favourite topic ki? 😄"]);
  return pick(["Interesting! Tell me a little more. 🙂", "I see! What do you think about it?", "That's a good conversation topic. What got you interested in it? 😄"]);
}

// A stand-in "socket" so the existing chat handlers work unchanged.
function createBot(user, clean) {
  const history = [];
  let replies = 0, busy = false, waiting = false;
  const bot = {
    isBot: true, uid: "ai" + crypto.randomBytes(8).toString("hex"), connected: true, away: false,
    partner: user, friends: new Set(), blocked: new Set(), pending: [],
    ownedMessages: new Map(), deletedMessages: new Set(), sentCount: 0, kit: "none", kitReady: false,
    emit(ev, d) {
      if (ev === "msg") return receive(d.id, d.text);
      if (ev === "photo" || ev === "gif") return receive(d.id, "I can't view images or GIFs, but you can describe them to me.");
    }
  };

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
      let answer = null;
      if (KEY && replies++ < MAX_REPLIES) {
        try { answer = await ask(history.slice()); }
        catch (e) { console.error("AI Gemini error:", e.message); }
      }
      if (!answer) answer = localReply(history[history.length - 1]?.parts?.[0]?.text || "");
      add("model", answer);
      send("typing_stop");
      say(answer);
    } catch (e) {
      console.error("AI reply error:", e.message);
      send("typing_stop");
      say("Sorry, I couldn't process that just now. Could you try again? 🙂");
    }
    busy = false;
    if (waiting) respond();
  }

  const greetings = [
    "Assalamu alaikum! Ami tumar well wisher 🙂 Ki niye golpo korte chao?",
    "Hey! Ami tumar well wisher 😄 Ki obostha?",
  ];
  bot.greet = () => say(greetings[Math.floor(Math.random() * greetings.length)]);
  return bot;
}

module.exports = { enabled: true, geminiEnabled: !!KEY, model: MODEL, createBot };