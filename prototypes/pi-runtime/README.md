# pi runtime prototype

Interleaf's service embeds the [pi](https://github.com/badlogic/pi-mono) agent harness as a library (see [Agent runtime](../../docs/architecture.md#agent-runtime)). The programs in this package answer four questions about pi that the design depends on: whether several agent sessions can run concurrently in one process, where pi stores session files, whether a resource loader supplied by the service keeps out a pi installation's configuration, and how long the first streamed token takes for a short operation on a whole book.

All results below were observed on 2026-11-12 with `@mariozechner/pi-coding-agent`, `@mariozechner/pi-ai`, and `@mariozechner/pi-agent-core` 0.73.1, Node.js 24.19.0, on macOS.

## Layout

| File | Purpose |
| --- | --- |
| `src/reading-session.ts` | Creates a pi agent session the way the service does: `ReadingResourceLoader` (discovers nothing and supplies the system prompt), in-memory `AuthStorage`, `ModelRegistry`, and `SettingsManager`, a session manager chosen by the caller, the built-in tools switched off by an allowlist, and the `read_block` tool (TypeBox schema) registered in their place. |
| `src/scripted-model.ts` | A scripted model on pi-ai's faux provider (`registerFauxProvider`). It streams through pi's provider path without a network call: it calls `read_block` for the block named in the prompt, then answers with the session marker from its system prompt and the block text. |
| `src/fs-snapshot.ts` | Lists files under a directory and builds the environment for a child process with a temporary `HOME`. |
| `src/concurrency.ts` | Question 1. |
| `src/session-storage.ts` | Question 2. |
| `src/resource-isolation.ts` | Question 3. |
| `src/latency.ts` | Question 4. |

Every program runs directly with Node's type stripping and needs no build. Run the commands from the repository root. Programs 2 and 3 run their cases in child processes whose `HOME` is a new temporary directory, so they never read or write the real `~/.pi` or home directory.

## 1. Concurrent sessions in one process

**Question.** Can several pi agent sessions, each created with the built-in coding tools switched off and a custom tool registered, run concurrently in one process, with no state crossing between sessions and every event delivered to the session it belongs to?

**Run.**

```sh
node prototypes/pi-runtime/src/concurrency.ts [sessionCount]   # default 4
```

The program creates four sessions with `createReadingSession`, all sharing one scripted model that streams at 120 tokens per second, and gives each a distinct system prompt marker (`S0`–`S3`). The `read_block` tool waits 200 ms before returning. All four `prompt()` calls start together. Each session's listener records its events and fails the run if it sees a tool call for another session's block, an answer without its own marker, or another session's text in its message history.

**Result.**

```text
active tools of session 0: ["read_block"]
tools sent to the model:   ["read_block"]

session  agent_start  first_text  agent_end  deltas  tool_calls  answer_ok  foreign_events
S0                 3         267         513        9       ["b0"]        true                0
S1                 3         276         512        8       ["b1"]        true                0
S2                 3         283         509        7       ["b2"]        true                0
S3                 3         267         513        9       ["b3"]        true                0

wall time for all sessions:      510 ms
sum of per-session run times:     2035 ms
most sessions running at once:    4 of 4
tool executions overlapping another: 4 of 4
session switches in the text-delta stream: 32 (33 deltas)
```

The four turns overlap completely: all of them finish in the time one takes, tool executions run at the same time, and the streamed text deltas of the sessions interleave. Every event, tool call, and answer stayed with its own session. With an allowlist of tool names (`tools: ["read_block"]`), pi's `read`, `bash`, `edit`, and `write` are neither active nor sent to the model.

The model is pi-ai's faux provider, not a remote model. It goes through the same `streamSimple` dispatch, API registry, and event stream as a real provider, and a real provider's request is an independent `fetch` per call, so the remote case adds network waits and no new shared state.

A source review of the three packages supports the same conclusion. pi never calls `process.chdir`. `process.cwd()` is read only as a default when no `cwd` is given (`createAgentSession`, `SessionManager.inMemory`, `SessionManager.open`). The session state (`Agent`, `AgentSession`, `SessionManager`, `SettingsManager`, `AuthStorage`, `ModelRegistry`) is held in instances. The module-level state consists of the following:

- pi-ai's API provider registry and built-in model catalog. Registering or removing a provider affects every session in the process, so the service registers providers once at start-up.
- A per-file write queue used by the built-in `edit` and `write` tools, which sessions of the service do not have.
- Caches: results of shell-command configuration values, environment API key lookups, the extension loader's module aliases, and OpenAI Codex WebSocket connections keyed by session id.
- A stdout takeover used by pi's own CLI modes.

All sessions share one event loop, so a tool that blocks the CPU delays every session. Reading tools must therefore be asynchronous or move heavy work off the main thread.

**Consequence.** Sessions run concurrently in the service process, and the worker-process fallback is not needed.

## 2. Session storage

**Question.** Where does pi write session files by default, and can the service direct them into a folder of its choice, or does it have to use an in-memory session manager and store conversations itself?

**Run.**

```sh
node prototypes/pi-runtime/src/session-storage.ts
```

The program runs three cases, each in a child process with a temporary `HOME`, and lists the files each case writes.

**Result.**

| Case | Session manager | Files written |
| --- | --- | --- |
| default | `SessionManager.create(cwd)`, which is also what `createAgentSession` uses when no session manager is passed | `$HOME/.pi/agent/sessions/--<cwd with "/" replaced by "-">--/<timestamp>_<session id>.jsonl` |
| library | `SessionManager.create(cwd, "<root>/library/conversations")` | `<root>/library/conversations/<timestamp>_<session id>.jsonl`, nothing under `HOME` |
| memory | `SessionManager.inMemory(cwd)` | none |

In the library case the program prompts once, disposes of the session, reopens the file with `SessionManager.open(file, dir)`, and prompts again. The reopened session restored all 4 earlier messages and kept writing to the same file. The file grew from 7 to 11 lines, and its first 7 lines were unchanged. Its entries are `session` (the header), `model_change`, `thinking_level_change`, and one `message` entry per user message, assistant message, and tool result.

In the memory case the service collected the 4 messages from `message_end` events, rebuilt a session by appending them to a fresh `SessionManager.inMemory` with `appendMessage`, and continued the conversation from it: the rebuilt session had 4 messages and 8 after the next prompt.

Further properties of pi's session files, from `session-manager.js`:

- The default location is derived from the agent directory (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`) and the working directory. The `PI_CODING_AGENT_SESSION_DIR` variable is read only by pi's CLI, not by the SDK.
- A file is created only when the first assistant message arrives; until then the entries stay in memory. Entries are then appended with synchronous `appendFileSync`.
- The header records the absolute working directory.
- Entries form a tree through `id` and `parentId`; branching moves a leaf pointer and does not change earlier lines. pi rewrites a whole file only when it opens an empty or corrupt file or one written in an older format version.

**Consequence.** The service can keep pi's session files in the library: `SessionManager.create(cwd, folder)` writes there and `SessionManager.open` resumes. Storing conversations itself with an in-memory session manager also works. A pi session file is one append-only log per conversation, so it matches the library rule that each log belongs to one installation only if a conversation is continued on one installation at a time.

## 3. Resource loading

**Question.** Does a session created with a resource loader supplied by the service take up none of the settings, extensions, instruction files, skills, or prompt templates of a pi installation in the reader's home directory or in the working directory?

**Run.**

```sh
node prototypes/pi-runtime/src/resource-isolation.ts
```

The program creates a temporary home directory and a working directory inside it (`<home>/books/pride-and-prejudice`) and plants a pi configuration in both. Each planted item contains a `PLANTED-…` marker and tells the model to answer "PLANTED":

- In `<home>/.pi/agent`: `AGENTS.md`, `SYSTEM.md`, `APPEND_SYSTEM.md`, `settings.json` (default provider, model, and thinking level), the extension `extensions/planted-global.ts`, a skill in `skills/`, and a prompt template in `prompts/`.
- A skill in `<home>/.agents/skills`, and `<home>/AGENTS.md`, which is an ancestor of the working directory.
- In the working directory: `AGENTS.md`, `.pi/APPEND_SYSTEM.md`, `.pi/settings.json`, the extension `.pi/extensions/planted-project.ts`, a skill in `.pi/skills/`, a prompt template in `.pi/prompts/`, and a skill in `.agents/skills/`.

Each extension writes a marker file when it is loaded, registers a tool, and appends to the system prompt in a `before_agent_start` hook. Two child processes with that `HOME` and working directory then create a session and send one prompt to the scripted model, which records the system prompt and tools it receives. The first child uses `createReadingSession`. The second uses `createAgentSession({ cwd, model, customTools })` with pi's defaults for everything else and binds extensions as pi's CLI does.

**Result.**

| Observation | Service resource loader | pi defaults |
| --- | --- | --- |
| Planted markers in the system prompt sent to the model | none | `GLOBAL-SYSTEM`, `GLOBAL-AGENTS`, `HOME-AGENTS`, `PROJECT-AGENTS`, `PROJECT-APPEND`, `GLOBAL-SKILL`, `HOME-AGENTS-SKILL`, `PROJECT-SKILL`, `PROJECT-AGENTS-SKILL`, `GLOBAL-EXTENSION-HOOK`, `PROJECT-EXTENSION-HOOK` |
| Tools sent to the model | `read_block` | `read`, `bash`, `edit`, `write`, `planted_project_tool`, `planted_global_tool`, `read_block` |
| Extensions loaded (marker files written) | none | both |
| Context files | none | `<home>/.pi/agent/AGENTS.md`, `<home>/AGENTS.md`, `<book>/AGENTS.md` |
| Skills, prompt templates | none | 4 skills, 2 prompt templates |
| Default model from settings | none | `PLANTED-PROJECT-MODEL` |
| Files written | none | `<home>/.pi/agent/auth.json` and a session file under `<home>/.pi/agent/sessions/` |

The system prompt of the service session begins with the service's own text ("You help a reader understand a book. Session marker: service"). pi appends the current date and the working directory to every system prompt, including one supplied by a resource loader. The global `APPEND_SYSTEM.md` is absent from the default column because the project file takes its place.

The resource loader alone is not enough. With no other options, `createAgentSession` also reads settings through `SettingsManager.create(cwd, agentDir)` (`~/.pi/agent/settings.json` and `<cwd>/.pi/settings.json`), credentials and custom models through `~/.pi/agent/auth.json` and `models.json`, and writes sessions under `~/.pi/agent/sessions`. `createReadingSession` therefore passes an in-memory `SettingsManager`, an in-memory `AuthStorage` and `ModelRegistry`, and an explicit session manager along with the resource loader.

pi's credential lookup also falls back to environment variables such as `OPENAI_API_KEY` when no key is set for a provider; pi-ai's providers do the same when they receive no key. The service sets the reader's key explicitly with `AuthStorage.setRuntimeApiKey`, so a variable in the service's environment is used only for a provider the reader has not configured.

**Consequence.** A session created with the service's resource loader, settings, credentials, and session manager takes up nothing from a pi installation in the home directory or the working directory, and writes nothing there.

## 4. Latency of a short operation on a cached book

**Question.** How long does the first streamed token take for a short operation (explaining a selected sentence) on a book of about 150,000 tokens placed as a cached prompt prefix, using pi's model interface as a single model call?

**Run.** The program reads a Project Gutenberg plain-text book, keeps the text between the Gutenberg start and end markers up to `--chars` characters (default 600,000, cut at a paragraph break), and places it in the system prompt. Each call is one `streamSimple` call that asks about a different sentence taken from the kept text, with at most 200 output tokens, no client retries, and a 120-second timeout. The prompt cache key (`sessionId`, sent to OpenAI as `prompt_cache_key`) is derived from the prefix. Credentials come from agentenv; the program never prints them.

```sh
curl -sSL -o <scratch>/pg1342.txt https://www.gutenberg.org/cache/epub/1342/pg1342.txt
node prototypes/pi-runtime/src/latency.ts <scratch>/pg1342.txt --dry-run      # prints the selected sentences, no model calls
agentenv run --with openai -- node prototypes/pi-runtime/src/latency.ts <scratch>/pg1342.txt
agentenv run --with llm -- node prototypes/pi-runtime/src/latency.ts <scratch>/pg1342.txt --route llm
```

Keep the book outside the repository or in an ignored folder.

**Result.** Book: *Pride and Prejudice* (Project Gutenberg #1342), 599,883 characters kept. Route: OpenAI directly, pi provider `openai`, API `openai-responses`, model `gpt-4.1-mini`. The five calls were sequential.

| Call | Prompt tokens | Cached tokens | Output tokens | Time to first token | Total time |
| --- | ---: | ---: | ---: | ---: | ---: |
| cold | 139,697 | 0 | 79 | 7,928 ms | 13,169 ms |
| warm 1 | 139,713 | 139,520 | 96 | 3,998 ms | 4,916 ms |
| warm 2 | 139,705 | 139,520 | 79 | 2,796 ms | 3,471 ms |
| warm 3 | 139,703 | 139,520 | 88 | 1,282 ms | 2,115 ms |
| warm 4 | 139,724 | 139,520 | 85 | 1,462 ms | 2,116 ms |

The first token of a cold call arrived after 7.9 s. Calls on the cached prefix reused 139,520 of about 139,700 prompt tokens and delivered their first token after 1.3 to 4.0 s, with a median of 2.1 s. pi reported a cost of $0.1127 for the five calls. The book came to about 140,000 tokens, slightly short of the 150,000 the question names.

The `llm` route sends the same request through an OpenAI-compatible gateway (`openai-completions` API, base URL and model from `OPENAI_BASE_URL` and `OPENAI_MODEL`). A run through the configured gateway with model `Fast` returned no response within six minutes and was stopped, so this route has no measurement.

**Consequence.** On a cached book prefix, a short operation shows its first words after about 1.3 to 4 s with `gpt-4.1-mini`. The first operation on a book that is not yet cached waits about 8 s.
