# FreeModel Telegram Bot (Node.js)

ربات تلگرام هوش مصنوعی با API سازگار با OpenAI سرویس FreeModel.

## فایل‌ها
- `index.js`: کد اصلی ربات
- `package.json`: وابستگی‌ها و دستور اجرا
- `.env.example`: نمونه متغیرهای محیطی

## راه‌اندازی در Wispbyte
1. ZIP را استخراج و فایل‌ها را در پروژه Node.js آپلود کنید.
2. Runtime را روی Node.js 20 یا جدیدتر قرار دهید.
3. Build Command: `npm install`
4. Start Command: `npm start`
5. در Environment Variables این مقادیر را اضافه کنید:
   - `BOT_TOKEN`: توکن ربات تلگرام از BotFather
   - `FREEMODEL_API_KEY`: کلید API سرویس FreeModel
   - `FREEMODEL_BASE_URL`: `https://freemodel.in/v1`
   - `FREEMODEL_MODEL`: `deepseek-v4.1-flash-1017`
   - `ADMIN_ID`: شناسه عددی تلگرام مدیر (اختیاری)
6. سرویس را Start/Restart کنید و در تلگرام `/start` بفرستید.

## دستورهای تلگرام
- `/start` شروع
- `/help` راهنما
- `/new` پاک کردن تاریخچه گفتگوی جاری
- `/id` نمایش شناسه عددی تلگرام
- `/stats` آمار ساده (فقط مدیر)
- `/block USER_ID` مسدود کردن کاربر (فقط مدیر)
- `/unblock USER_ID` رفع مسدودی (فقط مدیر)

## نکات
- فایل `.env` واقعی یا کلید API را در GitHub عمومی آپلود نکنید.
- در Wispbyte کلیدها را به صورت Environment Variables خصوصی وارد کنید.
- تاریخچه گفتگو و فهرست مسدودها فقط در RAM نگهداری می‌شوند و با Restart پاک می‌شوند.
- این پروژه از FreeModel و مدل تعیین‌شده در تنظیمات استفاده می‌کند؛ در صورت تغییر نام مدل، مقدار `FREEMODEL_MODEL` را اصلاح کنید.
