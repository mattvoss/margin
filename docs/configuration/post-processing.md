# Post-processing

Post-processing runs a small pipeline of rewrites **after** the Writer or a harness produces text, but **before** the result reaches you. It is off by default.

Open **Settings > Post-processing** to configure it.

## How it works

A preset contains an ordered list of passes. Each pass:

- receives the previous pass's text plus the upstream system instructions and your original request; these constraints take precedence over a pass's generic editing goal
- can use its own endpoint, prompt, temperature, and token limit
- can disable model thinking per pass, which keeps edits fast on reasoning models
- can optionally receive character context, recent scene turns, pinned reference files, or a document window
- is independent: disabling or reordering one pass never rewrites another pass's prompt

Write-mode prose evaluation is a separate flow. It may use generation log probabilities to identify advisory predictable-pattern spans and run a bounded targeted revision; post-processing passes do not consume those log probabilities and are not automatically added to Write-mode output.

Passes are instructed to preserve the established voice, meaning, events, dialogue intent, POV, tense, and level of detail, and to make only the smallest safe improvement. If a pass fails or returns empty output, Margin keeps the previous text and continues. A failed pass never discards the generation.

## Starter passes

Five passes ship disabled:

| Pass | What it does |
| --- | --- |
| **Grounding** | Makes prose feel rooted in the story's world, rules, tone, and setting. Adds a short beat when action or time jumps abruptly. |
| **Character Behavior Validator** | Fixes dialogue and actions that contradict a character's established voice. Does not polish prose. |
| **Prose Rhythm** | Improves sentence variety, showing over telling, and filler without changing events or dialogue. |
| **Repetition Hammer** | Removes repeated words, phrases, and dialogue beats without adding content. |
| **Fix Slop** | Edits in place to cut filler, fluff, and weak modifiers; replaces sentence fragments with complete sentences; removes "not X but Y", "where it should be", and "less like X, more like Y" framing. Does not continue the passage or add new beats. |

Toggling a pass on includes it. Existing presets receive **Fix Slop** once, disabled, when their stored settings are normalized.

Toggle a pass on to include it. Use the arrow buttons to reorder passes; the list runs top to bottom.

## Where it applies

- **Edit** — panel edits and inline Rewrite/insert results from an endpoint. On by default.
- **Chat** — assistant replies. Off by default so questions are not rewritten.
- **Harness** — only the paragraph hunks the harness changed in the **active file**. Other files are not post-processed in this version. On by default.

Agent harnesses are never used to run passes. Every pass calls the endpoint configured for it, falling back to the active endpoint.

## Review and cost

- **Review before applying** keeps the normal endpoint accept/reject review. Turn it off to insert and save the final text immediately. Harness runs always keep their existing three-way merge review.
- **Minimum characters** skips the pipeline for short outputs (default `60`). Harness runs apply this per changed hunk.
- Each pass must answer within **60 seconds**. A timeout keeps the previous text and reports the failure.
- A harness run processes at most **6 changed hunks** and **20,000 characters** per run. Skipped hunks are reported in the result.
- The settings screen shows the worst-case extra call count. Each enabled pass is one extra call per generation, and a harness run can make up to one call per pass per changed hunk.

## Run a pass manually

Right-click a finished assistant response in the Assist panel and choose **Run post-processing pass**, then pick a pass. This runs that one pass against just that response and replaces the text in the current chat view.

A one-off run:

- lists every pass in the active preset, including passes that are currently turned off — the **off** hint marks those
- ignores the pipeline's master switch, the **Where it applies** toggles, the pass's enabled toggle, and **Minimum characters**
- does not re-run the Writer or create a new log entry; the original `outputs/ai_logs/` record stays untouched, so reloading the history restores the stored text
- sends the block's surrounding paragraphs as the document window when they are available, and omits it otherwise

**Insert at cursor** and **Copy** use the transformed text. If the pass fails or returns nothing, the block is left as it was and the failure is reported.

## Context options

Each pass can opt into:

- **Characters** — the active cast description used by the Writer.
- **Scene history** — the last N turns from this session, capped and trimmed.
- **Pinned refs** — files pinned in **Settings > Context**.
- **Document window** — the paragraph before, the target text, and the paragraph after. Harness passes use the changed hunk as the target.

Prompt text is wrapped as `<text_to_transform>`. The pass should return only the rewritten text; Margin strips a single wrapping Markdown code fence if one appears.

## Thinking

Each pass has a **Disable thinking** toggle, on by default. It asks the endpoint to skip reasoning tokens for that pass, which keeps line edits fast on reasoning models. Turn it off when a pass benefits from deliberation. llama.cpp-style endpoints honor the switch; other OpenAI-compatible servers may ignore it.

## Logs

Every generation records the post-processing summary in the Assist telemetry panel: which passes ran, their status, model, and token usage. Endpoint runs keep the raw pre-post-processing output alongside the final output in `outputs/ai_logs/`; harness runs record per-hunk pass snapshots instead of a whole-file duplicate.
