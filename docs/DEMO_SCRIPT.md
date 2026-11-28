# Skald demo script (≤ 90 s)

Setup: `npm run seed`, then the service runs with `DEMO_MODE=1`. Phone in portrait, volume up, the Box folder open in a laptop tab, and the Uncle Tunde heirloom tag printed and taped to an old photo. Let the Sprite sleep for a few minutes first.

| Time | Scene | On screen / said |
|---|---|---|
| 0–8 s | **Hook.** Close-up of a grandmother's hands holding a phone. | Caption: *"Every family has stories nobody wrote down."* |
| 8–20 s | **Memory.** Open Skald. The first screen is already Grandma Ada, and Skald speaks. | Skald: *"Last week you mentioned Uncle Tunde's boat. What happened to the boat in the end?"* Point at the *Remembering* line: Pinecone recalled last week's session. |
| 20–35 s | **Push to talk.** She holds the big button and answers. | *"In the end a storm in 1967 broke it against the jetty. Uncle Tunde cried, then he sold the wood and bought my first sewing machine."* The transcript appears and the last *Story gaps* tick fills. |
| 35–48 s | **Chapter.** The story is complete, so Skald writes the chapter on its own. | Toast: *"That story feels complete. Writing the chapter…"* The card shows **Filed in Box ✓** and a QR. Cut to the Box tab: `Skald – Family Storybook / Grandma Ada / Chapter 02 – Uncle Tunde's boat` with sub-folders for the listen link, the quote and the clip count (the Box connector allows folders, not file uploads). |
| 48–62 s | **Recipe mode.** Tap *Tell me a recipe*. | Skald: *"…How many scotch bonnets do you use, and how much stock?"* She answers. The quantities gap ticks and the recipe card is filed in Box under `Recipes/`. |
| 62–80 s | **QR wake.** Someone else's phone scans the tag on the photo. | The listen page opens with *"Skald's Sprite woke up in N ms to play this."* Tap play: **her own recorded voice** tells the boat story while the chapter text scrolls. |
| 80–90 s | **Close.** Logo. | *"Skald. Her stories, in her voice, kept forever. Runs on a Fly Sprite that sleeps for free and wakes when you scan."* |

Narration notes:
- Say once that no API key lives on the Sprite: Deepgram, Ollama Cloud, Pinecone and Box all go through Sprites connectors.
- If seeded clips are TTS, the UI shows the *demo voice* badge. Record the real answer in scene 3 so that the QR scene plays a genuine recording.
