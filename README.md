# FreeModel Telegram AI Bot

Node.js Telegram bot with text chat, image analysis (Vision), per-user model selection, and API diagnostics.

## Wispbyte setup

- Node.js: 20 or newer
- Build command: `npm install`
- Start command: `npm start`

Upload/extract the ZIP so `index.js` and `package.json` are in the server's root directory.

## Environment Variables

Set these in Wispbyte's Environment Variables panel (do not put secrets in source code):

- `BOT_TOKEN`: Telegram bot token
- `FREEMODEL_API_KEY`: FreeModel key beginning with `fm_`
- `FREEMODEL_BASE_URL`: `https://freemodel.in/v1`
- `FREEMODEL_MODEL`: default model, e.g. `deepseek-v4.1-flash-1017` or `gpt-6.2-astra`
- `ADMIN_ID`: Telegram numeric admin ID (default in code: `8311162750`)
- `MAX_HISTORY_MESSAGES`: optional, default 20
- `MAX_OUTPUT_TOKENS`: optional, default 1200

## Telegram commands

- `/start` start the bot
- `/help` help
- `/new` clear current conversation
- `/model` choose GPT-6.2 Astra or DeepSeek V4.1 Flash for your own chat
- `/id` show your Telegram numeric ID
- `/test` admin-only FreeModel connection test
- `/models` admin-only list models
- `/stats`, `/block USER_ID`, `/unblock USER_ID` admin commands

## Image analysis

Send a photo, or send an image as a document. You can add a caption/question such as "این عکس را توضیح بده" or "متن داخل تصویر را بخوان".

The bot downloads the image from Telegram and sends it to FreeModel as a base64 data URL. Supported formats: JPEG, PNG, WebP, GIF (first frame only). Maximum size: 5 MB per image, as required by FreeModel. The selected model must have Vision capability. FreeModel currently lists Vision for both `gpt-6.2-astra` and `deepseek-v4.1-flash-1017`.

Image contents are not retained in the bot's conversation history; only a short text marker and the caption are retained. The model's analysis may consume additional tokens.

## Notes

- Model selection is per Telegram user and is held in memory; it resets if the bot restarts.
- Conversation history and blocked-user list are also in memory and reset on restart.
- Never share your Telegram bot token or FreeModel API key.
