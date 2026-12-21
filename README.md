<p align="center">
  <img src="docs/img/banner.svg" alt="Stevify: your friend's face on every audiobook cover. Enforced every 15 minutes. Forever." width="100%">
</p>

<p align="center">
  <b>Enterprise-grade infrastructure for putting your friend Steven's face on audiobook covers.</b><br>
  <sub>Nobody asked for this. It's done anyway.</sub>
</p>

<p align="center">
  <a href="https://github.com/anthonynichols/stevify/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/anthonynichols/stevify/ci.yml?branch=main&label=ci&style=flat-square&labelColor=1c1c1c&color=e5a00d"></a>
  <a href="https://github.com/anthonynichols/stevify/pkgs/container/stevify"><img alt="Docker" src="https://img.shields.io/github/actions/workflow/status/anthonynichols/stevify/docker.yml?branch=main&label=docker&style=flat-square&labelColor=1c1c1c&color=e5a00d"></a>
  <img alt="Node 24" src="https://img.shields.io/badge/node-24-e5a00d?style=flat-square&labelColor=1c1c1c">
  <img alt="Runtime dependencies: 0" src="https://img.shields.io/badge/runtime%20deps-0-e5a00d?style=flat-square&labelColor=1c1c1c">
  <a href="https://ca.unraid.net/apps?q=stevify"><img alt="Unraid Community Apps" src="https://img.shields.io/badge/unraid-community%20apps-e5a00d?style=flat-square&labelColor=1c1c1c"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-e5a00d?style=flat-square&labelColor=1c1c1c"></a>
  <img alt="Steven: everywhere" src="https://img.shields.io/badge/steven-everywhere-e5a00d?style=flat-square&labelColor=1c1c1c">
  <img alt="Usefulness: none" src="https://img.shields.io/badge/usefulness-none-f0706a?style=flat-square&labelColor=1c1c1c">
</p>

---

## What is this

My friend Steven is the inspiration for this stupid project, and now he's the main character of every audiobook in my library.

Everyone has a Steven in their life. Now you can Stevify your own library with yours. **Batteries not included. My Steven not included.** Get your own Steven, upload a few photos, and inject their ugly face onto every single one of your audiobook covers until they're the main character of your entire Plex library.

Stevify watches your Plex audiobook library for books you've labelled, asks Google's Gemini to repaint each cover with your Steven's face on the most suitable character, lets you pick the best attempt, and **locks it in place in Plex**. If a metadata refresh or library rebuild overwrites it, Stevify puts the cover right back — and if you mount your media folder, it saves a backup copy right alongside each book too.

<p align="center">
  <img src="docs/img/before-after.svg" alt="Photos of Steven plus the original cover of A Parade of Horribles (Dungeon Crawler Carl) go into Gemini; out comes the same cover with Steven as the hero." width="100%">
</p>

> [!IMPORTANT]
> Only Stevify people who are in on the joke. Your friend's face is being sent to an image model and pasted onto a few hundred books. That's a bit, and bits need consent.

## The gallery

Real covers from my library. Each one wipes between the cover as published and the cover as Stevified.

<p align="center">
  <img src="docs/img/gallery.svg" alt="Twelve audiobook covers (1% Lifesteal, He Who Fights With Monsters 1, Dungeon Crawler Carl, The Twelfth Cataclysm, The Path of Ascension, The Artificer's Chronicles, The Primal Hunter 1, A Brief History of Chronomancy, Defiance of the Fall 1, Expanse: Unbound 6, Project Hail Mary and Mark of the Fool), each wiping between the original and the Stevified version." width="100%">
</p>

Same title lettering, same "ONLY FROM audible" banners, same series numbers. Different guy.

## Features, in all their stupid glory

| | Feature | Was this necessary? |
|---|---|---|
| 🏷️ | **Label-triggered.** Add the Plex label `Stevify` to a book and it's queued. The label is removed on pickup, so you can add it again later for a fresh round of covers. | Yes, actually. Otherwise it would Stevify your entire library, which is a different project. |
| 🎨 | **Matches the art style.** Painted covers get a painted Steven. Anime covers get anime Steven. Photo covers get photographic Steven, with matching grain and lighting. | We don't paste a photo onto an oil painting. We have standards. Low ones, but standards. |
| 🧝 | **Any face is fair game.** It picks whichever face can be replaced most convincingly, regardless of gender, age or species. | Steven has been a princess, a child wizard and at least one orc. |
| 🔄 | **Turns heads.** If the only character on the cover has their back to you, their head gets turned over the shoulder so Steven can look at you. | Unsettling. Essential. |
| 🪖 | **Keeps the outfit.** Helmets, hoods, crowns, chef hats and the cover's lettering all stay exactly where they were. Only the face changes. | The helmet gets to keep its dignity. |
| 🃏 | **You pick the winner.** Each book gets 2 candidates on the review page. Use one, reroll with a hint ("more heroic", "less haunted"), upload your own, or skip. | Some covers come out cursed. You'll want a choice. |
| 💸 | **Batch mode at half price.** Queued books go to Google's Batch API in jobs of up to 40, at half the normal cost. They usually come back within minutes. | It's the difference between a joke and a line item. |
| ⏸️ | **The queue starts on hold.** Nothing is sent to Google until you press **Send to Google**. | Ask me how I know. |
| 🧾 | **Tracks costs.** Every cover records what it cost, based on Google's token counts, and the header shows today's spend and the running total. | So you know exactly how much this bit cost you. |
| 🛡️ | **Enforcement.** Every 15 minutes it checks that each book still shows its chosen cover. If Plex shows anything else, the cover is re-uploaded, selected and locked. | Plex will try. Plex will fail. |
| 💾 | **Survives disasters (optional).** Mount your media folder and the chosen cover is saved next to the audiobook as `stevify.jpg` with a `stevify.json` (never touching `cover.jpg`). If the database is lost, the next startup rebuilds it from those files. | Your Steven survives library rebuilds, metadata refreshes and, in theory, the heat death of your NAS. |
| 📦 | **Zero runtime dependencies.** Node 24 runs the TypeScript directly; storage is the built-in `node:sqlite`. | No `node_modules` were harmed. |

## How it works

```mermaid
flowchart LR
    A["🏷️ You add the Plex label<br/><b>Stevify</b>"] --> B["⏸️ Queue<br/>(on hold until you say so)"]
    B -->|Send to Google| C["🤖 Gemini Batch API<br/>half price"]
    C --> D["🃏 2 candidate covers"]
    D --> E{"🧑‍⚖️ You, on the<br/>review page"}
    E -->|Use this| F["🖼️ Uploaded to Plex,<br/>selected and locked"]
    E -->|Reroll with a hint| B
    F --> G["💾 stevify.jpg + stevify.json<br/>saved in the book folder"]
    F --> H(("🛡️ Every 15 min:<br/>is Steven still there?"))
    H -->|Plex changed it| F

    classDef amber fill:#e5a00d,stroke:#1a1405,color:#1a1405
    classDef dark fill:#1c1c1c,stroke:#444,color:#ededed
    class A,E amber
    class B,C,D,F,G,H dark
```

The prompt is surprisingly strict. Gemini gets the cover plus up to 8 reference photos and is told which face to choose, how to handle a back-turned character, to keep every word of the title untouched, and above all to **paint Steven in the cover's own style**. If the result looks like it was pasted on, the prompt has failed and so have we. See [`src/clients/gemini.ts`](src/clients/gemini.ts) if you want to argue with it.

## The review page

<p align="center">
  <img src="docs/img/review.svg" alt="The Stevify review page: a batch progress bar, and A Brief History of Chronomancy with its original cover, two Steven candidates and buttons to use, reroll, upload or skip." width="100%">
</p>

One page, served by the container on port `5318`. It shows:

- **What's in progress**, with live progress bars for books being painted and batches waiting on Google.
- **What's waiting for review**, side by side with the original cover.
- **The queue**, with a hold switch, per-book Skip buttons and the estimated cost of sending it.
- **Reference photos**: upload a few photos of your friend from different angles. A clear face matters more than a flattering one.
- **Inbox**: old Stevified covers with no book attached (yours, or orphans Stevify finds in Plex). Assign each one to its book by searching.
- **Search**: Stevify any audiobook directly, without opening Plex.

<p align="center">
  <img src="docs/img/wall.svg" alt="Two endlessly scrolling rows of Stevified audiobook covers." width="100%">
  <br>
  <sub>This could be your Plex library.</sub>
</p>

## Getting started

### You'll need

- **Plex** with an audiobook library that uses the [Audnexus](https://github.com/djdembeck/Audnexus.bundle) agent, plus your Plex URL and [Plex token](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/). Stevify finds those libraries on its own.
- **Docker** on any host that can reach Plex (`linux/amd64` and `linux/arm64`). Built for Unraid, happy anywhere.
- **A Gemini API key** with billing turned on, from [Google AI Studio](https://aistudio.google.com/). Image generation isn't on the free tier.
- **Photos of a willing friend.** See the box above. Seriously.

### Unraid (Community Applications)

<a href="https://ca.unraid.net/apps?q=stevify"><img alt="Install via Unraid Community Applications" src="https://img.shields.io/badge/Install%20on%20Unraid-Community%20Applications-e5a00d?style=for-the-badge&labelColor=1c1c1c"></a>

1. Open [Stevify on Unraid Community Applications](https://ca.unraid.net/apps?q=stevify) (or search **Stevify** in your Unraid **Apps** tab) and click **Install**.
2. Paste your `GEMINI_API_KEY`, `PLEX_URL`, and `PLEX_TOKEN` (and optionally change `SUBJECT_NAME` to your friend's name).
3. Click **Apply** and open the WebUI on port `5318`.

### Quick start (Docker Compose)

No need to clone the repo. Create a folder with `docker-compose.yml` and `.env`:

```yaml
# docker-compose.yml
services:
  stevify:
    image: ghcr.io/anthonynichols/stevify:latest
    container_name: stevify
    restart: unless-stopped
    ports:
      - "5318:5318"
    env_file:
      - .env
    volumes:
      - ./data:/data
```

```env
# .env
GEMINI_API_KEY=your-gemini-api-key
PLEX_URL=http://192.168.1.10:32400
PLEX_TOKEN=your-plex-token
```

```sh
docker compose up -d
```

Or as a one-liner with `docker run`:

```sh
docker run -d --name stevify --restart unless-stopped \
  -p 5318:5318 \
  -e GEMINI_API_KEY=your-gemini-api-key \
  -e PLEX_URL=http://192.168.1.10:32400 \
  -e PLEX_TOKEN=your-plex-token \
  -v ./data:/data \
  ghcr.io/anthonynichols/stevify:latest
```

### Optional add-ons (turn on anytime)

You don't need either of these to get started, and you can add them later just by updating your volume mounts and restarting the container:

- **Folder backups & disaster recovery:** Mount your media folder at the **exact same path Plex uses** (for example `- /path/to/media:/media`). Stevify will save `stevify.<ext>` + `stevify.json` next to each audiobook (never touching `cover.*`) and automatically backfill every previously chosen cover on the next cycle.
- **Auto-rotating Plex token (skip `PLEX_TOKEN`):** Leave `PLEX_TOKEN` unset and mount Plex's data directory read-only (`- "/path/to/Plex Media Server:/plex:ro"`). Stevify reads `PlexOnlineToken` live from `Preferences.xml` (never stored) and picks up token rotations automatically.

<details>
<summary><b>Build from source or SSH deploy (<code>deploy/deploy.sh</code>)</b></summary>

Clone and build locally:

```sh
git clone https://github.com/anthonynichols/stevify && cd stevify
cp .env.example .env                  # fill in GEMINI_API_KEY, PLEX_URL, PLEX_TOKEN
docker build -t stevify .
docker run -d --name stevify --restart unless-stopped -p 5318:5318 --env-file .env -v ./data:/data stevify
```

Or deploy to a remote Docker host over SSH using `deploy/deploy.sh`:

```sh
cp deploy/deploy.env.example deploy/deploy.env
ssh my-server 'umask 077; echo GEMINI_API_KEY=... > /srv/stevify/stevify.env'
./deploy/deploy.sh                    # or WAIT_SAFE=1 ./deploy/deploy.sh to avoid interrupting a paid call
```

</details>

### Then

1. Open `http://<server>:5318` and upload a few reference photos.
2. In Plex, add the label **`Stevify`** to an audiobook. (Or search for it on the page and click **Stevify**.)
3. Press **Send to Google**.
4. Wait a few minutes. Pick a winner. Show your friends. Regret nothing.

> [!TIP]
> After Stevify removes the label, Plex shows a small lock on the Labels field. That's Plex noting that the labels were edited by something other than its agent. It's harmless, and you can add the label again whenever you want.

## Configuration

Set these as environment variables on the container (for example in `.env` or Unraid's container template).

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | — | Required for anything new. Without it, existing covers are still enforced. |
| `GEMINI_MODEL` | `gemini-3.1-flash-image` | The image model. `gemini-3-pro-image` is prettier and costs about twice as much per image. |
| `BATCH` | `1` | Send queued books through the Batch API (half price). `0` generates them one by one, at full price. |
| `CANDIDATES` | `2` | Covers per book in a batch. |
| `RUSH_CANDIDATES` | `1` | Covers per book for **Reroll now**, which skips the batch and pays full price. |
| `MAX_REFS` | `8` | How many reference photos go along with each request. |
| `SUBJECT_NAME` | `Steven` | Who's going on the covers. Used in the prompt. |
| `STEVIFY_LABEL` | `stevify` | The Plex label to watch for. Not case-sensitive. |
| `INTERVAL_MINUTES` | `15` | How often to check Plex for labels and repair covers. |
| `CONCURRENCY` | `8` | Parallel worker limit for Plex enforcement and batch uploads. |
| `PLEX_URL` | `http://127.0.0.1:32400` | Where Plex is, from inside the container. |
| `PLEX_TOKEN` | — | Your Plex authentication token. Leave unset to read `Preferences.xml` live from `PLEX_DIR`. |
| `PLEX_DIR` | `/plex` | Optional. Plex's data folder (mounted `:ro`), used when `PLEX_TOKEN` is unset. |
| `DATA_DIR` | `/data` | Database, every generated cover, reference photos and inbox. |
| `PORT` | `5318` | The review page. |

## What it costs

Measured on real batches. One cover is a 1K-pixel square.

| Setup | Per cover | Per book (2 covers) | Verdict |
|---|---|---|---|
| **Flash, batched** (default) | ≈ 3.4¢ | ≈ 7¢ | The sweet spot. |
| Flash, immediate | ≈ 6.7¢ | — | Fine for a single reroll. |
| Pro, immediate | ≈ 13.4¢ | — | Lovely. Expensive. |
| Flash-Lite, batched | ≈ 1.8¢ | ≈ 3.6¢ | Technically a cover. Not recommended. |

These are Stevify's own estimates from the token counts Google reports. Google's invoice is the final word, so check your usage in AI Studio.

## Where things live

| What | Where |
|---|---|
| Reference photos | `$DATA_DIR/reference/` (or upload them on the page) |
| Old covers to assign by hand | `$DATA_DIR/inbox/` |
| Every cover ever made, plus the database | `$DATA_DIR/covers/`, `$DATA_DIR/stevify.db` |
| The chosen cover, per book (when media is mounted) | `<book folder>/stevify.<ext>` + `stevify.json` |

Folder copies are optional — mount your media folder anytime to enable them (and backfill existing covers). They are written only when a cover is chosen, backfilled, or repaired, so the 15-minute check doesn't keep waking your array disks.

## FAQ

**Does it have to be Steven?**
No. Set `SUBJECT_NAME` and upload someone else's photos. The project will still be called Stevify. That part isn't negotiable.

**Does Steven know?**
That's between you and Steven.

**Why audiobooks?**
Because Audnexus gives every audiobook a reliable ID, which makes the cover enforcement possible — and because staring at your friend's face for 30 hours of narration hits different.

**Will it do movies? TV? Music?**
Not today. Pull requests are welcome, and someone should probably check on you.

**Is this a responsible use of frontier AI?**
Next question.

**One of the covers is genuinely upsetting.**
Click **Reroll**, add a hint, and pretend it never happened. Every cover is kept in `$DATA_DIR/covers/` anyway, in case you need it for blackmail.

## Development

```sh
npm install          # only TypeScript and Node's types; zero runtime dependencies
npm run typecheck
npm test
DATA_DIR=./data PLEX_URL=http://plex:32400 PLEX_TOKEN=... GEMINI_API_KEY=... npm start
```

```text
src/
├── index.ts              entrypoint, scheduling and graceful shutdown
├── config.ts             validated environment configuration
├── lib/util.ts           concurrency pool, atomic writes, image sniffing, logger
├── db/store.ts           node:sqlite store with cached statements, indexes and transactions
├── clients/
│   ├── plex.ts           Plex API client (live mtime-cached token, search, posters, locks)
│   └── gemini.ts         prompt, pricing, retries, resumable uploads and streaming Batch API
├── core/
│   ├── pipeline.ts       discover → enforce → generate → recover → bootstrap
│   └── batches.ts        batch submission (with ref caching), collection and hold queue
└── web/
    ├── server.ts         JSON API, ETag/304 caching, immutable cover serving and /healthz
    ├── index.html        review page markup (no build step)
    ├── styles.css        dark theme and cover animations
    └── app.js            keyed DOM morphing and idle-safe live progress
```

---

<p align="center">
  <sub>MIT Licensed (<a href="LICENSE">LICENSE</a>) · <a href="CONTRIBUTING.md">Contributing</a> · <a href="SECURITY.md">Security</a> · <a href="https://forums.unraid.net/topic/201676-support-stevify-put-your-friends-face-on-every-plex-audiobook-cover/">Unraid Support</a><br>
  Not affiliated with Plex, Google, Audnexus or any Steven.<br>
  Cover art belongs to its authors, artists and publishers, and is shown here, lovingly defaced, as examples.<br>
  Built with questionable judgment and an unreasonable amount of care.</sub>
</p>
