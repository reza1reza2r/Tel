require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { Telegraf, Markup } = require("telegraf");
const puppeteer = require("puppeteer-core");
const chromium = require("@sparticuz/chromium");
const { marked } = require("marked");
const katex = require("katex");
const katexCss = fs.readFileSync(require.resolve("katex/dist/katex.min.css"), "utf8");
const pdfParse = require("pdf-parse");
const mammoth = require("mammoth");

const required = ["BOT_TOKEN", "FREEMODEL_API_KEY"];
for (const name of required) {
  if (!process.env[name] || process.env[name].includes("PUT_YOUR_")) {
    console.error("Missing environment variable: " + name);
    process.exit(1);
  }
}
const ADMIN_ID = String(process.env.ADMIN_ID || "8311162750");
const REQUIRED_CHANNEL_ID = "@panelreza";
const REQUIRED_CHANNEL_URL = process.env.REQUIRED_CHANNEL_URL || "https://t.me/panelreza";
const BASE_URL = (process.env.FREEMODEL_BASE_URL || "https://freemodel.in/v1").replace(/\/+$/, "");
const API_KEY = process.env.FREEMODEL_API_KEY.trim();
const GONKA_API_KEY = (process.env.GONKA_API_KEY || "").trim();
const GONKA_BASE_URL = (process.env.GONKA_BASE_URL || "https://hskyauefqcgbvgvxkluj.supabase.co/functions/v1/gonka").replace(/\/+$/, "");
const GONKA_DEFAULT_MODEL = process.env.GONKA_MODEL || "deepseek-ai/DeepSeek-V4-Flash-0731";
const SEEK_API_KEY = (process.env.SEEK_API_KEY || "").trim();
const SEEK_BASE_URL = (process.env.SEEK_BASE_URL || "https://100milionseek.top/v1").replace(/\/+$/, "");
const SEEK_DEFAULT_MODEL = process.env.SEEK_MODEL || "deepseek-v4.1-flash-free";
const DEFAULT_MODEL = process.env.FREEMODEL_MODEL || "deepseek-v4.1-flash-1017";
const MAX_HISTORY = Math.max(4, Number(process.env.MAX_HISTORY_MESSAGES || 20));
const MAX_OUTPUT_TOKENS = Math.max(100, Number(process.env.MAX_OUTPUT_TOKENS || 1200));
const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || "You are a helpful AI assistant. Reply in the same language as the user. When an image is provided, analyze only what is visible. This Telegram bot can create PDF files from your answers; do not claim that file creation or attachments are unavailable. If the user asks for a PDF, provide the requested content clearly so the bot can export it as a PDF.";
const bot = new Telegraf(process.env.BOT_TOKEN);

const conversations = new Map();
const userModels = new Map();
const userProviders = new Map();
const modelLists = new Map();
const modelFetchTimes = new Map();
const blocked = new Set();
const userStates = new Map();
const users = new Map();
const lastAnswers = new Map();
const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
const USER_STORE = path.join(__dirname, "data", "users.json");
let modelList = [];
let lastModelFetch = 0;
const MODEL_PAGE_SIZE = 12;

const MENU = {
  chat: "💬 چت",
  image: "🖼 تحلیل عکس",
  models: "🧠 مدل‌ها",
  fresh: "✨ چت جدید",
  stats: "📊 آمار",
  help: "❔ راهنما",
  admin: "⚙️ مدیریت",
  back: "↩️ بازگشت به منو",
  prev: "◀️ قبلی",
  next: "بعدی ▶️",
  refresh: "🔄 بروزرسانی مدل‌ها",
  test: "🔌 تست API",
  adminModels: "📚 همه مدل‌ها",
  users: "👥 مدیریت کاربران",
  userSearch: "🔎 جستجو با شناسه",
  userBack: "↩️ بازگشت به مدیریت",
  exportPdf: "📄 دریافت پاسخ به صورت PDF",
  gonka: "🌐 استفاده از Gonka",
  freeModel: "🔄 بازگشت به FreeModel",
  seek: "⚡ استفاده از 100MillionSeek"
};
function isAdmin(ctx) { return String(ctx.from && ctx.from.id || "") === ADMIN_ID; }
async function checkRequiredChannelMembership(ctx, userId) {
  const channel = await ctx.telegram.getChat(REQUIRED_CHANNEL_ID);
  const member = await ctx.telegram.getChatMember(channel.id, userId);
  return ["creator", "administrator", "member"].includes(member.status) ||
    (member.status === "restricted" && member.is_member === true);
}

function rememberUser(from) {
  if (!from || !from.id) return;
  const id = String(from.id);
  const old = users.get(id) || { id, firstSeen: Date.now(), messages: 0 };
  old.username = from.username || old.username || "";
  old.firstName = from.first_name || old.firstName || "";
  old.lastName = from.last_name || old.lastName || "";
  old.lastSeen = Date.now();
  old.messages = (old.messages || 0) + 1;
  users.set(id, old);
  saveUsers();
}
function saveUsers() {
  try {
    fs.mkdirSync(path.dirname(USER_STORE), { recursive: true });
    fs.writeFileSync(USER_STORE, JSON.stringify({ users: Array.from(users.values()), blocked: Array.from(blocked) }, null, 2));
  } catch (err) { console.error("Could not save user database:", err.message); }
}
function loadUsers() {
  try {
    if (!fs.existsSync(USER_STORE)) return;
    const data = JSON.parse(fs.readFileSync(USER_STORE, "utf8"));
    for (const user of data.users || []) users.set(String(user.id), user);
    for (const id of data.blocked || []) blocked.add(String(id));
    console.log("Loaded users: " + users.size + "; blocked: " + blocked.size);
  } catch (err) { console.error("Could not load user database:", err.message); }
}
function userManagementKeyboard() {
  const rows = [[{ text: MENU.userSearch, style: "primary" }]];
  const recent = Array.from(users.values()).sort((a,b) => (b.lastSeen || 0) - (a.lastSeen || 0)).slice(0, 15);
  for (const user of recent) {
    if (user.id === ADMIN_ID) continue;
    const button = blocked.has(user.id)
      ? { text: "🟢 آزاد " + user.id, style: "success" }
      : { text: "🔴 مسدود " + user.id, style: "danger" };
    rows.push([button]);
  }
  rows.push([{ text: MENU.userBack, style: "primary" }]);
  return Markup.keyboard(rows).resize().persistent();
}
function userDetailKeyboard(id) {
  const action = blocked.has(id)
    ? { text: "🟢 آزاد " + id, style: "success" }
    : { text: "🔴 مسدود " + id, style: "danger" };
  return Markup.keyboard([[action], [{ text: MENU.userSearch, style: "primary" }], [{ text: MENU.userBack, style: "primary" }]]).resize().persistent();
}
async function showUserDetail(ctx, target) {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
  const u = users.get(target);
  if (!u) {
    return ctx.reply("🔎 کاربر با شناسه " + target + " در اطلاعات ثبت‌شده ربات پیدا نشد.\nمی‌توانی با دکمه زیر او را مسدود یا در صورت نیاز آزاد کنی.\nتوجه: نام و مشخصات فقط پس از تعامل کاربر با ربات قابل نمایش است.", userDetailKeyboard(target));
  }
  const name = [u.firstName, u.lastName].filter(Boolean).join(" ") || "بدون نام";
  const username = u.username ? "\nنام کاربری: @" + u.username : "";
  const firstSeen = u.firstSeen ? new Date(u.firstSeen).toLocaleString("fa-IR") : "نامشخص";
  const lastSeen = u.lastSeen ? new Date(u.lastSeen).toLocaleString("fa-IR") : "نامشخص";
  const status = blocked.has(target) ? "🔴 مسدود" : "🟢 فعال";
  const info = "👤 اطلاعات کاربر\n\nنام: " + name + username + "\nشناسه: " + target +
    "\nوضعیت: " + status + "\nتعداد تعامل: " + (u.messages || 0) +
    "\nاولین مشاهده: " + firstSeen + "\nآخرین مشاهده: " + lastSeen;
  return ctx.reply(info, userDetailKeyboard(target));
}
async function showUsers(ctx) {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
  const recent = Array.from(users.values()).sort((a,b) => (b.lastSeen || 0) - (a.lastSeen || 0)).slice(0, 15);
  if (!recent.length) return ctx.reply("هنوز کاربری در ربات ثبت نشده است. کاربران پس از ارسال پیام یا زدن /start اینجا نمایش داده می‌شوند.", userManagementKeyboard());
  const lines = recent.map((u, i) => {
    const name = [u.firstName, u.lastName].filter(Boolean).join(" ") || "بدون نام";
    const username = u.username ? " @" + u.username : "";
    const status = blocked.has(u.id) ? "🔴 مسدود" : "🟢 فعال";
    return (i + 1) + ") " + name + username + "\n🆔 " + u.id + " | " + status + " | پیام/تعامل: " + (u.messages || 0);
  });
  const note = users.size > recent.length ? "\n\nنمایش ۱۵ کاربر آخر از مجموع " + users.size + " کاربر." : "\n\nتعداد کل کاربران: " + users.size;
  await ctx.reply("👥 مدیریت کاربران\n\n" + lines.join("\n\n") + note + "\n\nبرای مسدود یا آزاد کردن، دکمه مربوط به شناسه کاربر را از منوی پایین بزن.", userManagementKeyboard());
}
function getProvider(id) { return userProviders.get(String(id)) || "freemodel"; }
function getModel(id, provider) {
  const p = provider || getProvider(id);
  return userModels.get(String(id) + ":" + p) || (p === "gonka" ? GONKA_DEFAULT_MODEL : (p === "seek" ? SEEK_DEFAULT_MODEL : DEFAULT_MODEL));
}
function getHistory(id) {
  if (!conversations.has(id)) conversations.set(id, []);
  return conversations.get(id);
}
function menuButton(text, action, style = "primary") {
  return { text, callback_data: "menu:" + action, style };
}
function mainKeyboard(ctx) {
  const rows = [
    [MENU.chat, MENU.image],
    [MENU.models, MENU.fresh],
    [MENU.stats, MENU.help],
    [MENU.exportPdf],
    [MENU.gonka, MENU.seek],
    [MENU.freeModel]
  ];
  if (isAdmin(ctx)) rows.push([MENU.admin]);
  return Markup.keyboard(rows).resize().persistent();
}
function adminKeyboard() {
  return Markup.keyboard([
    [MENU.users],
    [MENU.stats, MENU.test],
    [MENU.adminModels],
    [MENU.back]
  ]).resize().persistent();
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
function providerConfig(provider) {
  if (provider === "gonka") return { baseUrl: GONKA_BASE_URL, apiKey: GONKA_API_KEY, label: "Gonka" };
  if (provider === "seek") return { baseUrl: SEEK_BASE_URL, apiKey: SEEK_API_KEY, label: "100MillionSeek" };
  return { baseUrl: BASE_URL, apiKey: API_KEY, label: "FreeModel" };
}
async function apiRequest(path, options, provider) {
  const config = providerConfig(provider || "freemodel");
  if (!config.apiKey) { const err = new Error("کلید API سرویس " + config.label + " در متغیرهای محیطی تنظیم نشده است."); err.status = 401; throw err; }
  const response = await fetch(config.baseUrl + path, {
    ...(options || {}),
    headers: { Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json", Accept: "application/json", ...((options && options.headers) || {}) },
    signal: AbortSignal.timeout(300000)
  });
  const raw = await response.text(); let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { message: raw.slice(0, 1000) }; }
  if (!response.ok) { const err = errorInfo(data, response.status); err.retryAfter = response.headers.get("retry-after"); throw err; }
  return data;
}
async function fetchModels(force, provider) {
  const p = provider || "freemodel", cached = modelLists.get(p) || [], fetchedAt = modelFetchTimes.get(p) || 0;
  if (!force && cached.length && Date.now() - fetchedAt < 300000) { modelList = cached; lastModelFetch = fetchedAt; return modelList; }
  const data = await apiRequest("/models", { method: "GET" }, p);
  const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
  modelList = items.map(x => typeof x === "string" ? x : (x.id || x.name)).filter(Boolean);
  modelLists.set(p, modelList); lastModelFetch = Date.now(); modelFetchTimes.set(p, lastModelFetch); return modelList;
}
async function askModel(messages, model, provider) {
  const p = provider || "freemodel";
  const requestBody = {
    model: model || (p === "gonka" ? GONKA_DEFAULT_MODEL : (p === "seek" ? SEEK_DEFAULT_MODEL : DEFAULT_MODEL)),
    messages: [{ role: "system", content: SYSTEM_PROMPT }].concat(messages),
    max_tokens: p === "gonka" ? Math.max(256, Math.min(MAX_OUTPUT_TOKENS, 3072)) : MAX_OUTPUT_TOKENS
  };
  // Gonka reasoning models can spend the whole output budget on hidden thinking.
  // Disable that budget so the bot receives a normal user-facing answer.
  if (p === "gonka") {
    requestBody.thinking = { type: "disabled" };
    requestBody.thinking_token_budget = 0;
  }
  const data = await apiRequest("/chat/completions", {
    method: "POST",
    body: JSON.stringify(requestBody)
  }, p);
  const choice = data.choices && data.choices[0];
  const message = choice && choice.message;
  const content = message && message.content;
  if (typeof content === "string" && content.trim()) return content.trim();
  if (Array.isArray(content)) {
    const textContent = content.map(x => typeof x === "string" ? x : (x.text || "")).join("").trim();
    if (textContent) return textContent;
  }
  if (typeof choice?.text === "string" && choice.text.trim()) return choice.text.trim();
  const err = new Error("مدل پاسخ متنی قابل نمایش برنگرداند. مدل انتخاب‌شده را از بخش «مدل‌ها» تغییر بده و دوباره امتحان کن." +
    (choice?.finish_reason ? " (finish_reason: " + choice.finish_reason + ")" : "") +
    (data.id ? " (request: " + data.id + ")" : ""));
  err.status = 502;
  throw err;
}

function errorText(err) {
  if (err && (err.name === "AbortError" || err.name === "TimeoutError" || /aborted|timeout/i.test(err.message || ""))) {
    return "زمان پاسخ‌گویی سرویس هوش مصنوعی بیش از حد طول کشید. مهلت انتظار را افزایش دادم؛ لطفاً دوباره تلاش کن.";
  }
  let s = "HTTP: " + (err.status || "نامشخص") + "\nپیام: " + (err.message || "خطای نامشخص");
  if (err.status === 401) s += "\nکلید API سرویس انتخاب‌شده را بررسی کن.";
  if (err.status === 402) s += "\nاعتبار حساب سرویس انتخاب‌شده را بررسی کن.";
  if (err.status === 403) s += "\nدسترسی فهرست مدل‌ها و اجرای درخواست را بررسی کن.";
  if (err.status === 429) s += "\nمحدودیت درخواست؛ کمی بعد دوباره تلاش کن.";
  return s;
}
async function replyLong(ctx, answer) {
  lastAnswers.set(String(ctx.from.id), String(answer || ""));
  const parts = splitMessage(answer);
  for (let i = 0; i < parts.length; i++) {
    await ctx.reply(parts[i], i === parts.length - 1 ? mainKeyboard(ctx) : undefined);
  }
}
async function showModels(ctx, page) {
  const provider = getProvider(ctx.from.id);
  await fetchModels(false, provider);
  if (!modelList.length) return ctx.reply("فهرست مدل‌های این سرویس خالی است.", mainKeyboard(ctx));
  const pages = Math.max(1, Math.ceil(modelList.length / MODEL_PAGE_SIZE));
  const p = Math.min(Math.max(0, page), pages - 1);
  userStates.set(String(ctx.from.id), { mode: "select-model", page: p });
  await ctx.reply("🧠 سرویس فعلی: " + (provider === "gonka" ? "Gonka" : (provider === "seek" ? "100MillionSeek" : "FreeModel")) + "\nیکی از مدل‌های زیر را انتخاب کن.\nمدل فعلی: " + getModel(ctx.from.id, provider) +
    "\nصفحه " + (p + 1) + " از " + pages, modelKeyboard(p));
}
async function handleText(ctx, text) {
  const id = String(ctx.from.id);
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.", mainKeyboard(ctx));

  if (text === MENU.gonka || text === MENU.seek || text === MENU.freeModel) {
    const provider = text === MENU.gonka ? "gonka" : (text === MENU.seek ? "seek" : "freemodel");
    if (provider === "gonka" && !GONKA_API_KEY) return ctx.reply("⚠️ ابتدا مقدار GONKA_API_KEY را در Environment Variables هاست قرار بده و ربات را Restart کن.", mainKeyboard(ctx));
    if (provider === "seek" && !SEEK_API_KEY) return ctx.reply("⚠️ ابتدا مقدار SEEK_API_KEY را در Environment Variables هاست قرار بده و ربات را Restart کن.", mainKeyboard(ctx));
    userProviders.set(id, provider); userStates.delete(id);
    const name = provider === "gonka" ? "Gonka" : (provider === "seek" ? "100MillionSeek" : "FreeModel");
    try { await fetchModels(false, provider); return ctx.reply("✅ سرویس فعال شد: " + name + "\nمدل پیش‌فرض: " + getModel(id, provider) + "\nاز این به بعد پیام‌ها با همین سرویس پردازش می‌شوند.", mainKeyboard(ctx)); }
    catch (err) { return ctx.reply("سرویس انتخاب شد، اما دریافت فهرست مدل‌ها ناموفق بود.\n" + errorText(err), mainKeyboard(ctx)); }
  }
  // Reply-keyboard menu actions
  if (text === MENU.back) {
    userStates.delete(id);
    return ctx.reply("🏠 منوی اصلی", mainKeyboard(ctx));
  }
  if (text === MENU.userBack) {
    if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
    return ctx.reply("⚙️ پنل مدیریت", adminKeyboard());
  }
  if (text === MENU.users) return showUsers(ctx);
  if (text === MENU.userSearch) {
    if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
    userStates.set(id, { mode: "find-user" });
    return ctx.reply("🔎 شناسه عددی تلگرام کاربر را ارسال کن:", Markup.keyboard([[MENU.userBack]]).resize().persistent());
  }
  const currentState = userStates.get(id);
  if (currentState && currentState.mode === "find-user") {
    if (!/^\d{5,20}$/.test(text.trim())) return ctx.reply("شناسه معتبر نیست. لطفاً فقط عدد شناسه تلگرام را بفرست یا بازگشت را بزن.");
    userStates.delete(id);
    return showUserDetail(ctx, text.trim());
  }
  const blockMatch = text.match(/^🔴 مسدود (\d+)$/);
  const unblockMatch = text.match(/^🟢 آزاد (\d+)$/);
  if (blockMatch || unblockMatch) {
    if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
    const target = (blockMatch || unblockMatch)[1];
    if (target === ADMIN_ID) return ctx.reply("امکان مسدود کردن مدیر اصلی وجود ندارد.", userManagementKeyboard());
    if (blockMatch) blocked.add(target); else blocked.delete(target);
    saveUsers();
    const u = users.get(target);
    const display = u ? ([u.firstName, u.lastName].filter(Boolean).join(" ") || target) : target;
    await ctx.reply((blockMatch ? "🔴 کاربر مسدود شد: " : "🟢 مسدودی کاربر برداشته شد: ") + display + "\n🆔 " + target, userManagementKeyboard());
    return showUsers(ctx);
  }
  if (text === MENU.exportPdf) {
    const answer = lastAnswers.get(id);
    if (!answer) return ctx.reply("هنوز پاسخی برای تبدیل به PDF وجود ندارد. ابتدا یک پیام بفرست.", mainKeyboard(ctx));
    try {
      const pdf = await createPdf(answer, "پاسخ دستیار هوش مصنوعی");
      await ctx.replyWithDocument({ source: pdf, filename: "AI-Answer.pdf" }, { caption: "📄 فایل PDF پاسخ شما" });
    } catch (err) {
      console.error("PDF export error:", err.message || err);
      await ctx.reply("ساخت PDF ناموفق بود: " + (err.message || "خطای نامشخص"), mainKeyboard(ctx));
    }
    return;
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
    return ctx.reply("⚙️ پنل مدیریت", adminKeyboard());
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
    try { await fetchModels(true, getProvider(id)); return showModels(ctx, 0); }
    catch (err) { return ctx.reply("تازه‌سازی ناموفق بود:\n" + errorText(err), mainKeyboard(ctx)); }
  }
  const state = userStates.get(id);
  if (state && state.mode === "select-model" && modelList.includes(text)) {
    userModels.set(id + ":" + getProvider(id), text);
    userStates.delete(id);
    return ctx.reply("✅ مدل انتخاب شد:\n" + text, mainKeyboard(ctx));
  }

  const history = getHistory(id);
  history.push({ role: "user", content: text });
  while (history.length > MAX_HISTORY) history.shift();
  await ctx.sendChatAction("typing");
  try {
    const answer = await askModel(history, getModel(id), getProvider(id));
    history.push({ role: "assistant", content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    await replyLong(ctx, answer);
    if (/\bpdf\b|پی.?دی.?اف|فایل\s*(کن|بده|بساز|آماده)|به\s*صورت\s*فایل/i.test(text)) {
      try {
        const pdf = await createPdf(answer, "پاسخ دستیار هوش مصنوعی");
        await ctx.replyWithDocument({ source: pdf, filename: "AI-Answer.pdf" }, { caption: "📄 فایل PDF پاسخ شما" });
      } catch (pdfErr) {
        console.error("PDF creation error:", pdfErr.stack || pdfErr);
        await ctx.reply("پاسخ دریافت شد، اما ساخت PDF با خطا روبه‌رو شد: " + (pdfErr.message || "خطای نامشخص"), mainKeyboard(ctx));
      }
    }
  } catch (err) {
    history.pop();
    console.error("FreeModel chat error:", errorText(err));
    await ctx.reply("❌ خطا در دریافت پاسخ:\n" + errorText(err), mainKeyboard(ctx));
  }
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function markdownToPdfHtml(content) {
  const renderer = new marked.Renderer();
  renderer.html = token => escapeHtml(token.text || "");
  renderer.link = token => {
    const href = /^(https?:|mailto:)/i.test(token.href || "") ? token.href : "#";
    return '<a href="' + escapeHtml(href) + '">' + token.text + '</a>';
  };
  const mathExtension = {
    name: "mathBlock",
    level: "block",
    start(src) { const i = src.indexOf("$$"); return i >= 0 ? i : undefined; },
    tokenizer(src) {
      const match = /^\$\$\s*\n?([\s\S]+?)\n?\$\$(?:\n|$)/.exec(src);
      if (match) return { type: "mathBlock", raw: match[0], text: match[1].trim() };
    },
    renderer(token) {
      try { return '<div class="math-block">' + katex.renderToString(token.text, { displayMode: true, throwOnError: false, output: "html" }) + '</div>'; }
      catch (_) { return '<pre>' + escapeHtml(token.text) + '</pre>'; }
    }
  };
  const mathInline = {
    name: "mathInline",
    level: "inline",
    start(src) { const i = src.indexOf("$"); return i >= 0 ? i : undefined; },
    tokenizer(src) {
      const match = /^\$([^$\n]+)\$/.exec(src);
      if (match) return { type: "mathInline", raw: match[0], text: match[1] };
    },
    renderer(token) {
      try { return katex.renderToString(token.text, { throwOnError: false, output: "html" }); }
      catch (_) { return escapeHtml(token.text); }
    }
  };
  return marked.parse(String(content || "پاسخی دریافت نشد."), {
    gfm: true, breaks: true, renderer, extensions: [mathExtension, mathInline]
  });
}

function fontCss(weight) {
  try {
    const cssPath = require.resolve("@fontsource/vazirmatn/" + weight + ".css");
    const folder = path.dirname(cssPath);
    return fs.readFileSync(cssPath, "utf8").replace(/url\((['"]?)([^)'"]+)\1\)/g, (_, quote, url) => {
      const absolute = path.resolve(folder, url);
      return 'url("' + require("url").pathToFileURL(absolute).href + '")';
    });
  } catch (err) {
    console.error("Could not load Vazirmatn font CSS:", err.message);
    return "";
  }
}

async function createPdf(content, title) {
  let browser;
  try {
    const executablePath = await chromium.executablePath();
    browser = await puppeteer.launch({
      args: chromium.args,
      defaultViewport: chromium.defaultViewport,
      executablePath,
      headless: chromium.headless
    });
    const page = await browser.newPage();
    const html = markdownToPdfHtml(content);
    const safeTitle = escapeHtml(title || "پاسخ دستیار هوش مصنوعی");
    const css = fontCss("400") + "\n" + fontCss("700");
    await page.setContent(`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="file://${path.dirname(require.resolve("katex/dist/katex.min.css"))}/">
<style>
${css}
@font-face { font-family: VazirmatnFallback; src: local("Arial"); }
${katexCss}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { direction: rtl; text-align: right; color: #20242b; font-family: Vazirmatn, VazirmatnFallback, sans-serif; font-size: 12pt; line-height: 1.95; }
main { width: 100%; }
header { border-bottom: 2px solid #d9e1ea; padding: 0 0 12px; margin-bottom: 24px; }
h1 { font-size: 19pt; margin: 0; color: #172b4d; }
h1,h2,h3,h4 { direction: rtl; page-break-after: avoid; line-height: 1.6; }
h2 { font-size: 16pt; color: #24466b; border-bottom: 1px solid #e5eaf0; padding-bottom: 5px; margin-top: 24px; }
h3 { font-size: 14pt; color: #315b80; margin-top: 20px; }
p { margin: 8px 0 12px; orphans: 3; widows: 3; }
ul,ol { padding-right: 26px; padding-left: 0; }
li { margin: 4px 0; }
blockquote { border-right: 3px solid #7894b2; margin: 14px 0; padding: 8px 14px; background: #f4f7fa; color: #445; }
pre { direction: ltr; text-align: left; white-space: pre-wrap; word-break: break-word; background: #f3f5f7; border: 1px solid #e1e5e9; border-radius: 6px; padding: 12px; font: 9pt/1.6 Consolas, monospace; }
code { direction: ltr; unicode-bidi: plaintext; background: #f1f3f5; border-radius: 3px; padding: 1px 4px; font-family: Consolas, monospace; font-size: 9.5pt; }
pre code { background: transparent; padding: 0; }
table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 10pt; }
th,td { border: 1px solid #d8dee6; padding: 7px 9px; vertical-align: top; }
th { background: #edf2f7; font-weight: 700; }
a { color: #245b91; text-decoration: none; }
hr { border: 0; border-top: 1px solid #dfe4ea; margin: 20px 0; }
img { max-width: 100%; }
.math-block { direction: ltr; text-align: center; margin: 14px 0; overflow-wrap: anywhere; }
.katex { font-size: 1.05em; }
footer { color: #87909b; font-size: 9pt; border-top: 1px solid #e2e6eb; padding-top: 8px; margin-top: 28px; }
</style>
</head>
<body>
<main><header><h1>${safeTitle}</h1></header>${html}<footer>تهیه‌شده توسط دستیار هوش مصنوعی</footer></main>
</body></html>`, { waitUntil: "networkidle0" });
    await page.evaluate(() => document.fonts.ready);
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      margin: { top: "18mm", right: "17mm", bottom: "20mm", left: "17mm" },
      headerTemplate: "<div></div>",
      footerTemplate: '<div style="width:100%;font-size:8px;color:#8a929c;text-align:center;font-family:Arial,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
    });
    return Buffer.from(pdf);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}


async function handleDocument(ctx) {
  const id = String(ctx.from.id);
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.", mainKeyboard(ctx));
  const file = ctx.message.document;
  if (!file) return;
  if (file.file_size && file.file_size > MAX_DOCUMENT_BYTES) return ctx.reply("حجم فایل بیشتر از ۱۵ مگابایت است. لطفاً فایل کوچک‌تری بفرست.", mainKeyboard(ctx));
  const name = file.file_name || "uploaded-file";
  const ext = path.extname(name).toLowerCase();
  const allowed = [".pdf", ".txt", ".md", ".csv", ".json", ".docx"];
  if (!allowed.includes(ext)) return ctx.reply("این نوع فایل فعلاً پشتیبانی نمی‌شود. فایل PDF، DOCX، TXT، MD، CSV یا JSON بفرست.", mainKeyboard(ctx));
  await ctx.reply("📂 فایل دریافت شد؛ در حال خواندن و تحلیل...");
  await ctx.sendChatAction("typing");
  try {
    const link = await ctx.telegram.getFileLink(file.file_id);
    const response = await fetch(link.href, { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw new Error("دانلود فایل از تلگرام ناموفق بود.");
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_DOCUMENT_BYTES) throw new Error("حجم فایل بیشتر از ۱۵ مگابایت است.");
    let extracted = "";
    if (ext === ".pdf") extracted = (await pdfParse(buffer)).text || "";
    else if (ext === ".docx") extracted = (await mammoth.extractRawText({ buffer })).value || "";
    else extracted = buffer.toString("utf8");
    extracted = extracted.replace(/\u0000/g, "").trim();
    if (!extracted) throw new Error("متن قابل خواندن در فایل پیدا نشد. اگر PDF اسکن‌شده یا عکس است، فعلاً باید نسخه متنی آن را ارسال کنی.");
    if (extracted.length > 30000) extracted = extracted.slice(0, 30000) + "\n\n[ادامه فایل به دلیل محدودیت طول ارسال نشد.]";
    const prompt = "فایل با نام «" + name + "» ارسال شده است. محتوای آن را بررسی کن و بر اساس درخواست کاربر پاسخ بده. اگر درخواست مشخصی نوشته نشده، ابتدا خلاصه‌ای منظم از فایل ارائه کن.\n\nمحتوای فایل:\n" + extracted;
    const history = getHistory(id);
    const answer = await askModel(history.concat([{ role: "user", content: prompt }]), getModel(id), getProvider(id));
    history.push({ role: "user", content: "فایل ارسال‌شده: " + name + "\n" + (ctx.message.caption || "لطفاً فایل را خلاصه و تحلیل کن.") });
    history.push({ role: "assistant", content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    lastAnswers.set(id, answer);
    await replyLong(ctx, answer);
    const pdf = await createPdf(answer, "تحلیل فایل " + name);
    await ctx.replyWithDocument({ source: pdf, filename: "AI-Analysis.pdf" }, { caption: "📄 نسخه PDF تحلیل فایل" });
  } catch (err) {
    console.error("Document analysis error:", err.stack || err);
    await ctx.reply("❌ پردازش فایل انجام نشد.\n" + (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx));
  }
}


async function handlePhoto(ctx) {
  const id = String(ctx.from.id);
  if (blocked.has(id) && !isAdmin(ctx)) return ctx.reply("دسترسی شما به ربات مسدود شده است.", mainKeyboard(ctx));
  const photos = ctx.message.photo || [];
  // Telegram photo sizes are ordered from smaller to larger. Try the clearest
  // version first, then fall back only when the provider rejects the payload size.
  const photoVariants = photos.slice().reverse();
  if (!photoVariants.length) return ctx.reply("عکسی دریافت نشد.", mainKeyboard(ctx));
  const caption = ctx.message.caption || "این تصویر را با جزئیات توصیف و تحلیل کن.";
  const state = userStates.get(id);
  await ctx.reply("🖼 تصویر دریافت شد؛ در حال تحلیل...");
  await ctx.sendChatAction("typing");
  try {
    const history = getHistory(id);
    let answer;
    let lastSizeError;
    for (const photo of photoVariants) {
      const link = await ctx.telegram.getFileLink(photo.file_id);
      const response = await fetch(link.href, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error("دانلود تصویر از تلگرام ناموفق بود.");
      const buffer = Buffer.from(await response.arrayBuffer());
      const content = [{ type: "text", text: caption },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64," + buffer.toString("base64"), detail: "high" } }];
      try {
        answer = await askModel(history.concat([{ role: "user", content }]), getModel(id), getProvider(id));
        break;
      } catch (err) {
        if (err.status !== 413) throw err;
        lastSizeError = err;
      }
    }
    if (answer === undefined) throw (lastSizeError || new Error("تحلیل تصویر ناموفق بود."));
    // Keep only text in history so old base64 images do not inflate later requests.
    history.push({ role: "user", content: caption });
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
  const provider = getProvider(ctx.from.id);
  const providerName = provider === "gonka" ? "Gonka" : (provider === "seek" ? "100MillionSeek" : "FreeModel");
  await ctx.reply("در حال بررسی اتصال " + providerName + "...");
  try {
    const models = await fetchModels(true, provider);
    const answer = await askModel([{ role: "user", content: "Reply with exactly: API_OK" }], getModel(ctx.from.id, provider), provider);
    await ctx.reply("✅ اتصال API موفق است.\nتعداد مدل‌ها: " + models.length +
      "\nمدل پیش‌فرض موجود: " + models.includes(getModel(ctx.from.id, provider)) + "\nپاسخ آزمایشی: " + answer, adminKeyboard());
  } catch (err) {
    console.error("API test failed:", errorText(err));
    await ctx.reply("❌ تست API ناموفق بود:\n" + errorText(err), adminKeyboard());
  }
}

bot.use(async (ctx, next) => {
  rememberUser(ctx.from);
  return next();
});
bot.use(async (ctx, next) => {
  const from = ctx.from;
  if (!from || isAdmin(ctx)) return next();
  const callbackData = ctx.callbackQuery && ctx.callbackQuery.data;
  if (callbackData === "check_subscription") return next();
  try {
    const joined = await checkRequiredChannelMembership(ctx, from.id);
    if (joined) return next();
    const keyboard = Markup.inlineKeyboard([
      [Markup.button.url("🔒 عضویت اجباری", REQUIRED_CHANNEL_URL)],
      [Markup.button.callback("✅ بررسی عضویت", "check_subscription")]
    ]);
    if (ctx.callbackQuery) {
      await ctx.answerCbQuery("ابتدا در کانال عضو شو.", { show_alert: true });
      if (ctx.callbackQuery.message) await ctx.reply("برای استفاده از ربات عضو کانال زیر بشید.", keyboard);
    } else if (ctx.chat) {
      await ctx.reply("برای استفاده از ربات عضو کانال زیر بشید.", keyboard);
    }
  } catch (err) {
    console.error("Required-channel membership check failed for @panelreza:", err.response && err.response.description || err.message || err);
    if (ctx.callbackQuery) await ctx.answerCbQuery("بررسی عضویت انجام نشد؛ مدیر ربات باید آن را در کانال ادمین کند.", { show_alert: true }).catch(() => {});
    else if (ctx.chat) await ctx.reply("⚠️ بررسی عضویت در کانال انجام نشد. لطفاً کمی بعد دوباره تلاش کن. اگر مشکل ادامه داشت، مدیر ربات باید ربات را در کانال @panelreza ادمین کند.");
  }
});


bot.start(async ctx => {
  userStates.delete(String(ctx.from.id));
  await ctx.reply("سلام! 👋\nبه دستیار هوش مصنوعی خوش آمدی.\nاز منوی پایین استفاده کن یا پیام خود را بنویس.", mainKeyboard(ctx));
});
bot.action("check_subscription", async ctx => {
  try {
    const joined = await checkRequiredChannelMembership(ctx, ctx.from.id);
    if (!joined) {
      await ctx.answerCbQuery("هنوز عضویتت تأیید نشده است.", { show_alert: true });
      return;
    }
    await ctx.answerCbQuery("عضویت تأیید شد ✅");
    await ctx.reply("✅ عضویتت تأیید شد. حالا می‌توانی از ربات استفاده کنی.", mainKeyboard(ctx));
  } catch (err) {
    console.error("Subscription callback check failed for @panelreza:", err.response && err.response.description || err.message || err);
    await ctx.answerCbQuery("بررسی عضویت ناموفق بود. ربات باید در کانال ادمین باشد.", { show_alert: true });
  }
});
bot.action(/^menu:(chat|image|models|fresh|stats|help|admin|users|test|adminModels|back)$/, async ctx => {
  await ctx.answerCbQuery();
  const action = ctx.match[1];
  const labels = {
    chat: MENU.chat, image: MENU.image, models: MENU.models, fresh: MENU.fresh,
    stats: MENU.stats, help: MENU.help, admin: MENU.admin, users: MENU.users,
    test: MENU.test, adminModels: MENU.adminModels, back: MENU.back
  };
  return handleText(ctx, labels[action]);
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
bot.command("users", async ctx => showUsers(ctx));
bot.command("user", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
  const target = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!/^\d{5,20}$/.test(target)) return ctx.reply("روش استفاده: /user USER_ID", adminKeyboard());
  return showUserDetail(ctx, target);
});
bot.command("block", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const target = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!target) return ctx.reply("روش استفاده: /block USER_ID");
  if (target === ADMIN_ID) return ctx.reply("امکان مسدود کردن مدیر اصلی وجود ندارد.");
  blocked.add(target);
  saveUsers();
  await ctx.reply("🔴 کاربر " + target + " مسدود شد.", adminKeyboard());
});
bot.command("unblock", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.");
  const target = (ctx.message.text.split(/\s+/)[1] || "").trim();
  if (!target) return ctx.reply("روش استفاده: /unblock USER_ID");
  blocked.delete(target);
  saveUsers();
  await ctx.reply("🟢 کاربر " + target + " از مسدودی خارج شد.", adminKeyboard());
});
bot.on("photo", handlePhoto);
bot.on("document", handleDocument);
bot.command("pdf", async ctx => {
  const answer = lastAnswers.get(String(ctx.from.id));
  if (!answer) return ctx.reply("هنوز پاسخی برای تبدیل به PDF وجود ندارد.", mainKeyboard(ctx));
  try {
    const pdf = await createPdf(answer, "پاسخ دستیار هوش مصنوعی");
    await ctx.replyWithDocument({ source: pdf, filename: "AI-Answer.pdf" }, { caption: "📄 فایل PDF پاسخ شما" });
  } catch (err) { await ctx.reply("ساخت PDF ناموفق بود: " + (err.message || "خطای نامشخص"), mainKeyboard(ctx)); }
});
bot.on("text", async ctx => {
  if (ctx.message.text.startsWith("/")) return;
  await handleText(ctx, ctx.message.text);
});
bot.catch(err => console.error("Telegram bot error:", err.message || err));

(async function start() {
  loadUsers();
  console.log("Starting Telegram AI bot...");
  console.log("FreeModel endpoint: " + BASE_URL);
  console.log("Gonka API configured: " + Boolean(GONKA_API_KEY));
  console.log("100MillionSeek API configured: " + Boolean(SEEK_API_KEY));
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
