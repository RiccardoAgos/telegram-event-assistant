# Telegram Event Assistant

A personal project by **Riccardo Agostini**: a Telegram group bot that turns an Italian event-planning conversation into structured proposals and availability summaries.

**Stack:** TypeScript, grammY, Mastra, OpenAI, PostgreSQL and Zod.

## What it does

- Collects text messages for one event per group, for 24 hours.
- Uses an AI agent to extract dates, places and individual availability, including changes of mind.
- Validates message references and calculates counts in application code, rather than asking the model to count votes.
- Shows yes/no/maybe responses and participant names, with a saved summary available after the collection expires.

| Command | Action |
| --- | --- |
| `/nuovo Title` | Starts a new event and replaces the previous collection and saved result. |
| `/riepilogo` | Shows the proposals with the most positive responses and unresolved questions. |
| `/proposte` | Lists all proposals, including those without positive responses. |
| `/info` | Shows help. |

## Run locally

Requirements: Node.js 22.22+ compatible with the locked dependencies, PostgreSQL, an OpenAI API key and a Telegram bot token from BotFather.

```bash
npm ci
cp .env.example .env
createdb telegram_event_assistant
```

Set `DATABASE_URL`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN` and `SESSION_TTL_HOURS=24` in `.env`, then run:

```bash
npm run migrate
npm run start:telegram
```

Migrations are tracked and are not reapplied. Disable the bot's group privacy through BotFather (`/setprivacy`); re-add it to the group if necessary. Run only one instance per bot token. Keep the process running to receive messages and perform cleanup.

## Verification

```bash
npm run build
npm run test:scenario -- proposte-miste
npm run test:scenario -- proposte-senza-si
```

Scenario checks use synthetic fixtures in `tests/fixtures`, **a real PostgreSQL database and paid AI calls**. They verify extraction, availability counts and command output; expected answers are not sent to the model. Use a dedicated test database. The selected model is in `src/agents/event-extraction.agent.ts`; fixture model expectations must match it. Printed costs are estimates from a fixed price table.

## Limits and data handling

Each analysis reprocesses the collected conversation; it is not incremental. Analysis requests have a shared 30-second cooldown per group. Only text is collected: audio, images and later message edits are not processed. Only one time/place combination per date is supported. AI output can be wrong and must be checked by the group.

The unanswered count is an estimate based on group membership, excluding this bot; other bots or membership changes can affect it. Expired sessions and raw messages are deleted by periodic cleanup, while the latest successful result remains until a new event starts. Summaries can contain names and event details. Collected messages are sent to the AI provider on analysis, so inform group members before use. Credentials and real conversation data are excluded from this repository.

## Related projects

[ExpenseMate - mobile app showcase](https://github.com/RiccardoAgos/expensemate) · [Telegram Scheduler Bot](https://github.com/RiccardoAgos/telegram-scheduler-bot) · [Personal website](https://riccardoagos.github.io/)
