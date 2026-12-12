# FreeModel Telegram AI Bot

Node.js Telegram bot using FreeModel's OpenAI-compatible API with explicit Bearer authentication.

## Wispbyte setup

1. Upload and extract this ZIP into your app's root directory.
2. Set Build Command to `npm install`.
3. Set Start Command to `npm start`.
4. Add these Environment Variables in Wispbyte (do not put secrets in source files):

| Variable | Value |
|---|---|
| `BOT_TOKEN` | Your Telegram bot token |
| `FREEMODEL_API_KEY` | Your FreeModel key beginning with `fm_` |
| `FREEMODEL_BASE_URL` | `https://freemodel.in/v1` |
| `FREEMODEL_MODEL` | `deepseek-v4.1-flash-1017` (or an exact model ID shown by `/models`) |
| `ADMIN_ID` | `8311162750` |
| `MAX_HISTORY_MESSAGES` | `20` |
| `MAX_OUTPUT_TOKENS` | `1200` |

Use Node.js 20 or newer. This version uses Node's built-in `fetch`; no terminal or shell command is needed after setting the variables.

## Telegram commands

- `/start` start the bot
- `/help` show help
- `/id` show your Telegram numeric ID
- `/new` clear your conversation
- `/test` (admin only) test `GET /v1/models`, then `POST /v1/chat/completions`
- `/models` (admin only) show model IDs returned by FreeModel
- `/stats` (admin only) show basic in-memory stats
- `/block USER_ID` and `/unblock USER_ID` (admin only)

## Diagnostics

At startup the bot calls `GET https://freemodel.in/v1/models` using `Authorization: Bearer ...`. It logs whether the endpoint worked and whether the configured model ID appeared in the returned list. The `/test` command then performs a small completion request.

Errors are classified for HTTP 401 (key), 402 (balance), 403 (scope), and 429 (rate limit). The API key is never printed in logs or Telegram messages. FreeModel key scopes should include `models:read` and `inference`.
