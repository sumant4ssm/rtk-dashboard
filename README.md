# RTK Dashboard v2.0

**Production-ready token savings dashboard for [RTK](https://github.com/rtk-ai/rtk).** Reads your real `history.db`, supports 10+ LLM pricing models, and visualizes everything RTK saves you.

## What it does

| Tab | Description |
|-----|------------|
| **Overview** | KPI cards, savings chart, strategy donut, category bars, session timeline |
| **Commands** | Per-command table with calls, savings bars, and strategy tags |
| **Compression preview** | Side-by-side raw vs compressed for 5 real commands |
| **Discover** | Low-savings commands to optimize + unintercepted commands you're missing |
| **Recent commands** | Full feed of intercepted commands with timestamps and savings |

**LLM cost selector**: Choose your model (Claude, GPT-4o, Gemini, DeepSeek, etc.) to see accurate dollar savings based on real provider pricing.

## Quick Start

```bash
git clone https://github.com/ChrisX101010/rtk-dashboard.git
cd rtk-dashboard
npm install
npm run dev
```

Opens at http://localhost:3000. The dev command starts both the API server and the Vite frontend.

## Connect to Real RTK Data

RTK stores command history in a local SQLite database. The dashboard checks these paths automatically:

```text
~/Library/Application Support/rtk/history.db
~/.local/share/rtk/history.db
```

If the database is found, you see **Live data**. If the API cannot read it, the dashboard shows **Demo mode** with sample data.

Set `RTK_DB_PATH` environment variable to use a custom database location.

## Architecture

```
rtk-dashboard/
├── src/
│   ├── App.jsx              # Main app — tabs, state, data fetching
│   ├── components/index.jsx # All 10 React components
│   ├── data/
│   │   ├── models.js        # LLM pricing (11 models, 5 providers)
│   │   └── previews.js      # Compression before/after examples
│   ├── utils/helpers.js     # Formatting, categorization, demo data
│   └── styles.css           # All styles
├── server/
│   └── index.js             # Node API reading RTK's SQLite DB
├── index.html
├── vite.config.js
└── package.json
```

## How It Connects to RTK

```
┌──────────────────┐     ┌────────────────────┐     ┌──────────────┐
│  RTK CLI          │────▶│  ~/.local/share/    │◀────│  Backend API │
│  (intercepts cmds)│     │  rtk/history.db     │     │  (Express)   │
└──────────────────┘     └────────────────────┘     └──────┬───────┘
                                                           │ JSON
                                                    ┌──────▼───────┐
                                                    │  React UI     │
                                                    │  (Vite)       │
                                                    └──────────────┘
```

**Without readable RTK data**: Frontend generates realistic demo data so you can preview the UI.

**With readable RTK data**: Frontend fetches from `/api/data` and shows real savings from your RTK sessions.

## LLM Pricing Models

The dashboard includes pricing for:
- **Anthropic**: Claude Sonnet 4, Opus 4, Haiku 4
- **OpenAI**: GPT-4o, GPT-4o Mini, GPT-4.1, Codex Mini
- **Google**: Gemini 2.5 Pro, Gemini 2.5 Flash
- **DeepSeek**: V3
- **Custom**: Set your own rate

Select your model from the dropdown and see cost savings in real dollars.

## Deploy

```bash
npm run build    # Outputs to dist/
npm start        # Serves dist/ and /api/data
```

Deploy `dist/` to any static host (Netlify, Vercel, Cloudflare Pages). The frontend works standalone in demo mode. For live data, deploy the backend alongside.

## Related

- [RTK (Rust Token Killer)](https://github.com/rtk-ai/rtk) — the CLI this dashboard visualizes
- [Issue #142](https://github.com/rtk-ai/rtk/issues/142) — session analytics request this project addresses

## License

MIT
