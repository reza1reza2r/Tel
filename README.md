# Telegram AI Bot

Node.js 20+ Telegram bot with selectable FreeModel and Gonka OpenAI-compatible AI providers.

## Wispbyte setup

1. Set Build Command to `npm install`.
2. Set Start Command to `npm start`.
3. Configure these Environment Variables in Wispbyte. Never commit secrets to GitHub.

| Variable | Value |
|---|---|
| `BOT_TOKEN` | Telegram bot token |
| `FREEMODEL_API_KEY` | FreeModel API key (keep private) |
| `FREEMODEL_BASE_URL` | `https://freemodel.in/v1` |
| `FREEMODEL_MODEL` | `deepseek-v4.1-flash-1017` or an exact available model ID |
| `GONKA_API_KEY` | Gonka API key (keep private; required to enable Gonka) |
| `GONKA_BASE_URL` | `https://gonka-api.org/v1` |
| `GONKA_MODEL` | `zai-org/GLM-5.3-Flash` or an exact model ID from `/models` |
| `ADMIN_ID` | `8311162750` |
| `REQUIRED_CHANNEL_ID` | `@panelreza` (required channel; bot must be an admin there) |
| `REQUIRED_CHANNEL_URL` | `https://t.me/panelreza` |
| `MAX_HISTORY_MESSAGES` | `20` (optional) |
| `MAX_OUTPUT_TOKENS` | `1200` (optional) |
| `SYSTEM_PROMPT` | Optional assistant instructions |

Use Node.js 20 or newer. Restart the service after changing environment variables or updating the repository. Add the bot as an administrator in `@panelreza` so Telegram allows it to verify members.

## Features

- Switch between FreeModel and Gonka from the main menu.
- Loads and caches available model IDs separately for each provider from its `/models` endpoint.
- Gonka integration uses `https://gonka-api.org/v1`, Bearer authentication, and OpenAI-compatible `/chat/completions` requests.
- Per-user model selection (stored in memory).
- Text conversations with short in-memory conversation history.
- Photo analysis using OpenAI-compatible `image_url` input. The selected model must support vision/image input.
- Admin panel with API test, model list and usage counters.
- Mandatory membership check for `@panelreza` before bot features are used, with join and re-check buttons.
- Admin commands to block and unblock Telegram user IDs.
- API keys are never printed in logs or included in source files.

## Telegram commands

- `/start` — open the bot menu
- `/help` — help
- `/id` — show your Telegram numeric ID
- `/new` — clear your conversation
- `/models` — choose an available model
- `/test` — (admin only) test model listing and chat completion
- `/stats` — (admin only) basic in-memory stats
- `/block USER_ID` and `/unblock USER_ID` — (admin only)

## Notes

Conversation history, selected models and blocked-user records are held in RAM. They reset when the process restarts. Telegram reply keyboards support buttons but not custom CSS, blur or true transparent glass effects. Image analysis depends on the selected provider/model supporting vision and accepting image URLs in chat completions. Gonka API usage is billed according to the provider's current balance and pricing. This integration provides chat and image analysis, not video or image generation.
