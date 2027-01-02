# AI Assist

The AI Assist panel is your main interface for writing with AI. You can toggle between **Edit** and **Chat** modes at any time during a session.

For a background draft-and-review cycle that keeps the manuscript unchanged
until you accept the result, see [Writing Loop](./configuration/writing-loop.md).

## Clarifying questions

User-facing agents may ask a concise clarifying question when an unresolved decision would materially change the result. They should not ask about details already present in the request or context, and should use reasonable defaults for minor preferences. Write mode supports bounded questionnaire turns with session validation, expiration, single-use clarification IDs, and cancellation cleanup.

Clarification is distinct from scene approval: clarification resolves an input ambiguity, while approval authorizes drafting or applying an output. It is also distinct from evaluation feedback, which reviews an already-generated candidate.

## Agent Harnesses

If you have a subscription to an agentic coding tool, you can run it directly from Margin instead of using an API endpoint. Supported harnesses: **OpenCode**, **Pi**, **Claude Code**, **Codex**, and **Antigravity**.

- **Setup**: install and authenticate each CLI in your own terminal first — Margin never handles harness credentials. Pick a default in **Settings > Harness**, or override per request with the harness dropdown in the Assist panel (the inline bubble always follows the default).
- **How it works**: your instruction (plus any selected text) is sent to the agent, which runs in your workspace and edits files itself. Its output streams live in the panel as progress — it is never inserted into the document directly. Harness runs skip the endpoint Planner: the agent receives your instruction, any selected or cursor-anchored text, past conversation and recent edits (bounded by Session Memory), and pointers to the workspace index manifests, and works out everything else — including which files to change or create — by itself. The harnesses' standing edit instructions (including the rule that changes land in files, not in the reply) are editable in **Settings > Context** under *Agent Prompts*.
- **No locking**: the editor stays editable while the agent works. Your current content is snapshotted when the run starts; when it finishes, agent changes are three-way merged (paragraph-level) with any edits you made meanwhile. Your newer work is never silently overwritten — if you both touched the same paragraph, your version is kept and you're told about the conflict.

> See [Harnesses](./configuration/harnesses.md) for detection, custom executable paths, and troubleshooting.

## Edit Mode

### Writing evaluation and predictable-pattern diagnostics

When **Evaluate prose after writing** is enabled, Write mode runs deterministic checks, a model review, and predictable-pattern checks on the generated passage. When compatible token log probabilities are returned, the predictable-pattern diagnostic scores sentences, looks for sustained low-perplexity or low-variance stretches, and may identify bounded local token spans using a passage-relative threshold. Short dialogue, idioms, technical statements, fragments, and unsupported isolated signals are excluded or downgraded to reduce false positives. Supported findings trigger an automatic revise-and-recheck loop, capped at three rewrite passes. The first revision is instructed to make the smallest possible change to flagged sentences or spans; unrelated prose should remain unchanged. The final revised passage is shown in Assist for you to insert into the manuscript; the original draft is retained in the log. This is not a gate: a draft is still returned if evaluation fails or findings remain after the limit.

The predictable-pattern diagnostic is not AI-authorship detection, plagiarism detection, or a literary-quality score. It is only an editorial signal about patterns that may be worth inspecting. The local-span signal uses selected-token surprise; it is not a complete entropy calculation unless the endpoint supplies top-token alternatives. True perplexity requires token log-probabilities from a compatible endpoint; when those are unavailable, Margin reports that no perplexity score was calculated rather than inferring one. Optional top-token distribution metrics are reported only when the endpoint supplies those alternatives.

After an automatic revision, Margin never reuses the original draft's token scores as if they belonged to the revision. If the configured endpoint supports an OpenAI-compatible completion scoring request, Margin attempts a fresh score; otherwise the revised diagnostic explicitly reports scoring as unavailable while continuing with text-based checks.

Use Edit mode when you want the AI to modify or add content. The behavior depends on whether you have text selected or just a cursor placed.

### Replace (with text selected)

1. **Highlight** the text you want to change.
2. A **Writing Bubble Menu** appears as two pills: formatting (paragraph/heading levels, bold/italic/underline, link) and AI actions (**Cue**, **Rewrite**, **Imagine**).
3. Click **Rewrite** to open an inline instruction input (expand it for a larger area, press Escape to cancel). **Cue** hands the selection to the assistant panel as context; **Imagine** turns the selection into an image prompt.
4. Type your instruction (e.g., "Make this more dramatic", "Shorten to two sentences") and press Enter.
5. The AI rewrites only the selected portion -- surrounding text stays untouched. The inline bubble always follows your harness choice from the assistant panel.

**How replacement works:**

The backend finds which paragraph contains your selection and extracts context:

- **Full paragraph selection**: If you select an entire paragraph, the backend sends the paragraph above, your target, and the paragraph below as a three-paragraph window.
- **Sub-paragraph selection**: If you select a sentence or phrase within a paragraph, the backend extracts the surrounding text *within that same paragraph* as before/after context. This allows the Writer to match rhythm and tone of the surrounding sentences.

The Writer agent receives this context plus your instruction and generates new text. The generated text then replaces your selected content directly -- the frontend deletes the selection and inserts the AI output in its place.

The Writer is instructed to return either a short snippet (if you asked to tweak a specific phrase) or a full rewrite (if you asked to rewrite the entire paragraph). Either way, only your selection is replaced -- nothing else in the document is touched.

### Insert (with cursor only)

1. **Place your cursor** where you want new content to appear.
2. Open the AI Assist panel and switch to **Edit Document**.
3. Type your instruction (e.g., "Write a paragraph about the castle's architecture").
4. Press Enter.
5. The AI generates new content and inserts it at your cursor position.

**How insertion works:**

The backend identifies the paragraph containing your cursor and sends the same three-paragraph window (above, target, below) as context. The AI generates fresh content that gets inserted at the cursor -- nothing is replaced, no text is deleted.

## Write Mode and Evaluation

Use **Write** mode when you want a multi-stage agent pipeline to draft story prose. After the clarification step (when needed), separate specialists plan the scene, review character and physical-detail constraints, shape dialogue, check plot continuity, and draft the prose. The stages pass labeled notes forward; only the prose stage produces the manuscript candidate. The pipeline has no workspace-writing tools, and the result remains in Assist for you to review or insert.

**Evaluate prose after writing** is enabled by default and can be switched off in the mode/model dropdown. When enabled, Margin runs narrow deterministic checks (including empty output, wrapper text, output size, and long exact echoes of adjacent paragraphs) and asks the configured endpoint for an advisory review of instruction/plan adherence, continuity, character consistency, plan coverage, POV/tense/voice, and prose clarity. The evaluator receives the request, plan, scoped story context, and draft; it cannot edit files or rewrite the prose.

The report is expandable and is also retained with the session log. Deterministic check results and model judgments are labeled separately. Model scores are editorial estimates, not objective measures of literary quality; warnings do not block, reject, or silently change the draft. Revision safeguards reject empty output, wrapper text, excessive expansion, unchanged output, and some broad changes outside the flagged region. If the evaluator is unavailable or returns an invalid report, the generated prose is still available. Write mode currently evaluates the final draft directly; the separate post-processing pipeline does not run as part of this multi-stage Write flow.

## Chat Mode

Use Chat mode for brainstorming, asking questions, or discussing your content with the AI.

- The AI has access to your full **conversation history** within the session.
- If you have text selected when you send a message, the AI can see what you've highlighted. If no text is selected, the AI sees the paragraph your cursor is on.
- Prior **edit history** (RECENT_EDITS) is carried into chat context, so the AI is aware of what's been previously planned or edited.
- The AI also receives the full **active document** as context.
- Chat mode **does not modify your document** -- it only responds conversationally.
- You can switch between Edit and Chat modes freely without losing session context.

## Scene Planner

The **Plan next scene** button in the Assist panel header (the compass icon) opens a large, interactive planning dialog. Unlike Edit mode, the Scene Planner never changes your manuscript — it is a multi-turn conversation about what should happen next.

- **What it reads**: the full currently selected file as an attachment, plus its recent tail and the paragraph your cursor is on, any `@`-referenced or pinned files, and the tracked active cast. This grounds the plan in the selected document without sending the whole workspace.
- **What it does**: asks focused questions when your goal is unclear, offers two or three distinct directions with their trade-offs, then converges on a concrete plan with scene goal, POV/setting, beats, conflict, continuity notes, opening direction, ending hook, and 4–7 acceptance criteria for the eventual draft. Plans distinguish established context from proposed choices and surface material author decisions instead of silently resolving them. It asks whether you want a draft and never drafts on its own.
- **Local research**: the planner may search and inspect relevant Markdown files already available in the workspace, including local research notes, using bounded read-only tools. Search supports literal text or regular expressions, optional path/glob filters, line context, and a capped number of matches. Research is local-only: it does not search the web or fetch URLs, and it cannot access hidden files or prompt files. Findings remain reference material rather than automatic canon; source paths and uncertainty should be preserved, and missing information is reported instead of invented.
- **Models**: the picker in the composer lists your configured **endpoints** and installed **agent harnesses**. Endpoint planning uses an AI SDK `ToolLoopAgent` with a bounded, read-only workspace file tool; harness planning resumes the harness session like chat but instructs the agent to read only, never edit. That harness rule is a prompt instruction, not a sandbox. The chosen model is remembered per workspace.
- **Persistence**: the planner session ID and model choice are stored in `localStorage` per workspace. Closing the dialog, switching files, or reloading the app restores the same planning conversation from planner-mode logs. **New plan** starts a fresh thread.
- **Working with the result**: copy a plan, or insert it at your cursor to turn it into notes or a scene skeleton. Planner turns are excluded from the main Chat history and session list.

After a concrete plan, choose **Draft this scene** to explicitly hand it to the separate Scene Drafter agent. The drafter uses the selected endpoint (for harness-based planning, the active endpoint), receives the approved plan, acceptance criteria, and story context, and returns prose in the chat for you to review or insert. It does not choose unresolved alternatives, has no workspace-writing tools, and cannot edit files.

The planner and drafter instructions are editable in **Settings > Context** under *Scene Planner* and *Scene Drafter* (`prompts/scene-planner.md`, `prompts/scene-drafter.md`). You remain in control of what lands on the page.

> See [Prompts](./configuration/prompts.md) for the full prompt list.

## Post-processing

When enabled in **Settings > Post-processing**, Margin can run ordered rewrite passes after endpoint Edit/Chat output or after a harness changes the active file. Each pass receives the upstream system instructions and your original request along with the previous pass's text. Those instructions take precedence over a pass's editing goal, and passes are directed to make only small, voice-preserving changes. Passes can use their own endpoint and context options, and fail independently — a bad pass keeps the previous text. The five starter passes ship disabled. This pipeline is separate from Write-mode predictable-pattern evaluation and targeted revision; enabling a post-processing pass does not add logprob analysis to Write mode.

Endpoint Edit output still goes through the normal accept/reject review unless you turn **Review before applying** off. Harness output always keeps its three-way paragraph merge review, and only changed hunks in the active file are post-processed.

> See [Post-processing](./configuration/post-processing.md) for passes, context options, review behavior, and cost limits.

## Context Window

In Edit mode, the AI receives surrounding context to help it match tone and style:

- **Full paragraph selection**: A three-paragraph window (paragraph above, target paragraph, paragraph below).
- **Sub-paragraph selection**: The text before and after your selection *within the same paragraph*, plus the full paragraphs above and below if available.

This keeps token usage low and focused, which is especially important for smaller local models. The Writer agent is instructed to never echo or reproduce the surrounding paragraphs -- only to produce new text for the target.

## How Context Works

The AI Assist panel uses different context strategies depending on the mode:

### Input Bar Context

The `@filename` chips and selection tag in the input area tell Margin which documents to attach. Referenced documents are read and sent with the request, and Margin follows `@mentions` inside those documents too: referencing a chapter also pulls in the characters, locations, or lore it references, recursively. Cycles and repeated references are deduped by path, and non-markdown, hidden, and `prompts/` files are never followed automatically.

File content is resolved independently by each agent; the chips remain a user reference visible in history logs.

### Edit Mode (Planner + Writer)

The **Planner** scans available workspace manifests and document structure to determine which context files are relevant. It receives the document outline (optional), selected or cursor-anchored text, and prior edit history.

The **Writer** is stateless -- each edit request is processed independently. It receives only the three-paragraph window around your cursor plus the files resolved by the Planner.

### Bubble Menu Rewrite (skip Planner)

The Writing Bubble Menu's **Rewrite** button provides a faster path for direct rewrites. It bypasses the Planner entirely and sends your instruction directly to the Writer with only the paragraph context. Use this for quick, focused edits when you don't need workspace context (character files, style guides, etc.).

Both panel edits and inline Rewrite use the same Writer template (`prompts/simple-writer.md`) — there is no separate inline prompt to maintain. Edit that file to change rewrite behavior everywhere at once.

### Chat Mode

The **Chat** agent receives the full active document, any selected text or cursor-anchored paragraph, and prior edit history (RECENT_EDITS) from the session. It maintains its own conversation history using only chat-mode logs.

### User Preferences

For persistent style rules (spelling, voice, paragraph length), edit the agent prompts in **Settings > Context** — see [Prompts](./configuration/prompts.md). The Planner intentionally receives instruction-neutral context, keeping its file selection unbiased.

## Reasoning & Thinking

Some AI models produce internal reasoning (or "thinking") before generating their final response. When this happens, the reasoning text appears in a collapsible **Thought Process** dropdown above the response.

### During Streaming

While the model is generating, the reasoning text streams in live and the dropdown opens automatically. You can close it to focus on the final output as it arrives.

### In History

Past AI responses that included reasoning show a collapsed **Thought Process** button. Click it to review the model's reasoning after the fact.

### How to Control It

You can configure the thinking behavior per endpoint in **Settings > Endpoints**:

- **Thinking Model toggle**: Turn reasoning on or off for a specific endpoint. When off, the model's output passes through unmodified.
- **Custom Thinking Tags**: Some models use non-standard reasoning tags. You can add custom `(open, close)` tag pairs so the system can strip them from the output you see.
- **Show thinking by default**: Set whether the Thought Process dropdown opens automatically for new responses.

> See [Endpoints > Reasoning Settings](./configuration/endpoints.md#reasoning-settings) for full configuration details.

## Debugging & Telemetry

Each AI request and response is logged locally. Click the **telemetry / book icon** in the AI Assist panel to open the inspector, which shows:

- The last API request (your full input)
- The complete system prompt sent to the AI
- The AI's raw output response
- Session context and remaining context window
- Total conversation history for the session

Use this to understand why the AI responded a certain way, debug quality issues, or inspect what prompts were used.

> See [Debugging](./debugging.md) for more details on logs, prompt templates, and local telemetry.
