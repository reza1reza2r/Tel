require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');

const required = ['BOT_TOKEN', 'FREEMODEL_API_KEY'];
for (const name of required) {
  if (!process.env[name] || process.env[name].includes('PUT_YOUR_')) {
    console.error(`Missing or placeholder environment variable: ${name}`);
    process.exit(1);
  }
}

const ADMIN_ID = String(process.env.ADMIN_ID || '8311162750');
const BASE_URL = (process.env.FREEMODEL_BASE_URL || 'https://freemodel.in/v1').replace(/\/+$/, '');
const API_KEY = process.env.FREEMODEL_API_KEY.trim();
const DEFAULT_MODEL = process.env.FREEMODEL_MODEL || 'deepseek-v4.1-flash-1017';
const MAX_HISTORY = Math.max(2, Number(process.env.MAX_HISTORY_MESSAGES || 20));
const MAX_OUTPUT_TOKENS = Math.max(100, Number(process.env.MAX_OUTPUT_TOKENS || 1200));
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || 'You are a helpful AI assistant. Reply in the same language as the user.';
const MODELS = {
  'deepseek-v4.1-flash-1017': 'DeepSeek V4.1 Flash',
  'gpt-6.2-astra': 'GPT-6.2 Astra'
};
const bot = new Telegraf(process.env.BOT_TOKEN);
const conversations = new Map();
const blocked = new Set();
const selectedModels = new Map();

function isAdmin(ctx) { return String(ctx.from?.id || '') === ADMIN_ID; }
function getModel(id) { return selectedModels.get(String(id)) || DEFAULT_MODEL; }
function getHistory(id) {
  if (!conversations.has(id)) conversations.set(id, []);
  return conversations.get(id);
}
function splitMessage(value, size = 4000) {
  const str = String(value || '(پاسخی دریافت نشد)');
  const chunks = [];
  for (let i = 0; i < str.length; i += size) chunks.push(str.slice(i, i + size));
  return chunks;
}
function safeError(body, status) {
  const e = body?.error || body || {};
  return {
    status,
    type: e.type || 'unknown_error',
    code: e.code || 'unknown_code',
    message: e.message || (typeof body === 'string' ? body : `HTTP ${status}`)
  };
}
async function apiRequest(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Authorization': `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(120000)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw.slice(0, 1000) }; }
  if (!response.ok) {
    const err = safeError(data, response.status);
    err.retryAfter = response.headers.get('retry-after');
    throw err;
  }
  return { data, headers: response.headers };
}
async function checkModels() {
  const { data } = await apiRequest('/models', { method: 'GET' });
  const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
  return { count: list.length, models: list.map(x => x.id || x.name).filter(Boolean) };
}
async function askFreeModel(model, history, imageDataUrl = null, userText = '') {
  const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...history];
  if (imageDataUrl) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: userText || 'این تصویر را بررسی و توضیح بده.' },
        { type: 'image_url', image_url: { url: imageDataUrl } }
      ]
    });
  }
  const { data } = await apiRequest('/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model,
      messages,
      max_tokens: MAX_OUTPUT_TOKENS
    })
  });
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(x => x.text || '').join('');
  return 'پاسخی از مدل دریافت نشد.';
}
function errorText(err) {
  let msg = `HTTP: ${err.status || 'نامشخص'}\nنوع: ${err.type || 'نامشخص'}\nکد: ${err.code || 'نامشخص'}\nپیام: ${err.message || 'خطای نامشخص'}`;
  if (err.status === 401) msg += '\nراهکار: کلید FreeModel را بررسی کن؛ باید فعال و با fm_ شروع شده باشد.';
  if (err.status === 402) msg += '\nراهکار: اعتبار یا Token balance حساب FreeModel تمام شده است.';
  if (err.status === 403) msg += '\nراهکار: دسترسی inference و models:read را بررسی کن.';
  if (err.status === 422 || err.code === 'unsupported_content') msg += '\nراهکار: این مدل ورودی تصویر را پشتیبانی نمی‌کند یا فرمت تصویر قابل قبول نیست.';
  if (err.status === 429) msg += `\nراهکار: محدودیت درخواست است؛ Retry-After: ${err.retryAfter || 'نامشخص'} ثانیه.`;
  return msg;
}
async function getImageData(ctx, fileId) {
  const file = await ctx.telegram.getFile(fileId);
  if (file.file_size && file.file_size > MAX_IMAGE_BYTES) {
    throw new Error('حجم تصویر بیشتر از ۵ مگابایت است. لطفاً تصویر کوچک‌تری بفرست.');
  }
  const fileUrl = await ctx.telegram.getFileLink(fileId);
  const response = await fetch(fileUrl.href);
  if (!response.ok) throw new Error(`دانلود تصویر از تلگرام ناموفق بود (HTTP ${response.status}).`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('حجم تصویر بیشتر از ۵ مگابایت است.');
  const contentType = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  let mime = allowed.includes(contentType) ? contentType : '';
  if (!mime) {
    const ext = (file.file_path || '').split('.').pop().toLowerCase();
    mime = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' })[ext] || '';
  }
  if (!mime) throw new Error('فرمت تصویر پشتیبانی نمی‌شود. PNG، JPG، WEBP یا GIF بفرست.');
  return `data:${mime};base64,${buffer.toString('base64')}`;
}
async function handleImage(ctx, fileId, caption = '') {
  const id = String(ctx.from.id);
  if (blocked.has(id)) return ctx.reply('دسترسی شما به ربات مسدود شده است.');
  const model = getModel(id);
  await ctx.sendChatAction('typing');
  try {
    await ctx.reply(`تصویر دریافت شد؛ در حال تحلیل با ${MODELS[model] || model} ...`);
    const dataUrl = await getImageData(ctx, fileId);
    const history = getHistory(id);
    const prompt = caption.trim() || 'این تصویر را با جزئیات بررسی کن. اگر نوشته‌ای در تصویر وجود دارد، آن را هم بخوان.';
    const answer = await askFreeModel(model, history, dataUrl, prompt);
    history.push({ role: 'user', content: `[تصویر ارسال شد] ${prompt}` });
    history.push({ role: 'assistant', content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    for (const part of splitMessage(answer)) await ctx.reply(part);
  } catch (err) {
    if (err.status) {
      console.error('FreeModel image request failed:', errorText(err));
      await ctx.reply(`تحلیل تصویر ناموفق بود.\n${errorText(err)}`);
    } else {
      console.error('Image handling failed:', err.message || err);
      await ctx.reply(err.message || 'در پردازش تصویر خطایی رخ داد.');
    }
  }
}

bot.start(async ctx => {
  await ctx.reply('سلام! من دستیار هوش مصنوعی هستم. متن یا عکس بفرست تا بررسی کنم.\n\nدستورها: /help ، /new ، /model ، /id');
  console.log(`User started bot: ${ctx.from.id}`);
});
bot.help(ctx => ctx.reply(
  'متن یا عکس خود را ارسال کن تا هوش مصنوعی پاسخ دهد.\n' +
  '/new گفت‌وگوی تازه\n/model انتخاب مدل\n/id شناسه تلگرام\n' +
  '/test بررسی API (فقط مدیر)\n/models فهرست مدل‌ها (فقط مدیر)\n/stats آمار (فقط مدیر)'
));
bot.command('id', ctx => ctx.reply(`Telegram ID: ${ctx.from.id}`));
bot.command('new', async ctx => { conversations.delete(String(ctx.from.id)); await ctx.reply('گفت‌وگوی جدید شروع شد.'); });
bot.command('model', async ctx => {
  const current = getModel(ctx.from.id);
  await ctx.reply(
    `مدل فعلی: ${MODELS[current] || current}\nمدل موردنظر را انتخاب کن:`,
    Markup.inlineKeyboard([
      [Markup.button.callback('GPT-6.2 Astra', 'setmodel:gpt-6.2-astra')],
      [Markup.button.callback('DeepSeek V4.1 Flash', 'setmodel:deepseek-v4.1-flash-1017')]
    ])
  );
});
bot.action(/^setmodel:(.+)$/, async ctx => {
  const model = ctx.match[1];
  if (!Object.prototype.hasOwnProperty.call(MODELS, model)) return ctx.answerCbQuery('مدل ناشناخته است.');
  selectedModels.set(String(ctx.from.id), model);
  conversations.delete(String(ctx.from.id));
  await ctx.answerCbQuery('مدل تغییر کرد.');
  await ctx.editMessageText(`مدل فعال شما: ${MODELS[model]}\nاز این به بعد متن و عکس با همین مدل پردازش می‌شود.`);
});
bot.command('stats', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('اجازه دسترسی ندارید.');
  await ctx.reply(`کاربران دارای گفت‌وگو: ${conversations.size}\nکاربران مسدود: ${blocked.size}\nمدل پیش‌فرض: ${DEFAULT_MODEL}`);
});
bot.command('block', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('اجازه دسترسی ندارید.');
  const id = ctx.message.text.split(/\s+/)[1];
  if (!id) return ctx.reply('روش استفاده: /block USER_ID');
  blocked.add(id); await ctx.reply(`کاربر ${id} مسدود شد.`);
});
bot.command('unblock', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('اجازه دسترسی ندارید.');
  const id = ctx.message.text.split(/\s+/)[1];
  if (!id) return ctx.reply('روش استفاده: /unblock USER_ID');
  blocked.delete(id); await ctx.reply(`کاربر ${id} از مسدودی خارج شد.`);
});
bot.command('models', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('این دستور فقط برای مدیر است.');
  await ctx.reply('در حال بررسی GET /models ...');
  try {
    const result = await checkModels();
    console.log(`FreeModel models endpoint OK; count=${result.count}`);
    await ctx.reply(`اتصال models:read موفق بود.\nتعداد مدل‌ها: ${result.count}\n\n${result.models.slice(0, 50).join('\n') || '(فهرست خالی)'}`);
  } catch (err) {
    console.error('FreeModel models check failed:', errorText(err));
    await ctx.reply(`بررسی مدل‌ها ناموفق بود.\n${errorText(err)}`);
  }
});
bot.command('test', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('این دستور فقط برای مدیر است.');
  await ctx.reply('مرحله ۱: بررسی کلید و فهرست مدل‌ها ...');
  try {
    const result = await checkModels();
    const model = getModel(ctx.from.id);
    if (result.count && !result.models.includes(model)) {
      return ctx.reply(`کلید معتبر است، اما مدل ${model} در فهرست /models پیدا نشد.`);
    }
    await ctx.reply('مرحله ۲: ارسال پیام آزمایشی ...');
    const answer = await askFreeModel(model, [{ role: 'user', content: 'Reply with exactly: API_OK' }]);
    console.log(`FreeModel chat test succeeded; model=${model}`);
    await ctx.reply(`اتصال کامل موفق بود.\nمدل: ${MODELS[model] || model}\nپاسخ: ${answer}`);
  } catch (err) {
    console.error('FreeModel diagnostic failed:', errorText(err));
    await ctx.reply(`آزمایش ناموفق بود.\n${errorText(err)}\nکلید یا توکن را ارسال نکن.`);
  }
});

bot.on('photo', async ctx => {
  const photos = ctx.message.photo || [];
  const best = photos[photos.length - 1];
  if (!best) return ctx.reply('تصویری دریافت نشد.');
  await handleImage(ctx, best.file_id, ctx.message.caption || '');
});
bot.on('document', async ctx => {
  const doc = ctx.message.document;
  if (!doc?.mime_type?.startsWith('image/')) return;
  await handleImage(ctx, doc.file_id, ctx.message.caption || '');
});

bot.on('text', async ctx => {
  const id = String(ctx.from.id);
  if (ctx.message.text.startsWith('/')) return;
  if (blocked.has(id)) return ctx.reply('دسترسی شما به ربات مسدود شده است.');
  const model = getModel(id);
  const history = getHistory(id);
  history.push({ role: 'user', content: ctx.message.text });
  while (history.length > MAX_HISTORY) history.shift();
  await ctx.sendChatAction('typing');
  try {
    const answer = await askFreeModel(model, history);
    history.push({ role: 'assistant', content: answer });
    while (history.length > MAX_HISTORY) history.shift();
    for (const part of splitMessage(answer)) await ctx.reply(part);
  } catch (err) {
    history.pop();
    console.error('FreeModel chat request failed:', errorText(err));
    await ctx.reply(`خطا در ارتباط با هوش مصنوعی.\n${errorText(err)}\n\nمدیر می‌تواند دستور /test را اجرا کند.`);
  }
});

bot.catch(err => console.error('Telegram bot error:', err.message || err));
(async () => {
  console.log('Starting Telegram bot...');
  console.log(`FreeModel endpoint: ${BASE_URL}`);
  console.log(`Default model: ${DEFAULT_MODEL}`);
  console.log('Authentication: Authorization: Bearer [hidden]');
  try {
    const result = await checkModels();
    console.log(`Startup API check: OK; models=${result.count}; defaultModelFound=${result.models.includes(DEFAULT_MODEL)}`);
  } catch (err) {
    console.error('Startup API check failed:', errorText(err));
    console.error('Telegram bot will still start; use /test after correcting API settings.');
  }
  await bot.launch();
  console.log('Telegram bot is running.');
})();
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
