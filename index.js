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
const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || "You are a helpful AI assistant. Reply in the same language as the user. When an image is provided, describe and analyze only what is visible.";
const bot = new Telegraf(process.env.BOT_TOKEN);

const conversations = new Map();
const userModels = new Map();
const blocked = new Set();
let modelList = [];
let lastModelFetch = 0;
const modelPageSize = 12;

function isAdmin(ctx) {
  return String(ctx.from && ctx.from.id || "") === ADMIN_ID;
}
function getModel(id) {
  return userModels.get(String(id)) || DEFAULT_MODEL;
}
function getHistory(id) {
  if (!conversations.has(id)) conversations.set(id, []);
  return conversations.get(id);
}
function mainKeyboard(ctx) {
  const rows = [
    [Markup.button.callback("💬 گفت‌وگو", "menu:chat"), Markup.button.callback("🖼 تحلیل تصویر", "menu:image")],
    [Markup.button.callback("🧠 انتخاب مدل", "menu:models"), Markup.button.callback("🆕 گفت‌وگوی جدید", "menu:new")],
    [Markup.button.callback("📊 آمار", "menu:stats"), Markup.button.callback("ℹ️ راهنما", "menu:help")]
  ];
  if (String(ctx.from && ctx.from.id || "") === ADMIN_ID) {
    rows.push([Markup.button.callback("🛠 پنل مدیریت", "menu:admin")]);
  }
  return Markup.inlineKeyboard(rows);
}
function splitMessage(value, size) {
  const str = String(value || "پاسخی دریافت نشد.");
  const chunks = [];
  for (let i = 0; i < str.length; i += (size || 3900)) chunks.push(str.slice(i, i + (size || 3900)));
  return chunks;
}
function errorInfo(body, status) {
  const e = body && (body.error || body) || {};
  return {
    status: status,
    type: e.type || "unknown_error",
    code: e.code || "unknown_code",
    message: e.message || (typeof body === "string" ? body : "HTTP " + status)
  };
}
async function apiRequest(path, options) {
  const response = await fetch(BASE_URL + path, {
    ...(options || {}),
    headers: {
      Authorization: "Bearer " + API_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...((options && options.headers) || {})
    },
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
  if (!force && modelList.length && Date.now() - lastModelFetch < 5 * 60 * 1000) return modelList;
  const data = await apiRequest("/models", { method: "GET" });
  const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
  modelList = items.map(function (item) {
    return typeof item === "string" ? item : (item.id || item.name);
  }).filter(Boolean);
  lastModelFetch = Date.now();
  return modelList;
}
async function askModel(messages, model) {
  const data = await apiRequest("/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: model || DEFAULT_MODEL,
      messages: [{ role: "system", content: SYSTEM_PROMPT }].concat(messages),
      max_tokens: MAX_OUTPUT_TOKENS
    })
  });
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(function (part) { return part.text || ""; }).join("");
  return "پاسخی از مدل دریافت نشد.";
}
function errorText(err) {
  let message = "HTTP: " + (err.status || "نامشخص") + "\nنوع: " + (err.type || "نامشخص") +
    "\nکد: " + (err.code || "نامشخص") + "\nپیام: " + (err.message || "خطای نامشخص");
  if (err.status === 401) message += "\nکلید FreeModel را بررسی کن.";
  if (err.status === 402) message += "\nاعتبار حساب FreeModel را بررسی کن.";
  if (err.status === 403) message += "\nScopeهای models:read و inference را بررسی کن.";
  if (err.status === 429) message += "\nمحدودیت درخواست؛ کمی بعد دوباره تلاش کن.";
  return message;
}
async function replyLong(ctx, answer) {
  for (const part of splitMessage(answer)) await ctx.reply(part, mainKeyboard(ctx));
}
async function sendModelPicker(ctx, page) {
  const models = await fetchModels(false);
  if (!models.length) return ctx.reply("فهرست مدل‌ها خالی است. دسترسی API را بررسی کن.", mainKeyboard(ctx));
  const pages = Math.max(1, Math.ceil(models.length / modelPageSize));
  const current = Math.min(Math.max(0, page || 0), pages - 1);
  const slice = models.slice(current * modelPageSize, (current + 1) * modelPageSize);
  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    const a = current * modelPageSize + i;
    const row = [Markup.button.callback(slice[i].slice(0, 55), "model:" + a)];
    if (slice[i + 1]) row.push(Markup.button.callback(slice[i + 1].slice(0, 55), "model:" + (a + 1)));
    rows.push(row);
  }
  const nav = [];
  if (current > 0) nav.push(Markup.button.callback("⬅️ قبلی", "models-page:" + (current - 1)));
  if (current < pages - 1) nav.push(Markup.button.callback("بعدی ➡️", "models-page:" + (current + 1)));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback("🔄 تازه‌سازی", "models-refresh"), Markup.button.callback("🔙 منوی اصلی", "menu:home")]);
  await ctx.reply("🧠 مدل موردنظر را انتخاب کن:\nمدل فعلی: " + getModel(ctx.from.id) + "\nصفحه " + (current + 1) + " از " + pages, Markup.inlineKeyboard(rows));
}
async function handleText(ctx, text) {
  const id = String(ctx.from.id);
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.");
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
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.");
  const photos = ctx.message.photo || [];
  const photo = photos[photos.length - 1];
  if (!photo) return ctx.reply("عکسی دریافت نشد.");
  const caption = ctx.message.caption || "این تصویر را با جزئیات توصیف و تحلیل کن.";
  await ctx.reply("🖼 تصویر دریافت شد؛ در حال تحلیل...");
  await ctx.sendChatAction("typing");
  try {
    const fileLink = await ctx.telegram.getFileLink(photo.file_id);
    const imageResponse = await fetch(fileLink.href, { signal: AbortSignal.timeout(60000) });
    if (!imageResponse.ok) throw new Error("دانلود تصویر از تلگرام ناموفق بود.");
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    const mime = imageResponse.headers.get("content-type") || "image/jpeg";
    const dataUrl = "data:" + mime + ";base64," + buffer.toString("base64");
    const history = getHistory(id);
    const userContent = [
      { type: "text", text: caption },
      { type: "image_url", image_url: { url: dataUrl, detail: "auto" } }
    ];
    history.push({ role: "user", content: userContent });
    while (history.length > MAX_HISTORY) history.shift();
    const answer = await askModel(history, getModel(id));
    history.push({ role: "assistant", content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    await replyLong(ctx, answer);
  } catch (err) {
    console.error("Image analysis error:", err.message || err);
    await ctx.reply("❌ تحلیل تصویر انجام نشد. ممکن است مدل انتخابی قابلیت Vision نداشته باشد یا API تصاویر را نپذیرد.\n" + (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx));
  }
}

bot.start(async function (ctx) {
  await ctx.reply("سلام! 👋\nبه دستیار هوش مصنوعی خوش آمدی.\n\nاز منوی زیر استفاده کن یا همین‌جا پیام بفرست.", mainKeyboard(ctx));
});
bot.help(function (ctx) {
  return ctx.reply("راهنمای ربات:\n💬 پیام متنی برای گفت‌وگو\n🖼 ارسال عکس برای تحلیل (مدل باید Vision داشته باشد)\n🧠 انتخاب مدل از فهرست FreeModel\n🆕 پاک‌کردن تاریخچه و شروع گفت‌وگوی تازه\n/id نمایش شناسه تلگرام\n/new گفت‌وگوی جدید\n\nدستورهای مدیر: /test ، /models ، /stats ، /block ، /unblock", mainKeyboard(ctx));
});
bot.command("id", function (ctx) { return ctx.reply("Telegram ID: " + ctx.from.id); });
bot.command("new", async function (ctx) {
  conversations.delete(String(ctx.from.id));
  await ctx.reply("🆕 گفت‌وگوی جدید شروع شد.", mainKeyboard(ctx));
});
bot.command("models", async function (ctx) {
  try { await sendModelPicker(ctx, 0); }
  catch (err) { await ctx.reply("خطا در دریافت مدل‌ها:\n" + errorText(err), mainKeyboard(ctx)); }
});
bot.command("stats", async function (ctx) {
  if (!isAdmin(ctx)) return ctx.reply("این دستور فقط برای مدیر است.");
  await ctx.reply("📊 آمار ربات\nگفت‌وگوهای فعال: " + conversations.size + "\nکاربران مسدود: " + blocked.size + "\nمدل پیش‌فرض: " + DEFAULT_MODEL, mainKeyboard(ctx));
});
bot.command("test", async function (ctx) {
  if (!isAdmin(ctx)) return ctx.reply("این دستور فقط برای مدیر است.");
  await ctx.reply("در حال بررسی اتصال FreeModel...");
  try {
    const models = await fetchModels(true);
    const answer = await askModel([{ role: "user", content: "Reply with exactly: API_OK" }], DEFAULT_MODEL);
    await ctx.reply("✅ اتصال API موفق است.\nتعداد مدل‌ها: " + models.length + "\nمدل پیش‌فرض در فهرست: " + (models.includes(DEFAULT_MODEL) ? "بله" : "خیر") + "\nپاسخ آزمایشی: " + answer, mainKeyboard(ctx));
  } catch (err) {
    console.error("API test failed:", errorText(err));
    await ctx.reply("❌ تست API ناموفق بود:\n" + errorText(err), mainKeyboard(ctx));
  }
});
bot.command("block", async function (ctx) {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const id = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!id) return ctx.reply("روش استفاده: /block USER_ID");
  blocked.add(id);
  await ctx.reply("کاربر " + id + " مسدود شد.");
});
bot.command("unblock", async function (ctx) {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const id = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!id) return ctx.reply("روش استفاده: /unblock USER_ID");
  blocked.delete(id);
  await ctx.reply("کاربر " + id + " از مسدودی خارج شد.");
});

bot.action(/^menu:/, async function (ctx) {
  await ctx.answerCbQuery();
  const action = ctx.match[0].split(":")[1];
  if (action === "home") return ctx.reply("منوی اصلی:", mainKeyboard(ctx));
  if (action === "chat") return ctx.reply("💬 حالت گفت‌وگو فعال است. پیام خود را بفرست.", mainKeyboard(ctx));
  if (action === "image") return ctx.reply("🖼 عکس را همین‌جا ارسال کن. برای تحلیل تصویر باید مدل انتخابی از Vision پشتیبانی کند.", mainKeyboard(ctx));
  if (action === "models") {
    try { return await sendModelPicker(ctx, 0); }
    catch (err) { return ctx.reply("دریافت مدل‌ها ناموفق بود:\n" + errorText(err), mainKeyboard(ctx)); }
  }
  if (action === "new") {
    conversations.delete(String(ctx.from.id));
    return ctx.reply("🆕 تاریخچه پاک شد و گفت‌وگوی تازه شروع شد.", mainKeyboard(ctx));
  }
  if (action === "stats") {
    if (!isAdmin(ctx)) return ctx.reply("📊 برای مشاهده آمار کامل، فقط مدیر دسترسی دارد.", mainKeyboard(ctx));
    return ctx.reply("📊 آمار ربات\nگفت‌وگوهای فعال: " + conversations.size + "\nکاربران مسدود: " + blocked.size + "\nمدل فعلی شما: " + getModel(ctx.from.id), mainKeyboard(ctx));
  }
  if (action === "help") return ctx.reply("ℹ️ راهنما\nپیام متنی بفرست تا پاسخ بگیری.\nعکس بفرست تا تحلیل شود (نیازمند مدل Vision).\nاز «انتخاب مدل» برای تغییر مدل استفاده کن.\n/new برای شروع مجدد.", mainKeyboard(ctx));
  if (action === "admin") {
    if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
    return ctx.reply("🛠 پنل مدیریت\nاز گزینه‌های زیر استفاده کن:", Markup.inlineKeyboard([
      [Markup.button.callback("📊 آمار کاربران", "admin:stats")],
      [Markup.button.callback("🔌 تست API", "admin:test")],
      [Markup.button.callback("📚 فهرست مدل‌ها", "admin:models")],
      [Markup.button.callback("🔙 منوی اصلی", "menu:home")]
    ]));
  }
});
bot.action(/^admin:/, async function (ctx) {
  await ctx.answerCbQuery();
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const action = ctx.match[0].split(":")[1];
  if (action === "stats") return ctx.reply("📊 گفت‌وگوهای فعال: " + conversations.size + "\nکاربران مسدود: " + blocked.size);
  if (action === "models") {
    try { return await sendModelPicker(ctx, 0); }
    catch (err) { return ctx.reply("خطا: " + errorText(err)); }
  }
  if (action === "test") {
    try {
      const models = await fetchModels(true);
      const answer = await askModel([{ role: "user", content: "Reply with exactly: API_OK" }], DEFAULT_MODEL);
      return ctx.reply("✅ API سالم است.\nمدل‌ها: " + models.length + "\nپاسخ: " + answer);
    } catch (err) { return ctx.reply("❌ API ناموفق:\n" + errorText(err)); }
  }
});
bot.action(/^models-page:/, async function (ctx) {
  await ctx.answerCbQuery();
  const page = Number(ctx.match[0].split(":")[1]) || 0;
  try { await sendModelPicker(ctx, page); }
  catch (err) { await ctx.reply("خطا: " + errorText(err)); }
});
bot.action("models-refresh", async function (ctx) {
  await ctx.answerCbQuery("در حال تازه‌سازی...");
  try { await fetchModels(true); await sendModelPicker(ctx, 0); }
  catch (err) { await ctx.reply("خطا: " + errorText(err)); }
});
bot.action(/^model:/, async function (ctx) {
  await ctx.answerCbQuery();
  const index = Number(ctx.match[0].split(":")[1]);
  if (!Number.isInteger(index) || !modelList[index]) return ctx.reply("مدل معتبر نیست؛ دوباره فهرست را باز کن.");
  userModels.set(String(ctx.from.id), modelList[index]);
  await ctx.reply("✅ مدل انتخاب شد:\n" + modelList[index], mainKeyboard(ctx));
});

bot.on("photo", handlePhoto);
bot.on("text", async function (ctx) {
  if (ctx.message.text.startsWith("/")) return;
  await handleText(ctx, ctx.message.text);
});
bot.catch(function (err) { console.error("Telegram bot error:", err.message || err); });

(async function start() {
  console.log("Starting Telegram AI bot...");
  console.log("FreeModel endpoint: " + BASE_URL);
  console.log("Default model: " + DEFAULT_MODEL);
  console.log("API key: [hidden]");
  try {
    const models = await fetchModels(true);
    console.log("FreeModel models endpoint OK; model count=" + models.length + "; default found=" + models.includes(DEFAULT_MODEL));
  } catch (err) {
    console.error("Startup FreeModel check failed:", errorText(err));
  }
  await bot.launch();
  console.log("Telegram bot is running.");
})();

process.once("SIGINT", function () { bot.stop("SIGINT"); });
process.once("SIGTERM", function () { bot.stop("SIGTERM"); });
