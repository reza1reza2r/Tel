# FreeModel Telegram AI Bot

Node.js 20+ Telegram bot using FreeModel's OpenAI-compatible API.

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
| `BAI_API_KEY` | Optional B.AI API key; set the newly rotated key here, never in GitHub |
| `BAI_BASE_URL` | `https://api.b.ai/v1` (optional; default shown) |
| `ADMIN_ID` | `8311162750` |
| `REQUIRED_CHANNEL_ID` | `@panelreza` (required channel; bot must be an admin there) |
| `REQUIRED_CHANNEL_URL` | `https://t.me/panelreza` |
| `MAX_HISTORY_MESSAGES` | `20` (optional) |
| `MAX_OUTPUT_TOKENS` | `1200` (optional) |
| `SYSTEM_PROMPT` | Optional assistant instructions |

Use Node.js 20 or newer. Restart the service after changing environment variables or updating the repository. Add the bot as an administrator in `@panelreza` so Telegram allows it to verify members.

## Features

- Inline Telegram menu for chat, image analysis, model selection, new chat, stats and help.
- Loads available model IDs from both FreeModel and B.AI `/models` endpoints when `BAI_API_KEY` is configured.
- Shows both providers' models together in the same model menu; selected model routes to its own provider.
- Per-user model selection (stored in memory).
- Text conversations with short in-memory conversation history.
- Photo analysis using OpenAI-compatible `image_url` input. The selected model must support vision/image input.
- Admin panel with API test, model list and usage counters.
- Mandatory membership check for `@panelreza` before bot features are used, with join and re-check buttons.
- Admin commands to block and unblock Telegram user IDs.
- API key is never printed in logs or included in source files.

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

Conversation history, selected models and blocked-user records are held in RAM. They reset when the process restarts. Telegram inline keyboards support buttons but not custom CSS, blur or true transparent glass effects. Image analysis depends on the selected model supporting vision and the provider accepting image URLs in chat completions.


## B.AI media and decision tools

When `BAI_API_KEY` is configured, the Telegram menu provides image generation, image editing, video generation, and structured decision analysis through the B.AI endpoints `/images/generations`, `/images/edits`, `/videos`, and `/decisions`. Video is delivered automatically when the create response includes a direct video URL; if B.AI returns only an asynchronous task ID, a status/download endpoint is needed for automatic retrieval.
