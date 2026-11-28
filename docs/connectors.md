# Sprites connectors used by Skald

Skald never holds an API key. Every external call goes through the Sprites
connector gateway, which runs outside the Sprite and injects the stored
credential. Inside a Sprite the gateway identifies the caller from Fly.io's
request signature, so **no `Authorization` header and no token** is sent by the
app (calls from anywhere other than a running Sprite get `401`).

Sources: <https://fly.io/connectors/>, <https://fly.io/sprites/ecosystem/>,
<https://docs.fly.io/sprites/concepts/connectors.md> (checked 27 Nov 2026).

## Gateway URL format

```
https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<upstream path>
```

The path after the connection id is forwarded to the provider with the
credential attached. Discover your exact base URLs from inside the Sprite:

```bash
curl -s https://api.sprites.dev/v1/gateway/list
```

It returns each connected provider with a `gateway_base_url` and a
`usage_snippet` (and a `setup_url` for providers not yet connected).

## How Skald finds each connector

At start-up `lib/gateway.js` calls `/v1/gateway/list` once and picks the first
connection whose provider key contains the names below. You can pin a base URL
explicitly with an env var (useful if you have several connections). These env
vars hold URLs, not secrets.

| Service | Match | Override env var | Upstream API Skald calls |
|---|---|---|---|
| Deepgram | `deepgram` | `SKALD_GW_DEEPGRAM` | `POST /v1/listen?model=nova-3&smart_format=true` (STT, body = audio), `POST /v1/speak?model=aura-2-thalia-en` (TTS, JSON `{text}`) |
| Ollama Cloud | `ollama` | `SKALD_GW_OLLAMA` | `POST /api/chat` (`stream:false`, `format:"json"` where structured, `options.num_predict` ≤ 800) |
| Pinecone | `pinecone` | `SKALD_GW_PINECONE` | `POST /embed` (hosted inference, `multilingual-e5-large`), `POST /indexes/skald-mem/vectors/upsert`, `POST /indexes/skald-mem/query`, `POST /indexes/skald-mem/vectors/delete` (header `X-Pinecone-API-Version: 2025-04`) |
| Box | `box` | `SKALD_GW_BOX` | `POST /2.0/folders`, `GET /2.0/folders/<id>/items`; tries `POST /api/2.0/files/content` first and falls back to a folder index when the connector answers 403 |

Known connector limits (from the ecosystem page):

* Deepgram: prerecorded `/v1/listen` and HTTP `/v1/speak` only; bodies ≤ 8 MB; 120 s timeout. Skald's push-to-talk clips are well under that.
* Box: needs `root_readwrite`; uploads ≤ 50 MiB, no chunked uploads.
* Pinecone: use index paths like `/indexes/my-index/query`; the gateway resolves the public index host.
* Ollama Cloud: talks to ollama.com, not a local Ollama server.

## Setup (Fly dashboard)

1. Open the Sprites dashboard → Connectors.
2. Add **Deepgram**, **Ollama Cloud**, **Pinecone** and **Box**, pasting each key there (Box uses OAuth).
3. Set the access policy to name prefix **`skald`** so only Sprites whose name starts with `skald` can use them.
4. Pinecone: create a serverless index named `skald` (dimension **1024**, metric **cosine**) or set `SKALD_PINECONE_INDEX`.
5. From the Sprite run `npm run smoke` to see OK/FAIL per connector.

## What each connector really does (verified live from the Sprite, 28 Nov 2026)

The Sprites gateway only forwards an allow-list of endpoints per provider; anything else returns
`403 {"error":"endpoint is not supported by the <provider> connector"}`.

| Connector | Status | Detail |
|---|---|---|
| Deepgram | **Working** | Nova-3 speech-to-text and Aura-2 text-to-speech. |
| Pinecone | **Working** | Embeddings via hosted inference (`multilingual-e5-large`), memory stored and queried in a per-family namespace. The first index `skald` was created with Pinecone's new *document schema* (writes must use `/namespaces/{ns}/documents/*`, API version 2026-07+), but the connector blocks those endpoints. So Skald uses a second, classic dense index, **`skald-mem`** (1024, cosine, serverless, free plan), created through the connector's `POST /indexes`. Override with `SKALD_PINECONE_INDEX`. A local copy of every memory (`data/memory.json`) is still kept, so recall works if Pinecone is unreachable. |
| Box | **Working, folders only** | The connector allows folder creation and reads but blocks every file-upload endpoint (`/api/2.0/files/content`, `/2.0/files/content`, `upload.box.com` style paths, upload sessions) and web links, folder descriptions and metadata. So the full chapter files (Markdown, HTML, QR, clips) stay on the Sprite, and Box receives the chapter as a folder tree: `Skald – Family Storybook / <Person> / Chapter NN – Title /` with sub-folders named `Listen at <host> - chapter code <id>`, `Quote - <pull quote>` and `N voice clip(s) on the Sprite`. If your Box connector allows uploads, Skald uploads the real files automatically instead (`box.mode` is `files` vs `folders` on the chapter). |
| Ollama Cloud | **Fallback (blocked by billing)** | The connector works and lists cloud models, but every chat call returns `402 Add usage credits or subscribe`; no free cloud model was found (`gpt-oss:20b/120b`, `glm-5.3-flash`, `gemma4:31b`, `deepseek-v4.1-flash`, `minimax-m3.1-flash`, `mimo-v2.6-flash`, `inkling-2-small` all 402; older small models were retired, 410). Skald therefore uses its **built-in deterministic interviewer and chapter writer**, which only quotes what she actually said and marks gaps as `[ask Grandma]`. The UI and `/api/status` label this honestly ("using the simple built-in interviewer"). With credits, the Ollama path (`SKALD_MODEL`, default `gpt-oss:20b`) turns on with no code change. |

## Not verified against a live connector

Provider keys and the exact upstream path prefixes are not published. Skald
matches the key by substring and tries both Box upload path styles. If
`npm run smoke` reports FAIL, compare the `usage_snippet` from
`/v1/gateway/list` with the paths above and set the override env vars.

## Local fallbacks (the demo never dead-ends)

| Connector down | What Skald does |
|---|---|
| Deepgram STT | UI offers "type her answer instead" |
| Deepgram TTS | browser `speechSynthesis` reads the question |
| Ollama | rule-based interviewer and gap-spotter; chapter assembled from her own sentences |
| Pinecone | local vector store in `data/memory.json` (same embeddings or hashed bag-of-words) |
| Box uploads | files stay in `data/chapters/`; Box gets a folder-tree index of the chapter (see above); if Box is unreachable the UI says "saved on the Sprite, retry later" |
