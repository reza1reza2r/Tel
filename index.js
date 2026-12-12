require("dotenv").config();
const { Telegraf, Markup } = require("telegraf");

const required = ["BOT_TOKEN", "FREEMODEL_API_KEY"];
for (const name of required) {
  if (!process.env[name] || process.env[name].includes("PUT_YOUR_")) {
    console.error("Missing environment variable: " + name);
    process.exit(1);
  }
}
const ADMIN_ID = String(process.env.ADMIN_ID || "8311162750");
const BASE_URL = (process.env.FREEMODEL_BASE_URL || "https://freemodel.in/v1").replace(/\/+$/, "");
const API_KEY = process.env.FREEMODEL_API_KEY.trim();
const DEFAULT_MODEL = process.env.FREEMODEL_MODEL || "deepseek-v4.1-flash-1017";
const MAX_HISTORY = Math.max(4, Number(process.env.MAX_HISTORY_MESSAGES || 20));
const MAX_OUTPUT_TOKENS = Math.max(100, Number(process.env.MAX_OUTPUT_TOKENS || 1200));
const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || "You are a helpful AI assistant. Reply in the same language as the user. When an image is provided, analyze only what is visible.";
const bot = new Telegraf(process.env.BOT_TOKEN);

const conversations = new Map();
const userModels = new Map();
const blocked = new Set();
const userStates = new Map();
let modelList = [];
let lastModelFetch = 0;
const MODEL_PAGE_SIZE = 12;

const MENU = {
  chat: "💬 گفت‌وگو",
  image: "🖼 تحلیل تصویر",
  models: "🧠 انتخاب مدل",
  fresh: "🆕 گفت‌وگوی جدید",
  stats: "📊 آمار",
  help: "ℹ️ راهنما",
  admin: "🛠 پنل مدیریت",
  back: "🏠 منوی اصلی",
  prev: "⬅️ مدل‌های قبلی",
  next: "مدل‌های بعدی ➡️",
  refresh: "🔄 تازه‌سازی مدل‌ها",
  test: "🔌 تست اتصال API",
  adminModels: "📚 فهرست مدل‌ها"
};
function isAdmin(ctx) { return String(ctx.from && ctx.from.id || "") === ADMIN_ID; }
function getModel(id) { return userModels.get(String(id)) || DEFAULT_MODEL; }
function getHistory(id) {
  if (!conversations.has(id)) conversations.set(id, []);
  return conversations.get(id);
}
function mainKeyboard(ctx) {
  const rows = [
    [MENU.chat, MENU.image],
    [MENU.models, MENU.fresh],
    [MENU.stats, MENU.help]
  ];
  if (isAdmin(ctx)) rows.push([MENU.admin]);
  return Markup.keyboard(rows).resize().persistent();
}
function adminKeyboard() {
  return Markup.keyboard([[MENU.stats, MENU.test], [MENU.adminModels], [MENU.back]]).resize().persistent();
}
function modelKeyboard(page) {
  const start = page * MODEL_PAGE_SIZE;
  const items = modelList.slice(start, start + MODEL_PAGE_SIZE);
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map(x => x.slice(0, 60)));
  }
  const nav = [];
  if (page > 0) nav.push(MENU.prev);
  if (start + MODEL_PAGE_SIZE < modelList.length) nav.push(MENU.next);
  if (nav.length) rows.push(nav);
  rows.push([MENU.refresh], [MENU.back]);
  return Markup.keyboard(rows).resize().persistent();
}
function splitMessage(value, size) {
  const str = String(value || "پاسخی دریافت نشد.");
  const chunks = [];
  for (let i = 0; i < str.length; i += (size || 3900)) chunks.push(str.slice(i, i + (size || 3900)));
  return chunks;
}
function errorInfo(body, status) {
  const e = body && (body.error || body) || {};
  return { status, type: e.type || "unknown_error", code: e.code || "unknown_code",
    message: e.message || (typeof body === "string" ? body : "HTTP " + status) };
}
async function apiRequest(path, options) {
  const response = await fetch(BASE_URL + path, {
    ...(options || {}),
    headers: { Authorization: "Bearer " + API_KEY, "Content-Type": "application/json",
      Accept: "application/json", ...((options && options.headers) || {}) },
    signal: AbortSignal.timeout(120000)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { message: raw.slice(0, 1000) }; }
  if (!response.ok) {
    const err = errorInfo(data, response.status);
    err.retryAfter = response.headers.get("retry-after");
    throw err;
  }
  return data;
}
async function fetchModels(force) {
  if (!force && modelList.length && Date.now() - lastModelFetch < 300000) return modelList;
  const data = await apiRequest("/models", { method: "GET" });
  const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
  modelList = items.map(x => typeof x === "string" ? x : (x.id || x.name)).filter(Boolean);
  lastModelFetch = Date.now();
  return modelList;
}
async function askModel(messages, model) {
  const data = await apiRequest("/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: model || DEFAULT_MODEL,
      messages: [{ role: "system", content: SYSTEM_PROMPT }].concat(messages),
      max_tokens: MAX_OUTPUT_TOKENS })
  });
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(x => x.text || "").join("");
  return "پاسخی از مدل دریافت نشد.";
}
function errorText(err) {
  let s = "HTTP: " + (err.status || "نامشخص") + "\nپیام: " + (err.message || "خطای نامشخص");
  if (err.status === 401) s += "\nکلید FreeModel را بررسی کن.";
  if (err.status === 402) s += "\nاعتبار حساب FreeModel را بررسی کن.";
  if (err.status === 403) s += "\nدسترسی models:read و inference را بررسی کن.";
  if (err.status === 429) s += "\nمحدودیت درخواست؛ کمی بعد دوباره تلاش کن.";
  return s;
}
async function replyLong(ctx, answer) {
  const parts = splitMessage(answer);
  for (let i = 0; i < parts.length; i++) {
    await ctx.reply(parts[i], i === parts.length - 1 ? mainKeyboard(ctx) : undefined);
  }
}
async function showModels(ctx, page) {
  await fetchModels(false);
  if (!modelList.length) return ctx.reply("فهرست مدل‌ها خالی است.", mainKeyboard(ctx));
  const pages = Math.max(1, Math.ceil(modelList.length / MODEL_PAGE_SIZE));
  const p = Math.min(Math.max(0, page), pages - 1);
  userStates.set(String(ctx.from.id), { mode: "select-model", page: p });
  await ctx.reply("🧠 یکی از مدل‌های زیر را از منوی پایین انتخاب کن.\nمدل فعلی: " + getModel(ctx.from.id) +
    "\nصفحه " + (p + 1) + " از " + pages, modelKeyboard(p));
}
async function handleText(ctx, text) {
  const id = String(ctx.from.id);
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.", mainKeyboard(ctx));

  // Reply-keyboard menu actions
  if (text === MENU.back) {
    userStates.delete(id);
    return ctx.reply("🏠 منوی اصلی", mainKeyboard(ctx));
  }
  if (text === MENU.chat) {
    userStates.delete(id);
    return ctx.reply("💬 حالت گفت‌وگو فعال است. پیام خود را بنویس.", mainKeyboard(ctx));
  }
  if (text === MENU.image) {
    userStates.set(id, { mode: "image" });
    return ctx.reply("🖼 حالا عکس را ارسال کن. می‌توانی توضیح عکس را هم در Caption بنویسی.", mainKeyboard(ctx));
  }
  if (text === MENU.models || text === MENU.adminModels) {
    try { return await showModels(ctx, 0); }
    catch (err) { return ctx.reply("دریافت مدل‌ها ناموفق بود:\n" + errorText(err), mainKeyboard(ctx)); }
  }
  if (text === MENU.fresh) {
    conversations.delete(id);
    userStates.delete(id);
    return ctx.reply("🆕 تاریخچه گفت‌وگو پاک شد.", mainKeyboard(ctx));
  }
  if (text === MENU.help) {
    return ctx.reply("ℹ️ راهنما\nپیام بفرست تا پاسخ بگیری.\nبرای تحلیل، عکس ارسال کن.\nاز «انتخاب مدل» مدل دلخواهت را انتخاب کن.\n«گفت‌وگوی جدید» تاریخچه را پاک می‌کند.", mainKeyboard(ctx));
  }
  if (text === MENU.stats) {
    if (!isAdmin(ctx)) return ctx.reply("📊 آمار کامل فقط برای مدیر فعال است.", mainKeyboard(ctx));
    return ctx.reply("📊 آمار ربات\nگفت‌وگوهای فعال: " + conversations.size +
      "\nکاربران مسدود: " + blocked.size + "\nمدل شما: " + getModel(id), adminKeyboard());
  }
  if (text === MENU.admin) {
    if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
    return ctx.reply("🛠 پنل مدیریت", adminKeyboard());
  }
  if (text === MENU.test) {
    if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
    return runApiTest(ctx);
  }
  if (text === MENU.prev || text === MENU.next) {
    const state = userStates.get(id) || { page: 0 };
    return showModels(ctx, Math.max(0, (state.page || 0) + (text === MENU.next ? 1 : -1)));
  }
  if (text === MENU.refresh) {
    try { await fetchModels(true); return showModels(ctx, 0); }
    catch (err) { return ctx.reply("تازه‌سازی ناموفق بود:\n" + errorText(err), mainKeyboard(ctx)); }
  }
  const state = userStates.get(id);
  if (state && state.mode === "select-model" && modelList.includes(text)) {
    userModels.set(id, text);
    userStates.delete(id);
    return ctx.reply("✅ مدل انتخاب شد:\n" + text, mainKeyboard(ctx));
  }

  const history = getHistory(id);
  history.push({ role: "user", content: text });
  while (history.length > MAX_HISTORY) history.shift();
  await ctx.sendChatAction("typing");
  try {
    const answer = await askModel(history, getModel(id));
    history.push({ role: "assistant", content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    await replyLong(ctx, answer);
  } catch (err) {
    history.pop();
    console.error("FreeModel chat error:", errorText(err));
    await ctx.reply("❌ خطا در دریافت پاسخ:\n" + errorText(err), mainKeyboard(ctx));
  }
}
async function handlePhoto(ctx) {
  const id = String(ctx.from.id);
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.", mainKeyboard(ctx));
  const photos = ctx.message.photo || [];
  const photo = photos[photos.length - 1];
  if (!photo) return ctx.reply("عکسی دریافت نشد.", mainKeyboard(ctx));
  const caption = ctx.message.caption || "این تصویر را با جزئیات توصیف و تحلیل کن.";
  await ctx.reply("🖼 تصویر دریافت شد؛ در حال تحلیل...");
  await ctx.sendChatAction("typing");
  try {
    const link = await ctx.telegram.getFileLink(photo.file_id);
    const response = await fetch(link.href, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error("دانلود تصویر از تلگرام ناموفق بود.");
    const buffer = Buffer.from(await response.arrayBuffer());
    const mime = response.headers.get("content-type") || "image/jpeg";
    const content = [{ type: "text", text: caption },
      { type: "image_url", image_url: { url: "data:" + mime + ";base64," + buffer.toString("base64"), detail: "auto" } }];
    const history = getHistory(id);
    history.push({ role: "user", content });
    while (history.length > MAX_HISTORY) history.shift();
    const answer = await askModel(history, getModel(id));
    history.push({ role: "assistant", content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    userStates.delete(id);
    await replyLong(ctx, answer);
  } catch (err) {
    console.error("Image analysis error:", err.message || err);
    await ctx.reply("❌ تحلیل تصویر انجام نشد. مدل باید از Vision پشتیبانی کند.\n" +
      (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx));
  }
}
async function runApiTest(ctx) {
  await ctx.reply("در حال بررسی اتصال FreeModel...");
  try {
    const models = await fetchModels(true);
    const answer = await askModel([{ role: "user", content: "Reply with exactly: API_OK" }], DEFAULT_MODEL);
    await ctx.reply("✅ اتصال API موفق است.\nتعداد مدل‌ها: " + models.length +
      "\nمدل پیش‌فرض موجود: " + models.includes(DEFAULT_MODEL) + "\nپاسخ آزمایشی: " + answer, adminKeyboard());
  } catch (err) {
    console.error("API test failed:", errorText(err));
    await ctx.reply("❌ تست API ناموفق بود:\n" + errorText(err), adminKeyboard());
  }
}

bot.start(async ctx => {
  userStates.delete(String(ctx.from.id));
  await ctx.reply("سلام! 👋\nبه دستیار هوش مصنوعی خوش آمدی.\nاز منوی پایین استفاده کن یا پیام خود را بنویس.", mainKeyboard(ctx));
});
bot.help(ctx => ctx.reply("پیام متنی بفرست، عکس ارسال کن یا از منوی پایین استفاده کن.", mainKeyboard(ctx)));
bot.command("id", ctx => ctx.reply("Telegram ID: " + ctx.from.id, mainKeyboard(ctx)));
bot.command("new", async ctx => {
  conversations.delete(String(ctx.from.id));
  userStates.delete(String(ctx.from.id));
  await ctx.reply("🆕 گفت‌وگوی جدید شروع شد.", mainKeyboard(ctx));
});
bot.command("models", async ctx => {
  try { await showModels(ctx, 0); }
  catch (err) { await ctx.reply("خطا:\n" + errorText(err), mainKeyboard(ctx)); }
});
bot.command("stats", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
  await ctx.reply("گفت‌وگوهای فعال: " + conversations.size + "\nکاربران مسدود: " + blocked.size, adminKeyboard());
});
bot.command("test", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
  await runApiTest(ctx);
});
bot.command("block", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const target = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!target) return ctx.reply("روش استفاده: /block USER_ID");
  blocked.add(target);
  await ctx.reply("کاربر " + target + " مسدود شد.");
});
bot.command("unblock", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const target = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!target) return ctx.reply("روش استفاده: /unblock USER_ID");
  blocked.delete(target);
  await ctx.reply("کاربر " + target + " از مسدودی خارج شد.");
});
bot.on("photo", handlePhoto);
bot.on("text", async ctx => {
  if (ctx.message.text.startsWith("/")) return;
  await handleText(ctx, ctx.message.text);
});
bot.catch(err => console.error("Telegram bot error:", err.message || err));

(async function start() {
  console.log("Starting Telegram AI bot...");
  console.log("FreeModel endpoint: " + BASE_URL);
  console.log("Default model: " + DEFAULT_MODEL);
  console.log("API key: [hidden]");
  try {
    const models = await fetchModels(true);
    console.log("FreeModel models endpoint OK; model count=" + models.length +
      "; default found=" + models.includes(DEFAULT_MODEL));
  } catch (err) { console.error("Startup FreeModel check failed:", errorText(err)); }
  await bot.launch();
  console.log("Telegram bot is running.");
})();
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
