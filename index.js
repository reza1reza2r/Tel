require('dotenv').config();
const { Telegraf } = require('telegraf');

const required = ['BOT_TOKEN', 'FREEMODEL_API_KEY'];
for (const name of required) {
  if (!process.env[name] || process.env[name].includes('PUT_YOUR_')) {
    console.error(`Missing or placeholder environment variable: ${name}`);
    process.exit(1);
  }
}

const ADMIN_ID = String(process.env.ADMIN_ID || '8311162750');
const MODEL = process.env.FREEMODEL_MODEL || 'deepseek-v4.1-flash-1017';
const BASE_URL = (process.env.FREEMODEL_BASE_URL || 'https://freemodel.in/v1').replace(/\/+$/, '');
const API_KEY = process.env.FREEMODEL_API_KEY.trim();
const MAX_HISTORY = Math.max(2, Number(process.env.MAX_HISTORY_MESSAGES || 20));
const MAX_OUTPUT_TOKENS = Math.max(100, Number(process.env.MAX_OUTPUT_TOKENS || 1200));
const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT || 'You are a helpful AI assistant. Reply in the same language as the user.';
const bot = new Telegraf(process.env.BOT_TOKEN);
const conversations = new Map();
const blocked = new Set();

function isAdmin(ctx) { return String(ctx.from?.id || '') === ADMIN_ID; }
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
    err.rateRemaining = response.headers.get('x-ratelimit-remaining');
    throw err;
  }
  return { data, headers: response.headers };
}
async function checkModels() {
  const { data } = await apiRequest('/models', { method: 'GET' });
  const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
  const found = list.some(item => item.id === MODEL || item.name === MODEL);
  return { count: list.length, found, models: list.map(x => x.id || x.name).filter(Boolean) };
}
async function askFreeModel(history) {
  const { data } = await apiRequest('/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...history],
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
  if (err.status === 401) msg += '\nراهکار: کلید را در FreeModel بررسی کن؛ باید فعال و با fm_ شروع شده باشد.';
  if (err.status === 402) msg += '\nراهکار: اعتبار یا Token balance حساب FreeModel تمام شده است.';
  if (err.status === 403) msg += '\nراهکار: Scopeهای models:read و inference را برای کلید فعال کن.';
  if (err.status === 429) msg += `\nراهکار: محدودیت درخواست است؛ Retry-After: ${err.retryAfter || 'نامشخص'} ثانیه.`;
  return msg;
}

bot.start(async ctx => {
  await ctx.reply('سلام! من دستیار هوش مصنوعی هستم. پیام خود را بفرست تا پاسخ بدهم.\n\nدستورها: /help ، /new ، /id');
  console.log(`User started bot: ${ctx.from.id}`);
});
bot.help(ctx => ctx.reply('پیام خود را ارسال کن تا هوش مصنوعی پاسخ دهد.\n/new گفت‌وگوی تازه\n/id شناسه تلگرام\n/test بررسی کامل API (فقط مدیر)\n/models بررسی فهرست مدل‌ها (فقط مدیر)\n/stats آمار (فقط مدیر)'));
bot.command('id', ctx => ctx.reply(`Telegram ID: ${ctx.from.id}`));
bot.command('new', async ctx => { conversations.delete(String(ctx.from.id)); await ctx.reply('گفت‌وگوی جدید شروع شد.'); });
bot.command('stats', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('اجازه دسترسی ندارید.');
  await ctx.reply(`کاربران دارای گفت‌وگو: ${conversations.size}\nکاربران مسدود: ${blocked.size}\nمدل: ${MODEL}`);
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
    console.log(`FreeModel models endpoint OK; count=${result.count}; selectedModelFound=${result.found}`);
    const shown = result.models.slice(0, 35).join('\n') || '(فهرست خالی)';
    await ctx.reply(`اتصال و دسترسی models:read موفق بود.\nتعداد مدل‌ها: ${result.count}\nمدل انتخابی: ${MODEL}\nدر فهرست: ${result.found ? 'بله' : 'خیر'}\n\n${shown}`);
  } catch (err) {
    console.error('FreeModel models check failed:', errorText(err));
    await ctx.reply(`بررسی فهرست مدل‌ها ناموفق بود.\n${errorText(err)}`);
  }
});
bot.command('test', async ctx => {
  if (!isAdmin(ctx)) return ctx.reply('این دستور فقط برای مدیر است.');
  await ctx.reply('مرحله ۱ از ۲: بررسی کلید و GET /models ...');
  try {
    const result = await checkModels();
    console.log(`FreeModel authentication/models OK; count=${result.count}; selectedModelFound=${result.found}`);
    if (!result.found && result.count > 0) {
      await ctx.reply(`کلید معتبر است و models:read کار می‌کند، اما مدل انتخابی در فهرست نیست.\nمدل فعلی: ${MODEL}\nاز دستور /models برای دیدن مدل‌های قابل دسترس استفاده کن.`);
      return;
    }
    await ctx.reply('مرحله ۲ از ۲: ارسال درخواست آزمایشی به /chat/completions ...');
    const answer = await askFreeModel([{ role: 'user', content: 'Reply with exactly: API_OK' }]);
    console.log('FreeModel chat completion test succeeded.');
    await ctx.reply(`اتصال کامل موفق بود.\nمدل: ${MODEL}\nپاسخ آزمایشی: ${answer}`);
  } catch (err) {
    console.error('FreeModel diagnostic failed:', errorText(err));
    await ctx.reply(`آزمایش FreeModel ناموفق بود.\n${errorText(err)}\n\nکلید یا توکن را برای کسی ارسال نکن.`);
  }
});

bot.on('text', async ctx => {
  const id = String(ctx.from.id);
  if (ctx.message.text.startsWith('/')) return;
  if (blocked.has(id)) return ctx.reply('دسترسی شما به ربات مسدود شده است.');
  const history = getHistory(id);
  history.push({ role: 'user', content: ctx.message.text });
  while (history.length > MAX_HISTORY) history.shift();
  await ctx.sendChatAction('typing');
  try {
    const answer = await askFreeModel(history);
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
  console.log(`Selected model: ${MODEL}`);
  console.log('Authentication: Authorization: Bearer [hidden]');
  try {
    const result = await checkModels();
    console.log(`Startup API check: OK; models=${result.count}; selectedModelFound=${result.found}`);
    if (!result.found) console.warn('Selected model was not found in GET /models. Check FREEMODEL_MODEL or use /models in Telegram.');
  } catch (err) {
    console.error('Startup API check failed:', errorText(err));
    console.error('Telegram bot will still start; use /test after correcting API settings.');
  }
  await bot.launch();
  console.log('Telegram bot is running.');
})();
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
