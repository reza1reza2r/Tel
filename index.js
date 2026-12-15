require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { Telegraf, Markup } = require("telegraf");
const PDFDocument = require("pdfkit");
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
const BAI_BASE_URL = (process.env.BAI_BASE_URL || "https://api.b.ai/v1").replace(/\/+$/, "");
const BAI_API_KEY = (process.env.BAI_API_KEY || "").trim();
const BAI_MODEL_PREFIX = "B.AI: ";
const DEFAULT_MODEL = process.env.FREEMODEL_MODEL || "deepseek-v4.1-flash-1017";
const MAX_HISTORY = Math.max(4, Number(process.env.MAX_HISTORY_MESSAGES || 20));
const MAX_OUTPUT_TOKENS = Math.max(100, Number(process.env.MAX_OUTPUT_TOKENS || 1200));
const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || "You are a helpful AI assistant. Reply in the same language as the user. When an image is provided, analyze only what is visible. This Telegram bot can create PDF files from your answers; do not claim that file creation or attachments are unavailable. If the user asks for a PDF, provide the requested content clearly so the bot can export it as a PDF.";
const bot = new Telegraf(process.env.BOT_TOKEN);

const conversations = new Map();
const userModels = new Map();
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
  generateImage: "🎨 ساخت عکس",
  editImage: "🪄 ویرایش عکس",
  generateVideo: "🎬 ساخت ویدئو",
  decision: "🧭 تصمیم‌گیری هوشمند",
  baiStatus: "📊 وضعیت حساب B.AI"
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
function getModel(id) { return userModels.get(String(id)) || DEFAULT_MODEL; }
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
    [MENU.generateImage, MENU.editImage],
    [MENU.generateVideo, MENU.decision]
  ];
  if (isAdmin(ctx)) rows.push([MENU.admin]);
  return Markup.keyboard(rows).resize().persistent();
}
function adminKeyboard() {
  return Markup.keyboard([
    [MENU.users],
    [MENU.stats, MENU.test],
    [MENU.adminModels],
    [MENU.baiStatus],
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
async function apiRequest(path, options, provider) {
  const useBai = provider === "bai";
  const baseUrl = useBai ? BAI_BASE_URL : BASE_URL;
  const key = useBai ? BAI_API_KEY : API_KEY;
  const response = await fetch(baseUrl + path, {
    ...(options || {}),
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json",
      Accept: "application/json", ...((options && options.headers) || {}) },
    signal: AbortSignal.timeout(300000)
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
  const combined = [];
  try {
    const data = await apiRequest("/models", { method: "GET" }, "freemodel");
    const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
    combined.push(...items.map(x => typeof x === "string" ? x : (x.id || x.name)).filter(Boolean));
  } catch (err) {
    console.error("FreeModel model-list request failed:", errorText(err));
  }
  if (BAI_API_KEY) {
    try {
      const data = await apiRequest("/models", { method: "GET" }, "bai");
      const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
      combined.push(...items.map(x => typeof x === "string" ? x : (x.id || x.name))
        .filter(Boolean).map(id => BAI_MODEL_PREFIX + id));
    } catch (err) {
      console.error("B.AI model-list request failed:", errorText(err));
    }
  }
  modelList = combined;
  lastModelFetch = Date.now();
  if (!modelList.length) throw new Error("از هیچ‌کدام از سرویس‌های FreeModel و B.AI مدلی دریافت نشد.");
  return modelList;
}
async function baiJsonRequest(endpoint, payload) {
  if (!BAI_API_KEY) throw new Error("کلید B.AI در تنظیمات سرور ثبت نشده است.");
  const response = await fetch(BAI_BASE_URL + endpoint, {
    method: "POST",
    headers: { Authorization: "Bearer " + BAI_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(300000)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { message: raw.slice(0, 1500) }; }
  if (!response.ok) {
    const err = errorInfo(data, response.status);
    throw err;
  }
  return data;
}
function extractMediaUrl(data, kind) {
  if (!data || typeof data !== "object") return "";
  const keys = kind === "video"
    ? ["video_url", "url", "output_url", "download_url"]
    : ["url", "image_url", "output_url"];
  for (const key of keys) if (typeof data[key] === "string" && /^https?:\/\//i.test(data[key])) return data[key];
  if (Array.isArray(data.data)) {
    for (const item of data.data) {
      const found = extractMediaUrl(item, kind);
      if (found) return found;
    }
  }
  if (data.result && typeof data.result === "object") {
    const found = extractMediaUrl(data.result, kind);
    if (found) return found;
  }
  if (data.output && typeof data.output === "object") {
    const found = extractMediaUrl(data.output, kind);
    if (found) return found;
  }
  return "";
}
function extractImageBuffer(data) {
  const item = Array.isArray(data && data.data) ? data.data[0] : data;
  const encoded = item && (item.b64_json || item.base64 || item.image_base64);
  if (typeof encoded === "string") return Buffer.from(encoded, "base64");
  return null;
}
async function sendGeneratedImage(ctx, data, caption) {
  const url = extractMediaUrl(data, "image");
  if (url) return ctx.replyWithPhoto(url, { caption });
  const buffer = extractImageBuffer(data);
  if (buffer) return ctx.replyWithPhoto({ source: buffer, filename: "generated-image.png" }, { caption });
  throw new Error("پاسخ API دریافت شد، اما لینک یا داده تصویری قابل ارسال در خروجی پیدا نشد: " + JSON.stringify(data).slice(0, 1200));
}
async function generateImageForUser(ctx, prompt) {
  await ctx.reply("🎨 در حال ساخت تصویر با B.AI...");
  await ctx.sendChatAction("upload_photo");
  const data = await baiJsonRequest("/images/generations", {
    background: "opaque", model: "gpt-image-2", moderation: "auto", n: 1,
    output_format: "png", prompt, quality: "high", size: "1024x1024"
  });
  await sendGeneratedImage(ctx, data, "✨ تصویر ساخته شد.");
}
async function editImageForUser(ctx, photo, prompt) {
  if (!BAI_API_KEY) throw new Error("کلید B.AI در تنظیمات سرور ثبت نشده است.");
  await ctx.reply("🪄 عکس دریافت شد؛ در حال ویرایش با B.AI...");
  await ctx.sendChatAction("upload_photo");
  const link = await ctx.telegram.getFileLink(photo.file_id);
  const sourceResponse = await fetch(link.href, { signal: AbortSignal.timeout(90000) });
  if (!sourceResponse.ok) throw new Error("دریافت عکس از تلگرام ناموفق بود.");
  const sourceBuffer = Buffer.from(await sourceResponse.arrayBuffer());
  const form = new FormData();
  form.append("model", "gpt-image-2");
  form.append("n", "1");
  form.append("prompt", prompt);
  form.append("quality", "high");
  form.append("size", "1024x1024");
  form.append("image", new Blob([sourceBuffer], { type: "image/jpeg" }), "input.jpg");
  const response = await fetch(BAI_BASE_URL + "/images/edits", {
    method: "POST",
    headers: { Authorization: "Bearer " + BAI_API_KEY, Accept: "application/json" },
    body: form,
    signal: AbortSignal.timeout(300000)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { message: raw.slice(0, 1500) }; }
  if (!response.ok) throw errorInfo(data, response.status);
  await sendGeneratedImage(ctx, data, "✅ ویرایش تصویر انجام شد.");
}
async function generateVideoForUser(ctx, prompt) {
  await ctx.reply("🎬 درخواست ساخت ویدئو ارسال شد؛ ممکن است آماده‌شدن آن کمی زمان ببرد.");
  await ctx.sendChatAction("upload_video");
  const data = await baiJsonRequest("/videos", {
    model: "seedance-2.0-mini",
    content: [{ type: "text", text: prompt }],
    duration: 4, resolution: "480p", ratio: "16:9",
    generate_audio: true, watermark: false
  });
  const url = extractMediaUrl(data, "video");
  if (url) return ctx.replyWithVideo(url, { caption: "🎬 ویدئوی ساخته‌شده با B.AI" });
  const taskId = data && (data.id || data.task_id || data.request_id);
  const details = JSON.stringify(data, null, 2).slice(0, 3000);
  await ctx.reply("درخواست به B.AI ارسال شد، اما پاسخ فعلی لینک مستقیم ویدئو ندارد." +
    (taskId ? "\nشناسه درخواست: " + taskId : "") +
    "\n\nپاسخ API:\n" + details + "\n\nبرای دریافت خودکار ویدئو، در صورت ارائه endpoint وضعیت/دریافت از طرف B.AI باید مرحله پیگیری هم اضافه شود.");
}
async function runDecisionForUser(ctx, message) {
  await ctx.reply("🧭 در حال بررسی و دسته‌بندی درخواست با B.AI...");
  const data = await baiJsonRequest("/decisions", {
    model: "jev-latest",
    questions: {
      category: { criteria: { delivery: "Delivery", other: null, payment: "Payment" },
        instructions: "Choose the issue category.", type: "choice" },
      needs_support: { instructions: "Does this require human support?", type: "noul" },
      urgency: { criteria: ["Low", "Medium", "High"], instructions: "Rate urgency.", type: "score" }
    },
    state: { channel: "telegram", message }
  });
  await ctx.reply("🧭 نتیجه تصمیم‌گیری:\n" + JSON.stringify(data, null, 2).slice(0, 3500), mainKeyboard(ctx));
}
async function askModel(messages, model) {
  const selected = model || DEFAULT_MODEL;
  const useBai = selected.startsWith(BAI_MODEL_PREFIX);
  const modelId = useBai ? selected.slice(BAI_MODEL_PREFIX.length) : selected;
  if (useBai && !BAI_API_KEY) throw new Error("کلید B.AI در تنظیمات سرور ثبت نشده است.");
  const data = await apiRequest("/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: modelId,
      messages: [{ role: "system", content: SYSTEM_PROMPT }].concat(messages),
      max_tokens: MAX_OUTPUT_TOKENS })
  }, useBai ? "bai" : "freemodel");
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(x => x.text || "").join("");
  return "پاسخی از مدل دریافت نشد.";
}
function errorText(err) {
  if (err && (err.name === "AbortError" || err.name === "TimeoutError" || /aborted|timeout/i.test(err.message || ""))) {
    return "زمان پاسخ‌گویی سرویس هوش مصنوعی بیش از حد طول کشید. مهلت انتظار را افزایش دادم؛ لطفاً دوباره تلاش کن.";
  }
  let s = "HTTP: " + (err.status || "نامشخص") + "\nپیام: " + (err.message || "خطای نامشخص");
  if (err.status === 401) s += "\nکلید API سرویس انتخاب‌شده را بررسی کن.";
  if (err.status === 402) s += "\nاعتبار حساب سرویس انتخاب‌شده را بررسی کن.";
  if (err.status === 403) s += "\nدسترسی مدل و وضعیت حساب سرویس انتخاب‌شده را بررسی کن.";
  if (err.status === 429) s += "\nمحدودیت درخواست؛ کمی بعد دوباره تلاش کن.";
  return s;
}
async function checkBaiAccount(ctx) {
  if (!isAdmin(ctx)) return ctx.reply("اجازه دسترسی ندارید.", mainKeyboard(ctx));
  if (!BAI_API_KEY) return ctx.reply("کلید B.AI در تنظیمات سرور ثبت نشده است.", adminKeyboard());
  await ctx.reply("🔎 در حال بررسی موجودی حساب و مدل‌های قابل دسترس B.AI...");
  try {
    const [balanceResult, modelsResult] = await Promise.allSettled([
      apiRequest("/balance", { method: "GET" }, "bai"),
      apiRequest("/models", { method: "GET" }, "bai")
    ]);
    const lines = ["📊 وضعیت حساب B.AI"];
    if (balanceResult.status === "fulfilled") {
      const b = balanceResult.value || {};
      lines.push("\n💳 موجودی و سهمیه:");
      if (b.success === false) lines.push("استعلام ناموفق: " + (b.message || "پاسخ نامشخص"));
      else lines.push(JSON.stringify(b, null, 2).slice(0, 2200));
    } else {
      lines.push("\n💳 استعلام موجودی ناموفق: " + errorText(balanceResult.reason));
    }
    if (modelsResult.status === "fulfilled") {
      const m = modelsResult.value || {};
      const items = Array.isArray(m.data) ? m.data : (Array.isArray(m.models) ? m.models : []);
      const ids = items.map(x => typeof x === "string" ? x : (x.id || x.name)).filter(Boolean);
      lines.push("\n🧠 تعداد مدل‌های فهرست‌شده برای این API Key: " + ids.length);
      const selected = getModel(ctx.from.id);
      if (selected.startsWith(BAI_MODEL_PREFIX)) {
        const selectedId = selected.slice(BAI_MODEL_PREFIX.length);
        lines.push("مدل انتخاب‌شده: " + selectedId);
        lines.push(ids.includes(selectedId) ? "✅ مدل در فهرست این کلید وجود دارد." : "⚠️ مدل در فهرست این کلید نیست.");
      } else {
        lines.push("مدل فعلی مدیر از B.AI انتخاب نشده: " + selected);
      }
      if (ids.length) lines.push("\nنمونه مدل‌های قابل مشاهده:\n" + ids.slice(0, 15).join("\n"));
    } else {
      lines.push("\n🧠 دریافت فهرست مدل‌ها ناموفق: " + errorText(modelsResult.reason));
    }
    lines.push("\nنکته: حضور مدل در /models تضمین‌کننده مجوز استفاده یا شارژ کافی برای مدل‌های Premium نیست.");
    return ctx.reply(lines.join("\n"), adminKeyboard());
  } catch (err) {
    return ctx.reply("❌ بررسی حساب B.AI ناموفق بود:\n" + errorText(err), adminKeyboard());
  }
}
async function replyLong(ctx, answer) {
  lastAnswers.set(String(ctx.from.id), String(answer || ""));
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
  if (currentState && currentState.mode === "generate-image-prompt") {
    userStates.delete(id);
    try { await generateImageForUser(ctx, text); }
    catch (err) { console.error("B.AI image generation failed:", err); await ctx.reply("❌ ساخت عکس ناموفق بود:\n" + (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx)); }
    return;
  }
  if (currentState && currentState.mode === "edit-image-prompt") {
    userStates.set(id, { mode: "edit-image-await-photo", prompt: text });
    return ctx.reply("حالا عکس موردنظر را ارسال کن.", mainKeyboard(ctx));
  }
  if (currentState && currentState.mode === "generate-video-prompt") {
    userStates.delete(id);
    try { await generateVideoForUser(ctx, text); }
    catch (err) { console.error("B.AI video generation failed:", err); await ctx.reply("❌ ساخت ویدئو ناموفق بود:\n" + (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx)); }
    return;
  }
  if (currentState && currentState.mode === "decision-prompt") {
    userStates.delete(id);
    try { await runDecisionForUser(ctx, text); }
    catch (err) { console.error("B.AI decision failed:", err); await ctx.reply("❌ تصمیم‌گیری ناموفق بود:\n" + (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx)); }
    return;
  }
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
    return ctx.reply("🖼 حالا عکس را ارسال کن تا تحلیلش کنم. می‌توانی توضیح را در Caption بنویسی.", mainKeyboard(ctx));
  }
  if (text === MENU.generateImage) {
    if (!BAI_API_KEY) return ctx.reply("کلید B.AI در تنظیمات سرور ثبت نشده است.", mainKeyboard(ctx));
    userStates.set(id, { mode: "generate-image-prompt" });
    return ctx.reply("🎨 توضیح تصویری را که می‌خواهی ساخته شود بنویس:", mainKeyboard(ctx));
  }
  if (text === MENU.editImage) {
    if (!BAI_API_KEY) return ctx.reply("کلید B.AI در تنظیمات سرور ثبت نشده است.", mainKeyboard(ctx));
    userStates.set(id, { mode: "edit-image-prompt" });
    return ctx.reply("🪄 ابتدا بنویس چه تغییری روی عکس انجام بدهم؛ سپس عکس را ارسال کن:", mainKeyboard(ctx));
  }
  if (text === MENU.generateVideo) {
    if (!BAI_API_KEY) return ctx.reply("کلید B.AI در تنظیمات سرور ثبت نشده است.", mainKeyboard(ctx));
    userStates.set(id, { mode: "generate-video-prompt" });
    return ctx.reply("🎬 توضیح ویدئویی را که می‌خواهی ساخته شود بنویس:", mainKeyboard(ctx));
  }
  if (text === MENU.decision) {
    if (!BAI_API_KEY) return ctx.reply("کلید B.AI در تنظیمات سرور ثبت نشده است.", mainKeyboard(ctx));
    userStates.set(id, { mode: "decision-prompt" });
    return ctx.reply("🧭 متن پیام یا مسئله‌ای را که باید دسته‌بندی و از نظر فوریت بررسی شود بفرست:", mainKeyboard(ctx));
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
    return ctx.reply("ℹ️ راهنما\nپیام بفرست تا پاسخ بگیری.\n🖼 تحلیل عکس: عکس را برای بررسی بفرست.\n🎨 ساخت عکس: توضیح تصویر را بنویس.\n🪄 ویرایش عکس: دستور ویرایش را بنویس و سپس عکس را ارسال کن.\n🎬 ساخت ویدئو: توضیح ویدئو را بنویس.\n🧭 تصمیم‌گیری: متن را برای دسته‌بندی و سنجش فوریت ارسال کن.\nاز «مدل‌ها» مدل چت را انتخاب کن.", mainKeyboard(ctx));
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
  if (text === MENU.baiStatus || text === "/bai_status") return checkBaiAccount(ctx);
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
function createPdf(content, title) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: title || "AI response", Author: "Telegram AI Bot" } });
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    // PDFKit cannot parse the WOFF2 file shipped by @fontsource; using it causes DataView offset errors.
    // Use a built-in font until a compatible TTF/OTF font is bundled.
    doc.font("Helvetica");
    doc.fontSize(11).fillColor("#202124");
    doc.text(String(content || ""), { align: "right", lineGap: 5 });
    doc.end();
  });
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
    const answer = await askModel(history.concat([{ role: "user", content: prompt }]), getModel(id));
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
  const pending = userStates.get(id);
  const photos = ctx.message.photo || [];
  if (pending && pending.mode === "edit-image-await-photo") {
    const photo = photos[photos.length - 1];
    if (!photo) return ctx.reply("عکسی دریافت نشد.", mainKeyboard(ctx));
    userStates.delete(id);
    try { await editImageForUser(ctx, photo, pending.prompt); }
    catch (err) {
      console.error("B.AI image edit failed:", err);
      await ctx.reply("❌ ویرایش عکس ناموفق بود:\n" + (err.status ? errorText(err) : (err.message || "خطای نامشخص")), mainKeyboard(ctx));
    }
    return;
  }
  // Telegram photo sizes are ordered from smaller to larger. Try the clearest
  // version first, then fall back only when the provider rejects the payload size.
  const photoVariants = photos.slice().reverse();
  if (!photoVariants.length) return ctx.reply("عکسی دریافت نشد.", mainKeyboard(ctx));
  const caption = ctx.message.caption || "این تصویر را با جزئیات توصیف و تحلیل کن.";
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
        answer = await askModel(history.concat([{ role: "user", content }]), getModel(id));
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
  await ctx.reply("در حال بررسی سرویس‌های هوش مصنوعی...");
  try {
    const models = await fetchModels(true);
    const freeCount = models.filter(x => !x.startsWith(BAI_MODEL_PREFIX)).length;
    const baiCount = models.filter(x => x.startsWith(BAI_MODEL_PREFIX)).length;
    const answer = await askModel([{ role: "user", content: "Reply with exactly: API_OK" }], DEFAULT_MODEL);
    await ctx.reply("✅ تست FreeModel موفق بود.\nمدل‌های FreeModel: " + freeCount +
      "\nمدل‌های B.AI: " + baiCount + "\nمدل پیش‌فرض موجود: " + models.includes(DEFAULT_MODEL) +
      "\nپاسخ آزمایشی: " + answer, adminKeyboard());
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
  console.log("B.AI endpoint: " + BAI_BASE_URL + "; configured=" + Boolean(BAI_API_KEY));
  console.log("Default model: " + DEFAULT_MODEL);
  console.log("API keys: [hidden]");
  try {
    const models = await fetchModels(true);
    console.log("Combined model list OK; model count=" + models.length +
      "; B.AI configured=" + Boolean(BAI_API_KEY) + "; default found=" + models.includes(DEFAULT_MODEL));
  } catch (err) { console.error("Startup FreeModel check failed:", errorText(err)); }
  await bot.launch();
  console.log("Telegram bot is running.");
})();
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
