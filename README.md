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
| `DEEPAI_API_KEY` | DeepAI API key (keep private; required for image generation, editing and video) |
| `FREEMODEL_BASE_URL` | `https://freemodel.in/v1` |
| `FREEMODEL_MODEL` | `deepseek-v4.1-flash-1017` or an exact available model ID |
| `ADMIN_ID` | `8311162750` |
| `REQUIRED_CHANNEL_ID` | `@panelreza` (required channel; bot must be an admin there) |
| `REQUIRED_CHANNEL_URL` | `https://t.me/panelreza` |
| `MAX_HISTORY_MESSAGES` | `20` (optional) |
| `MAX_OUTPUT_TOKENS` | `1200` (optional) |
| `SYSTEM_PROMPT` | Optional assistant instructions |

Use Node.js 20 or newer. Restart the service after changing environment variables or updating the repository. Add the bot as an administrator in `@panelreza` so Telegram allows it to verify members.

## Features

- Inline Telegram menu for chat, image analysis, model selection, new chat, stats and help.
- Loads available model IDs from FreeModel's `/models` endpoint.
- Per-user model selection (stored in memory).
- Text conversations with short in-memory conversation history.
- Photo analysis using OpenAI-compatible `image_url` input. The selected model must support vision/image input.
- DeepAI text-to-image generation, photo editing from Telegram uploads, and text-to-video generation.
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

## DeepAI notes

Set `DEEPAI_API_KEY` in Wispbyte Environment Variables. The bot uses DeepAI official `/api/text2img`, `/api/image-editor`, and `/video-api/text2video` endpoints. API access may require an active Pro subscription and/or sufficient credits; video generation is billed by duration. The bot currently requests standard images and 5-second HD videos. Never commit API keys to GitHub.

## Notes

Conversation history, selected models and blocked-user records are held in RAM. They reset when the process restarts. Telegram inline keyboards support buttons but not custom CSS, blur or true transparent glass effects. Image analysis depends on the selected FreeModel model supporting vision and the provider accepting image URLs in chat completions.
