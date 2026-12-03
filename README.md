<p align="center"><img src="public/logo.png" alt="Skald logo: a rocking chair whose rocker is a sound wave" width="160"></p>

# Skald

**Hand your phone to grandma. Skald interviews her about her life, remembers what she told it last time, asks about the gaps, and files each story as a chapter in a family storybook in Box. Every chapter gets a QR code that wakes a sleeping Sprite and plays her telling it in her own voice.**

Herald watches the door in log-only mode: it only adds an `x-herald-would` header to API responses, and never blocks, charges or changes anything (testnet only).

## Why

- **Stories vanish.** The best ones are told once at a dinner table and never written down.
- **Nobody remembers last week's story.** Family interviews stall because nobody follows up on "and then what happened to the boat?"
- **Recipes die with grandma.** "A handful of this, cook it until it's ready" can't be cooked by anyone else.

![Skald: the interview screen](docs/screenshot.png)

**Try it now, no passcode: <https://skald-b63ei.sprites.app/try>.** It gives you your own throwaway copy of Grandma Ada (her saved answers and memory), rate-limited, never touching a real storybook. Talk or type, watch Skald remember last week's story (the opening line quotes a real Pinecone recall, and the screen says so), then make it a chapter.

**No login needed for any of these:** [`/demo`](https://skald-b63ei.sprites.app/demo) (a recorded session, what runs where, and a button that makes one real call through each connector with timings), [a finished story chapter](https://skald-b63ei.sprites.app/s/bruhwudcm5), and [a recipe card](https://skald-b63ei.sprites.app/s/rtnx2qm3jr). Every chapter has a *Download as ZIP* link (`/s/<id>/export.zip`: markdown, html, QR, her clips), because the Sprites Box connector blocks file uploads. Fonts are the system's own; the pages make no third-party requests.

**Or hear a finished chapter (public listen page):** the demo chapter *Selling akara at Itoku market*, played in a labelled demo voice, is at <https://skald-b63ei.sprites.app/s/bruhwudcm5>. The interview app itself sits behind a family passcode.

## Why it's an agent, not a form

Skald runs a loop on its own computer: it **listens** (speech-to-text), **remembers** (vector memory of every past answer), **decides** what to ask next (it keeps a story map of who/where/when/what/how-it-ended and goes after the biggest gap, or a story from last week), **acts** (speaks the question, files the finished chapter in Box) and **checks its own work** (a checker rejects any name, place or number she never said). It lives on a Sprite because it has to sleep for years on a recipe box and wake when someone scans the tag.

## What it does

1. **Push-to-talk interview.** One big *Hold to talk* button. Her answer goes to Deepgram speech-to-text; Skald's next question is spoken with Deepgram text-to-speech and shown in large type. Every answer's audio clip is saved on the Sprite's disk.
2. **Memory follow-ups.** Every answer is embedded with Pinecone hosted inference and stored in the family's namespace. The next session opens with something like *"Last week you mentioned Uncle Tunde's boat. What happened to the boat in the end?"*
3. **Gap-spotting.** After each answer, an Ollama model updates a JSON story map (who, where, when, what happened, how it ended) and Skald asks about the most interesting missing piece. A *Story gaps* card ticks off as they fill.
4. **Chapters to Box.** When the gaps are filled, or she taps *Make it a chapter*, Skald writes a first-person chapter in her own words. A checker rejects any name, place or number she never said, and unknowns become `[ask Grandma]`. Markdown, a styled HTML page, the QR and her clips are written on the Sprite, and the chapter is filed in Box under `Skald – Family Storybook/<Person>/Chapter NN – <title>`. **Honest note:** the Sprites Box connector blocks file uploads (403), so today Box gets that folder tree with sub-folders holding the listen link, the pull quote and the clip count, not the files themselves. If a connector allows uploads, Skald uploads the real files automatically.
5. **QR wake and play.** Each chapter has a public `/s/<id>` page (random 10-character id) that plays **her original recordings**, never synthesized speech and never a cloned voice. Scanning it wakes the Sprite, and the page tells you what woke it. A printable *heirloom tag* page holds four QR tags to tie to the boat photo or the recipe box.
6. **Recipe mode.** *Tell me a recipe* cross-examines her until the dish can be cooked: exact quantities ("a handful: how big a hand?"), times, heat, how to tell it is done, and the secret. The result is a recipe card uploaded to `Recipes/`.
7. **Family view.** `/family` is a read-only list of chapters and recipes with play buttons. `/` and the API sit behind a family passcode.

## How it uses Sprites

- **Persistent disk.** Storytellers, answers, audio clips, chapters and QR codes live as JSON and files under `data/` on the Sprite, so there is no database to run.
- **Sleeps for free, wakes on the QR scan.** A printed tag can sit on a recipe box for years. When someone scans it, the request wakes the Sprite, the `/s/<id>` page loads, and the page shows a cold-start note with the server's boot time in milliseconds (the Sprite's own resume time is not included). **Measured honestly:** when the Sprite has been idle for a few minutes, the first request takes about 11 seconds (the platform resuming it from its warm state); after that the page answers in under 100 ms. The listen page is plain server-rendered HTML with no framework, so it is fast on a cold start. The interview client retries with *"Skald is waking up…"* for up to about 30 seconds.
- **Connectors, so no key touches the box.** Every external call goes through the Sprites connector gateway (`https://api.sprites.dev/v1/gateway/<provider>/<connection>/…`), which injects the credential. The code, the `.env` and the logs never contain an API key. See [`docs/connectors.md`](docs/connectors.md).

| Connector | Used for |
|---|---|
| **Deepgram** | `POST /v1/listen` for her answers (nova-3) and `POST /v1/speak` for Skald's questions (Aura 2) |
| **Ollama Cloud** | Story maps, gap-spotting, next questions and chapter writing (`SKALD_MODEL`, default `gpt-oss:20b`, at most 800 tokens per call). The free Fly plan's Ollama connector currently answers HTTP 402 (needs credits), so Skald falls back to **Ollama running on the Sprite itself** (`llama3.2:3b`, set `SKALD_LOCAL_MODEL`), and to a deterministic built-in interviewer if that is down too. `npm run smoke` says which one answered. |
| **Pinecone** | Hosted embeddings (`multilingual-e5-large`) and upsert/query in one namespace per family. Embeddings are cached on disk |
| **Box** | Folder tree for each chapter and recipe card (folders only today; see the honest note above) |

If any connector fails, the UI says so plainly and Skald keeps working: you can type her answer, the browser reads the question aloud, a built-in interviewer takes over, memory falls back to a local vector store, and chapters wait on the Sprite with a *Retry Box* button.

## Architecture

```mermaid
flowchart LR
  phone["Grandma's phone<br/>public/index.html + app.js"] -- "hold to talk (audio)" --> server
  qr["Printed QR tag"] -- "scan wakes the Sprite" --> listen["/s/&lt;id&gt; listen page"]
  subgraph sprite["Fly Sprite (sleeps when idle)"]
    server["server.js<br/>plain Node http :8080"]
    listen --> server
    server --> disk[("data/<br/>people · audio · chapters · QR")]
  end
  server -- "Sprites connector gateway<br/>(credentials injected, never in the app)" --> gw{{api.sprites.dev/v1/gateway}}
  gw --> dg["Deepgram<br/>STT + TTS"]
  gw --> ol["Ollama Cloud<br/>story map · questions · chapters"]
  gw --> pc["Pinecone<br/>embed + memory"]
  gw --> box["Box<br/>Family Storybook folder"]
```

## Run it yourself

You need a Fly.io account with Sprites, plus accounts with Deepgram, Ollama Cloud, Pinecone and Box.

1. **Create a Sprite** whose name starts with `skald`:
   ```bash
   sprite create skald-storybook
   sprite console -s skald-storybook   # then, inside the Sprite:
   git clone <your fork of this repo> skald && cd skald
   ```
2. **Add the four connectors** in the Fly dashboard (Sprites → Connectors): Deepgram, Ollama Cloud, Pinecone and Box. Paste each key there (Box uses OAuth). Set each access policy to the name prefix **`skald`**. In Pinecone, create a classic dense serverless index named `skald-mem` with dimension 1024 and the cosine metric (not the new document-schema type, which the connector blocks). Box via the connector is folders-only and Ollama Cloud needs credits; see `docs/connectors.md` for what each connector really does.
3. **Check the connectors** from inside the Sprite:
   ```bash
   npm i && npm run smoke     # prints OK / FAIL per connector, never a secret
   ```
4. **Seed and start:**
   ```bash
   npm run seed               # Grandma Ada: 2 past sessions + 1 finished chapter with a QR
   DEMO_MODE=1 SKALD_PASSCODE=pick-one SKALD_PUBLIC_URL=https://<sprite-url> npm start
   ```
   To keep it running across wakes, register it as a Sprite service and make the URL public so QR scans work:
   ```bash
   sprite-env services create skald --cmd node --args server.js --http-port 8080 \
     --env "SKALD_PASSCODE=pick-one,SKALD_PUBLIC_URL=https://<sprite-url>,DEMO_MODE=1"
   sprite url update --auth public
   ```
   The `/s/` listen pages are public. Everything else asks for the passcode.

Local development works without a Sprite: every connector reports "not set up" and the local fallbacks run the whole demo.

| Command | What it does |
|---|---|
| `npm start` | Serve on port 8080 |
| `npm run seed` | Create Grandma Ada, embed her answers, write one chapter and file it in Box |
| `npm run reset` | Delete `data/` and the Pinecone namespaces (asks first; `--yes` skips the prompt) |
| `npm test` | node:test suite with mocked Deepgram, Ollama, Pinecone and Box |
| `npm run smoke` | Call each connector once and print OK/FAIL |

| Env var (not secrets) | Default | Purpose |
|---|---|---|
| `SKALD_PASSCODE` | unset (open) | Family passcode for `/`, `/family` and the API |
| `SKALD_PUBLIC_URL` | `http://localhost:8080` | Base URL printed into QR codes |
| `DEMO_MODE` | unset | `1` opens Grandma Ada on the first screen |
| `SKALD_MODEL` | `gpt-oss:20b` | Ollama Cloud model |
| `SKALD_VOICE` / `SKALD_DEMO_VOICE` | `aura-2-thalia-en` / `aura-2-hera-en` | Deepgram voices for Skald / seeded demo clips |
| `SKALD_PINECONE_INDEX` | `skald-mem` | Pinecone index name |
| `HERALD_URL` | unset (off) | Herald's door in log-only mode. Set to `https://useherald.vercel.app` (testnet) to add the `x-herald-would` header to `/api/` responses; see `lib/herald.js` |
| `SKALD_DEBUG_TIMING` | unset | `1` logs one `[timing]` line per answer (input, recall, model, save, tts_start in ms) plus background upsert, Ollama load/prompt/eval and HTTP send times. Never logs answers |
| `SKALD_TURN_MODEL_MS` | `4500` | Hard time budget for the interview model per answer; when it is missed, the follow-up is built from her last answer |
| `SKALD_LOCAL_MODEL` / `SKALD_LOCAL_OLLAMA` | `llama3.2:3b` / `http://127.0.0.1:11434` | The Ollama on the Sprite. The model is loaded lazily by the first conversation turn (that turn uses the built-in reply while it loads; `SKALD_LOCAL_WARM=0` turns the background load off), `keep_alive` `5m` so it unloads before the Sprite sleeps, `num_ctx` 1024. `scripts/sprite-services.sh` creates the `ollama` and `skald` services |
| `SKALD_CHAPTER_MODEL_MS` | `9000` | Time budget for the model when writing a chapter; on timeout the chapter is assembled from her own words |
| `SKALD_LOCAL_OLLAMA` / `SKALD_LOCAL_MODEL` | `http://127.0.0.1:11434` / `llama3.2:3b` | Ollama server on the Sprite, used when the cloud connector is out of credits |
| `SKALD_GW_DEEPGRAM` etc. | discovered | Pin a connector's gateway base URL |

### Seed audio

`npm run seed` uses `seed/audio/01…08.(webm|m4a|mp3|wav)` if they exist. These should be real recordings made with the storyteller's consent, in the answer order in `scripts/seed-data.js`. Otherwise it generates the clips with Deepgram text-to-speech. Those are **labelled "demo voice" in the UI**, because they are not grandma. Without Deepgram it uses a placeholder tone.

## Privacy

- **Family passcode** on the interview, the family view and the API. The secret lives in the Sprite env and is never committed. Listen links use random 10-character ids.
- **Real clips only.** The QR page plays only her original recordings. Skald never clones or synthesizes her voice. TTS is used only for Skald's own questions and for clearly labelled demo seed data.
- **No invented facts.** Chapters are checked against her words, and anything unknown becomes `[ask Grandma]`.
- **No keys in the app.** The connector gateway holds the credentials.
- **`npm run reset`** wipes everything on the Sprite and in Pinecone. Box files stay in your Box account to keep or delete.

## Credits

Speech by [Deepgram](https://deepgram.com), language model by [Ollama Cloud](https://ollama.com), memory by [Pinecone](https://www.pinecone.io), storage by [Box](https://www.box.com), local fallback model by [Ollama](https://ollama.com), hosting on [Fly.io Sprites](https://sprites.dev). QR codes by [`qrcode`](https://www.npmjs.com/package/qrcode). Fonts: Fraunces and Atkinson Hyperlegible (Google Fonts). The Grandma Ada stories are fictional demo data.

Built during **Fly.io Hacksgiving, 23–29 Nov 2026**.

## License

[MIT](LICENSE)
