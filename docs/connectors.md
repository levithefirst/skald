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
| Pinecone | `pinecone` | `SKALD_GW_PINECONE` | `POST /embed` (hosted inference, `multilingual-e5-large`), `POST /indexes/<index>/vectors/upsert`, `POST /indexes/<index>/query`, `POST /indexes/<index>/vectors/delete` (the gateway resolves the index host with your key) |
| Box | `box` | `SKALD_GW_BOX` | `POST /2.0/folders`, `GET /2.0/folders/<id>/items`, `POST /api/2.0/files/content` (multipart upload; Skald falls back to `/2.0/files/content`) |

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
| Box | files stay in `data/chapters/`; UI shows "Box not connected, saved on the Sprite" |
