require("dotenv").config();

const { Telegraf } = require("telegraf");
const OpenAI = require("openai");

const required = ["BOT_TOKEN", "FREEMODEL_API_KEY"];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing environment variable: ${key}`);
    process.exit(1);
  }
}

const bot = new Telegraf(process.env.BOT_TOKEN);

const fm = new OpenAI({
  baseURL: process.env.FREEMODEL_BASE_URL || "https://freemodel.in/v1",
  apiKey: process.env.FREEMODEL_API_KEY
});

const MODEL = process.env.FREEMODEL_MODEL || "deepseek-v4.1-flash-1017";
const ADMIN_ID = process.env.ADMIN_ID ? Number(process.env.ADMIN_ID) : null;
const MAX_HISTORY_MESSAGES = Math.max(
  2,
  Number.parseInt(process.env.MAX_HISTORY_MESSAGES || "20", 10)
);
const MAX_OUTPUT_TOKENS = Math.max(
  256,
  Number.parseInt(process.env.MAX_OUTPUT_TOKENS || "1200", 10)
);
const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ||
  "You are a helpful, accurate AI assistant. Reply in the same language as the user unless asked otherwise.";

const conversations = new Map();
const blockedUsers = new Set();

function isAdmin(ctx) {
  return ADMIN_ID !== null && ctx.from && ctx.from.id === ADMIN_ID;
}

function splitTelegramMessage(text, limit = 4000) {
  const chunks = [];
  let remaining = String(text || "");
  while (remaining.length > limit) {
    let splitAt = remaining.lastIndexOf("\n", limit);
    if (splitAt < limit * 0.5) splitAt = limit;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining.length) chunks.push(remaining);
  return chunks;
}

async function replyLong(ctx, text) {
  for (const part of splitTelegramMessage(text)) {
    await ctx.reply(part);
  }
}

bot.start(async (ctx) => {
  const name = ctx.from.first_name || "دوست من";
  await ctx.reply(
    `سلام ${name}! 👋\nمن دستیار هوشمند هستم.\n\nپیامت رو بفرست تا پاسخ بدم.\n\nدستورها:\n/new - شروع گفتگوی جدید\n/help - راهنما`
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    "راهنمای ربات 🤖\n\n" +
    "هر پیام متنی بفرستی برای هوش مصنوعی ارسال می‌شود.\n" +
    "/new - پاک کردن تاریخچه گفتگوی فعلی\n" +
    "/help - نمایش راهنما\n" +
    "/id - نمایش شناسه عددی تلگرام"
  );
});

bot.command("new", async (ctx) => {
  conversations.delete(ctx.from.id);
  await ctx.reply("گفتگوی جدید شروع شد. هر سؤالی داری بپرس! ✨");
});

bot.command("id", async (ctx) => {
  await ctx.reply(`شناسه عددی تلگرام شما: ${ctx.from.id}`);
});

bot.command("stats", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("این دستور فقط برای مدیر فعال است.");
  await ctx.reply(
    `آمار فعلی ربات:\nکاربران دارای تاریخچه فعال: ${conversations.size}\nکاربران مسدودشده در این اجرا: ${blockedUsers.size}`
  );
});

bot.command("block", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("دسترسی ندارید.");
  const targetId = Number(ctx.message.text.split(/\s+/)[1]);
  if (!Number.isSafeInteger(targetId)) {
    return ctx.reply("روش استفاده:\n/block TELEGRAM_USER_ID");
  }
  blockedUsers.add(targetId);
  conversations.delete(targetId);
  await ctx.reply(`کاربر ${targetId} در این اجرا مسدود شد.`);
});

bot.command("unblock", async (ctx) => {
  if (!isAdmin(ctx)) return ctx.reply("دسترسی ندارید.");
  const targetId = Number(ctx.message.text.split(/\s+/)[1]);
  if (!Number.isSafeInteger(targetId)) {
    return ctx.reply("روش استفاده:\n/unblock TELEGRAM_USER_ID");
  }
  blockedUsers.delete(targetId);
  await ctx.reply(`کاربر ${targetId} از مسدودی خارج شد.`);
});

bot.on("text", async (ctx) => {
  const userId = ctx.from.id;
  const question = ctx.message.text.trim();

  if (!question || question.startsWith("/")) return;
  if (blockedUsers.has(userId)) {
    return ctx.reply("دسترسی شما به ربات محدود شده است.");
  }

  const previousHistory = conversations.get(userId) || [];
  const requestHistory = [
    ...previousHistory,
    { role: "user", content: question }
  ];

  // Keep the latest messages and ensure the first message is from the user.
  let messages = requestHistory.slice(-MAX_HISTORY_MESSAGES);
  while (messages.length && messages[0].role !== "user") messages.shift();

  try {
    await ctx.sendChatAction("typing");

    const result = await fm.chat.completions.create({
      model: MODEL,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        ...messages
      ],
      max_tokens: MAX_OUTPUT_TOKENS
    });

    const answer = result.choices?.[0]?.message?.content;
    const textAnswer = typeof answer === "string"
      ? answer.trim()
      : Array.isArray(answer)
        ? answer.map(part => part.text || "").join("\n").trim()
        : "";

    if (!textAnswer) {
      throw new Error("API returned an empty or unsupported response.");
    }

    conversations.set(userId, [
      ...messages,
      { role: "assistant", content: textAnswer }
    ].slice(-MAX_HISTORY_MESSAGES));

    await replyLong(ctx, textAnswer);
  } catch (error) {
    console.error("FreeModel request failed:", {
      status: error?.status,
      code: error?.code,
      message: error?.message
    });

    let message = "هنگام ارتباط با سرویس هوش مصنوعی خطایی رخ داد. کمی بعد دوباره تلاش کن.";
    if (error?.status === 401) {
      message = "کلید FreeModel معتبر نیست. مقدار FREEMODEL_API_KEY را بررسی کن.";
    } else if (error?.status === 403) {
      message = "دسترسی به API رد شد. وضعیت حساب و مجوز کلید FreeModel را بررسی کن.";
    } else if (error?.status === 429) {
      message = "محدودیت درخواست یا اعتبار API به پایان رسیده است. بعداً دوباره تلاش کن.";
    } else if (error?.status === 400) {
      message = "درخواست نامعتبر بود. نام مدل یا قالب پیام‌ها را بررسی کن.";
    }
    await ctx.reply(message);
  }
});

bot.catch((error) => {
  console.error("Telegram bot error:", error);
});

bot.launch()
  .then(() => console.log(`Telegram bot is running. Provider: FreeModel; Model: ${MODEL}`))
  .catch((error) => {
    console.error("Bot startup failed:", error);
    process.exit(1);
  });

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
