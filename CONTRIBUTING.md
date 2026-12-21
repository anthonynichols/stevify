# Contributing to Stevify

Thanks for wanting to help make a ridiculous idea even more over-engineered. Pull requests, bug reports, prompt tweaks, and media-type expansions are all welcome.

## Ground rules

1. **Keep zero runtime dependencies.** Stevify runs directly on Node 24+ using native TypeScript stripping, built-in `node:sqlite`, `node:http`, and `node:test`. Don't add npm runtime dependencies (`dependencies`) or a frontend build step unless there is an extraordinary reason discussed in an issue first.
2. **Never modify `cover.*` in media folders.** Stevify only writes `stevify.<ext>` and `stevify.json` atomically so existing library files and original cover art are never overwritten.
3. **Never persist or log the Plex token.** Whether supplied via `PLEX_TOKEN` or read live from `Preferences.xml`, keep it in memory only.
4. **Consent for example media.** If you include screenshots or sample covers in a PR or issue, only use faces of people who explicitly consented (or synthetic/public-domain faces).

## Local setup

Requires **Node.js 24+**.

```sh
git clone https://github.com/anthonynichols/stevify && cd stevify
npm install
npm run typecheck
npm test
```

To run against a local or remote Plex instance:

```sh
DATA_DIR=./data \
PLEX_DIR="/path/to/Plex Media Server" \
PLEX_URL=http://127.0.0.1:32400 \
GEMINI_API_KEY=your-key \
npm start
```

## Project layout

| Path | Responsibility |
|---|---|
| `src/index.ts` | Entrypoint, dependency wiring, timers, graceful shutdown |
| `src/config.ts` | Environment parsing and validation (pure factory, no import side effects) |
| `src/lib/util.ts` | Concurrency pool, atomic writes, MIME sniffing, ring-buffer logger |
| `src/db/store.ts` | SQLite store (WAL, foreign keys, cached prepared statements, transactions) |
| `src/clients/plex.ts` | Plex API client (mtime-cached live token, section cache, search, posters) |
| `src/clients/gemini.ts` | Prompt builder, pricing math, retry/backoff, resumable uploads, Batch API |
| `src/core/pipeline.ts` | Discovery, concurrent enforcement, immediate generation, recovery, bootstrap |
| `src/core/batches.ts` | Batch submission (with ref upload cache), streaming collection, hold queue |
| `src/web/` | HTTP JSON API (`server.ts`) and buildless UI (`index.html`, `styles.css`, `app.js`) |
| `test/` | Unit and end-to-end integration tests using `node:test` and local mock servers |

## Submitting a pull request

- Keep PRs focused on one change or fix.
- Avoid top-level module side effects so modules remain dependency-injectable and testable.
- Add or update tests in `test/` for any behavioral change or bug fix.
- Make sure both checks pass cleanly before opening your PR:
  ```sh
  npm run typecheck && npm test
  ```
- Keep the code tight, readable, and idiomatic TypeScript (`strict: true`, `erasableSyntaxOnly: true`).
