# Developer Manual

> For **people changing openheron code**. To use it, see
> [user-manual.md](user-manual.md); for why it is designed this way, see
> [architecture.md](architecture.md).
>
> The conventions and red lines live in [AGENTS.md](../AGENTS.md) (repository root);
> this document expands on them. **Read AGENTS.md before you start** — the language
> rules and the test-environment rules in there are hard requirements.

> 中文版：[developer-manual_zh.md](developer-manual_zh.md)

## 1. Environment

| | Version |
|---|---|
| Go | 1.27.1+ (as declared in `go.mod`) |
| Node / bun | bun (frontend package management, tests, scripts) |
| Ports | see `.env.test` (repository root, committed) |

```bash
task init          # create .openheron/ — the configuration the server reads (optional: the server writes it too)
task build-go     # backend only (no UI) — fastest while iterating on Go code
task web-dev      # Vite dev server (:5173, proxies /v2 to :8080)
task dev          # air: rebuild and restart the Go binary automatically
task check        # lint + test — run this before committing
```

★ **The server writes the configuration on the first start**: it reads exactly
one config root — `$OPENHERON_CONFIG_ROOT`, else `<openheron-root>/configs` —
and when that root is the defaulted one and holds no `agents/main.md`, it
writes the factory tree before it loads anything. ★ A **named** root is never
written into: `--config-root` and `$OPENHERON_CONFIG_ROOT` mean a directory the
user chose, and an empty one is their decision. The repository ships
`.openheron-example/` (the sample) but not `.openheron/` (the real one: it
holds your own model and API key, so it is git-ignored). ★ **`task init` is the
explicit path**: it takes `--model` / `--provider` / `--base-url`, and it writes only
the files that are missing and keeps the ones already there, so running it
twice changes nothing. ★ The **key** is not one of those files: it comes from
`LLM_<PROVIDER>_API_KEY` or the keyring entry `llm:<provider>`, and `init` prints
where to put it (§3.14).
★ The **openheron root** is the user-level base directory — `--openheron-root`,
else `$OPENHERON_ROOT`, else `~/.openheron` — and it is where the state and the
log file live. ★ The configuration can move; the history does not move with it.

## 2. Repository layout

```
openheron/
├── main.go            # entry point: flags, config root, server startup
├── initcmd.go         # openheron init
├── secretcmd.go       # openheron secret
├── kbcmd.go           # openheron kb
├── api/               # HTTP routing, SSE, error envelope
├── agentkit/
│   ├── spec/          # configuration: loading, validation, hot reload, write gates
│   │   └── decl/      # pure declaration structs (where the yaml tags live)
│   ├── build/         # agent assembly: tools, policy, providers
│   │   ├── fingerprint.go  # what one agent depends on — its identity
│   │   ├── impact.go       # who depends on a file, who the next turn rebuilds
│   │   └── configgate.go   # the gate the file tools write the config root through
│   ├── fsx/           # the bounded filesystem backend (and the gate it asks)
│   ├── run/           # run loop: input construction, ADK driving, event consumption
│   ├── emit/          # the derivation: agent events → the run's facts
│   └── obs/           # the log sink (the only one)
├── approval/          # representation and validation of approval decisions
├── benchmarks/        # the cost benchmark: strong parent + cheap workers vs. one strong model
├── contract/          # cross-layer data contracts
├── helpers/           # stateless helpers
├── initcfg/           # factory templates for init
├── kb/                # knowledge base: corpus, index, retrieval, scoring
├── llm/common/        # vendor protocol layer (zero openheron dependencies)
├── message/           # message content and provenance
├── persist/           # atomic file writes
├── storage/
│   ├── filestore/     # file store implementation
│   └── memarbit/      # the in-memory lease arbiter
├── transport/         # AG-UI rendering: the run's events → frames
├── webui/             # embedded frontend assets
└── web/               # React frontend
```

### 2.1 Dependency direction

**One-way**: an upper layer may import a lower one, a lower layer never imports an upper
one. The measured internal import graph:

| Layer | Packages | Internal dependencies |
|---|---|---|
| **L0** | `contract` `message` `helpers` `persist` `approval` `agentkit/obs` `agentkit/fsx` `agentkit/shell` `llm/common` `webui` | none |
| **L1** | `agentkit/spec/decl` `storage` `projects` `kb` `agentkit/spec` `agentkit/emit` | `decl` none; `storage`→`contract`; `projects`→`persist`; `kb`→`obs`,`persist`; `spec`→`obs`,`decl`,`templates`,`persist`; `emit`→`obs`,`approval`,`contract`,`helpers`,`message` |
| **L2** | `agentkit/build` `agentkit/run` `storage/filestore` `storage/memarbit` `transport` `llm` `initcfg` | see architecture.md §2 |
| **L3** | `api` | almost all of them |

Two rules that **must not be broken**:

**(1) There is exactly one logging assembly.** `agentkit/obs` **builds** loggers and the
composition root injects the one it built — there is no global one to go through. Do not call
`log.Printf` / `fmt.Fprintln(os.Stderr)` directly in a business package; take the
`*slog.Logger` your constructor was given. Levels and prefixes are defined in one place —
`agentkit/obs/logger.go:39` parses the level, `agentkit/obs/runid.go:22` builds the prefix —
and the level decides whether a line shows up in the default output.

★ **The notice route is not the log, and it does not move.** `obs.NewNotice` writes to the
console and to the log file whatever the level and the destination say — the address the
service serves on is not a log record, and neither is the warning that says the listener
is beyond the loopback (`docs/runtime-design.md` §4.4).

A line reads the way hertz's logger writes it — the date, the time with microseconds,
**the caller's file and line**, the level, then the message and the attributes:

```
2026/10/29 22:28:34.346459 main.go:431: [Info] [main] openheron version=dev
2026/10/29 22:28:34.351002 api/v2_run.go:123: [Warn] [run=abc123] request failed err="connection refused"
```

The envelope is built by `agentkit/obs/handler.go`, a `slog.Handler` — slog's own text
handler cannot produce it (its envelope is a list of attributes, and the source is just
another attribute). ★ The file and the line are the **caller's**: slog captures the call
site's program counter in the record, and that is what the handler prints.

**There is no exception any more.** `llm/common` used to write the request log with the
standard logger; that code moved to `agentkit/obs/httplog`, so the leaf logs nothing and every
line carries a level. Any openheron-internal import inside `llm/common` is still a regression.

★ The composition root builds the logger around a shared `slog.LevelVar` and passes it down.
There is no global logger: a package that logs takes a `*slog.Logger` parameter and defaults
it to `obs.Discard()`. ★ **A module never reaches back for a global** — that is what makes
`task test-race` meaningful, because a package-level variable swapped at runtime races with
the background goroutines `Builder.Warm` and `Reloader.Watch` start.

**(2) Declaration and behaviour are separate.** `agentkit/spec/decl` holds only plain
structs and imports no other package; `agentkit/spec` holds the behaviour (loading,
validation, reloading, writing).

★ **The vocabulary the two halves share lives in `decl` too, and that is a
dependency-direction fact, not a convenience.** The built-in tool names
(`decl.BuiltinToolNames`, `agentkit/spec/decl/decl.go:383`) are read by **both** ends:
the loader checks the names an agent's `tools:` list mentions against them, and the
builder refuses a provider that claims one of them (`reservedToolNames`,
`agentkit/build/tools.go:126`). Neither end may import the other — the loader sits
below the builder — so the list cannot live in either of them: it lives **below both**,
in the leaf package. ★ A second copy would be two lists that drift, and the drift
would read as "that tool does not exist".

### 2.2 Do not duplicate assembly logic in the API layer

When you need "the effective tool table of some agent", let `agent.Builder` expose a
read-only query. **Do not** recompute `Table.Blocked` / `Policy.TierOf` in the API
layer. The reason is plain: recomputation drifts — change the tier table once and the
API's answer and the runtime's answer stop agreeing.

★ **The two answer different questions, and the API layer must keep them apart.**
`Policy.TierOf` answers "does this tool need a human?" and is the **same for every
agent**; `Table.Blocked` answers "may this agent use it at all?" and is **per agent**.
Recomputing either one is the same mistake twice.

## 3. Development recipes

### 3.1 Adding a new tool

`agentkit/build/nettools.go` is the complete worked example, using `web_search`.

1. **Implement the provider.** A tool provider is the `toolProvider` interface at
   `agentkit/build/tools.go:49`:

   ```go
   type toolProvider interface {
       // ID returns the provider name, used in logs and error messages.
       ID() string
       // Optional decides whether a failure means "skip" or "the whole service cannot start".
       Optional() bool
       // Provide returns the batch of tools this provider supplies.
       Provide(ctx context.Context, env toolEnv) ([]tool.BaseTool, error)
   }
   ```

   Note that `Provide` returns a **batch** — one provider may supply several tools.

2. **Register it.** Add your provider to `defaultToolRegistry` at
   `agentkit/build/tools.go:65-75`. The position determines the order, and it also
   determines how optional and required providers are told apart.

3. **Optionality is decided by `Optional()`, not by returning an error.** A provider
   with `Optional() == true` logs a Warn and is skipped when it fails
   (`tools.go:158`) — a missing API key must not stop the whole service from starting.
   ★ But note that this Warn is the **only** notice: the tool silently does not enter
   the table, and the user will only notice that "this feature seems to be missing".
   Think hard about whether that Warn is enough when adding an optional provider.

4. **The gate works on its own.** `agentkit/build/gate.go` filters the tool table with
   the agent's own `tools:` allow-list — the list that says which tools the agent may
   use at all — and wraps **every tool the tier table does not name** behind an
   approval. ★ The two are **different questions**: the allow-list is per agent, the
   tier table is shared by every agent. ★ The default tier is `ask`, so the exceptions
   are the named ones: the built-in tools the code knows (`agentkit/build/tools.go:95`)
   and the ones a file's own `allows:` lists. You write no permission code.

5. **Do not collide with a reserved name.** The names live in `decl.BuiltinToolNames`
   (`agentkit/spec/decl/decl.go:383`): `ls` `read_file` `write_file` `edit_file` `glob`
   `grep` `execute` `task` `write_todos` `skill`. A collision fails at `Build` time.
   ★ **They live in `decl` and not in the build package because both halves need
   them**: the builder refuses a provider that claims one of these names
   (`reservedToolNames`, `agentkit/build/tools.go:126`), and the loader checks the
   names an agent's `tools:` list mentions. Neither may import the other, so the list
   lives below both.
   The tool name is also the key in the tier table — a collision would point the
   table at the wrong tool.

   ★ **A name that comes from a server is namespaced.** An MCP tool is exposed under
   `decl.MCPToolPrefix` (`agentkit/spec/decl/decl.go:610`) and
   `decl.MCPSeparator` (`agentkit/spec/decl/decl.go:619`), so the agent's table
   narrows a whole server with a prefix instead of a list of names. ★ The composed
   name is never parsed back: `Table.Blocked` (`agentkit/build/policy.go:170`)
   matches prefixes, so nothing has to split a name to learn which server it
   belongs to.

6. **A collision across providers also fails**: `validateBatch` at `tools.go:175` tracks
   names in `seen`, so two providers offering the same tool name fail at startup
   instead of one silently overwriting the other.

7. **The tool becomes part of the agent's fingerprint.** ★ The file under
   `tools/` that carries your provider is a **dependency** of every agent that
   uses the tool: the file that configures it and the file that grants it its
   exception are both in the fingerprint (`agentkit/build/fingerprint.go`). ⇒
   Editing that file rebuilds **those** agents, and only those — a file that
   says nothing about an agent contributes nothing to it, so it does not
   rebuild it.

#### The MCP provider

`mcpToolProvider` is registered like any other provider — `defaultToolRegistry`
at `agentkit/build/tools.go:65-75` — and it answers the same `toolProvider` contract
at `agentkit/build/tools.go:49`. Four things about it are not generic:

- **The client outlives the batch.** ★ The batch is built once per snapshot:
  `buildHeavy` runs under a `sync.Once` (`agentkit/build/snapshot.go:52`), so a
  client owned by the provider would be torn down with the snapshot. The
  **manager** owns the clients (`agentkit/build/mcpmanager.go:44`), and the
  provider asks the manager for them (`agentkit/build/mcpmanager.go:149`).
- **The names are namespaced, and composed in one place.** `mcpPlan`
  (`agentkit/build/mcptools.go:68-116`) maps the server's own tool names to the
  exposed names and their tiers, and the name itself is composed once, in
  `mcpExposedName` (`agentkit/build/mcptools.go:141-143`). The provider and the
  `/mcps` projection both go through `mcpPlan`, so they cannot disagree about
  what a tool is called.
- **The provider is optional, and the warning is the only notice.** An
  unreachable server must not keep the agent down, so `Provide`
  (`agentkit/build/mcptools.go:226`) logs a warning that names the server, the
  transport and the error (`agentkit/build/mcptools.go:250`), and carries on
  without that server's tools. ★ The warning is the only notice — the tools are
  simply missing from the table, and the user sees "this feature seems to be
  missing".
- **The output is capped, and the stdio calls are serialized.** The cap lives in
  the component's result handler (`agentkit/build/mcptools.go:418-445`), and the
  calls of one stdio server go through `serialTool`
  (`agentkit/build/mcptools.go:377`), which takes a per-server mutex and a call
  deadline.

#### The MCP client lifecycle

For a developer who has to debug it:

- **One client per server.** The manager holds one entry per server
  (`agentkit/build/mcpmanager.go:44`), and the entry owns that server's client,
  its listing and its per-server mutex.
- **The child's life belongs to the manager, not to the caller.** The context that
  spawns the child is derived from the **manager's** lifetime
  (`agentkit/build/mcpmanager.go:447` `dispatch`), not from the caller's. ★ The
  caller is a **turn**, and a turn ends: the run cancels the context it hands to
  the builder (`agentkit/run/runtime.go:461-462`), and `exec.CommandContext` kills the
  child with it — so the tool stays in the table and can no longer answer
  (`transport error: failed to write request`). ⇒ `Tools` and `dispatch` take no
  context at all: who owns the child is not the caller's to decide.
- **The start is single-flight.** `dispatch`
  (`agentkit/build/mcpmanager.go:447`) starts the client under a lock, so the
  provider and the `/mcps` panel asking at the same moment get the same client
  and the same child process. Two child processes for one server would make the
  tools the model sees depend on which process answered.
- **A crashed child is started again on the next call.** `markBroken`
  (`agentkit/build/mcpmanager.go:161-164`) closes the client when the pipe broke,
  and the next call starts a new one. ★ A call that runs out of time is **not**
  a broken connection: the server may simply be slow, so a deadline gives up
  without tearing the client down (`agentkit/build/mcptools.go:396`).
- **A failed start does not hold the build.** The teardown of a failed start
  waits for the child to exit, and a child that is still installing its own
  package does not exit because its stdin closed — so `startStdioClient`
  (`agentkit/build/mcpmanager.go:802-848`) kills the child
  (`agentkit/build/mcpmanager.go:856-864`) and bounds the teardown
  (`agentkit/build/mcpmanager.go:733`). ★ A build waits for a server, not for a
  server's corpse: without the kill, a server that cannot be started takes the
  turn down with it, and the client is told "turn start timeout" — a symptom
  that names neither the server nor the reason.
- **The start is a background job, and every server has a state.** The manager
  starts the servers in the background (`Warm`, `agentkit/build/mcpmanager.go:98`)
  and each entry carries one of four states (`mcpState`,
  `agentkit/build/mcpmanager.go:344`): `not_started`, `starting`, `ready` or
  `failed`. ★ `Tools` never waits — it answers `errMCPStarting` while the job is
  in flight, and the provider skips the server **without** a warning: a server
  on its way is not a broken server. ★ The tools a server brings join the
  **next** turn: the job lists the tools when it lands (`runStart`,
  `agentkit/build/mcpmanager.go:504-543`), the **tool surface** changes, and the
  builder notices the difference when it compares the surface.
  ★ A failed start is retried, but not before the file's own `timeout:` has
  passed (`mcpStartTimeout`, `agentkit/build/mcpmanager.go:371-379`) — a server that
  cannot start must not be spawned in a loop.
- **The tool list is re-listed when a turn asks for it**, and the previous
  listing is older than 30 seconds (`agentkit/build/mcpmanager.go:36`,
  `mcpRelistInterval`). ★ That interval is a fixed value, not a configuration
  key: a knob nobody turns is a knob nobody tests, and a server's tool list
  changes on the scale of days.
- **A changed list moves the tool surface, and the builder compares.** `Refresh`
  (`agentkit/build/mcpmanager.go:175`) re-lists the servers whose listing is
  older than the interval, and `surfaceHash`
  (`agentkit/build/mcpmanager.go:246-260`) says what the mounted servers offer right
  now. ★ The builder **compares** that with the surface the tree was built from
  (`agentkit/build/snapshot.go:223-238`): different ⇒ a new tree, the same ⇒ the
  old one. ★ There is no notification and no counter — a notification can be
  forgotten, and a comparison cannot. The refresh happens before the turn's
  agent is assembled (`agentkit/build/builder.go:206`), because the batch is
  built once per tree — a re-list inside the build would never run.

#### The execute tool — ours, not the framework's

★ **The framework mounts an `execute` tool of its own**, but only when the config
carries a shell (`eino@v0.9.22/adk/middlewares/filesystem/filesystem.go:505`), and its
description says nothing about **which shell this machine runs commands with**. The
model is the one who writes the command, so the description is the only place the
dialect can be stated — and a description that says "sandbox environment" and nothing
else is how a Windows agent ends up running `ls -la` in `cmd.exe`.

So openheron mounts its own: `agentkit/build/execute.go` builds it with
`utils.InferStreamTool`, and `agentkit/build/assemble.go:32` leaves
`cfg.StreamingShell` **nil** so the framework's is not mounted too — two tools with
one name is a model that calls the wrong one. ★ The streaming body is the framework's,
copied: the model reads the output, so the sentences it ends with ("[Command failed
with exit code 2]", "[Command executed successfully with no output]") are part of the
contract.

★ **The shell is decided once, when the process starts** — `agentkit/shell`
(`agentkit/shell/shell.go:90`): a POSIX shell first (PATH's `sh`/`bash`, then Git for
Windows and MSYS2, then the WSL launcher), each candidate checked by running one
trivial command, and `cmd.exe /c` when none of them runs. The description names the
same shell the backend runs with (`agentkit/shell/shell.go:240`), because the two have
to be the same answer — the description tells the model which dialect to write, and
the backend runs what the model wrote. ★ The decision is not a configuration key:
a knob that turns the description and the runner apart is a knob that makes the
model wrong.

### 3.2 Adding a new configuration partition

Say you want a new `mcps/` directory:

★ That directory is no longer hypothetical — `docs/tools-design.md` designs it (that
  document is Chinese only, like every design document here), and the partition is in
  the tree. The recipe below is the one it followed.

1. **`agentkit/spec/config.go`**: add the directory constant `DirMCP = "mcps"` and an entry
   in `Categories` (with `ID`, `Label`, `Dir`, `Ext`, `Editable`). Keep **hot-reloaded**
   and **non-hot-reloaded** directories clearly apart — whether a directory is hot
   changes what users expect.

2. **`agentkit/spec/load.go`**: add the branch in `loaderFor` (`agentkit/spec/config.go:1051`) and
   implement `loadXXX`.

   ★ **Two shapes the recipe did not have before `skills/`.** A partition may be
   **not loaded**: leave `loader` nil and the load loop skips it — that is for files read
   by something other than the config layer (the skill backend reads `SKILL.md`), and
   `Categories` is then the *surface* (manifest, path rules, editor) rather than the
   loader's list. And a partition may be **nested** (`Category.Nested`):
   `skills/<name>/SKILL.md`, one folder per entity, the folder name being the entity's
   name. ★ Depth is not a free-for-all: `ValidateReadPath` refuses a path one level too
   deep in every other partition, because the loader reads exactly one level and a file
   two levels down would be saved and never loaded.

3. **`agentkit/spec/decl/decl.go`**: add the plain declaration struct.

4. **Hot reload comes for free**: `hotDirList()` at `agentkit/spec/config.go:117` filters
   the `Categories` whose `Hot()` is true — mark the category hot in step 1 and the
   watched set includes it automatically. **You do not** need to register it by hand in
   `reload.go` (and forgetting to would mean "config changes do not take effect, with
   no notice at all").

5. **Write gate**: mark the entry `Editable: true` in step 1 — ★ the **manifest** is
   the truth, and the settings endpoint reads that flag (`api/v2_settings.go`); the
   client takes the editable categories from the manifest rather than keeping a list
   of its own. A non-hot-reloaded section **must not** be editable — otherwise the
   user changes it in the UI, it only takes effect after a restart, and the UI says
   nothing.

6. **Defaults**: `agentkit/spec/defaults.go`.

7. **Factory template**: `openheron init` writes the minimum runnable configuration, so
   a new partition needs one too. Put the file under
   `agentkit/templates/files/<dir>/` — ★ the **leaf** package both the command layer
   (`initcfg`) and the configuration layer (`agentkit/spec`, which serves the editor)
   can depend on — and read it from there. ★ **One file's content has one source**: two
   copies of the same file are two copies that drift, and the copy is what the
   dependency shape used to force. The section skeletons that are not files on disk
   (the agents' frontmatter carries the available models) stay in
   `spec.Skeleton(catDir, …)`.

   ★ **init copies a partition by its directory, not by a list of file names.**
   `initcfg`'s `copySection` asks the templates package what the partition holds
   and copies what comes back — ★ so a template file that appears in
   `agentkit/templates/files/<dir>/` is written by init without a line of Go
   changing. ★ The llm/ partition is the one exception: its files are
   alternatives (the provider's own template and the generic fallback), and a
   partition of alternatives is not a partition to copy.

8. **The partition's files are dependencies.** ★ Every file of the partition is
   in the dependency map of the agents that read it, and an agent's fingerprint
   is the hash of what it depends on (`agentkit/build/fingerprint.go`). ⇒ A file
   that starts naming one of the agent's tools changes the answer — that is why
   an **empty** contribution still keeps the file in the list.

9. **The impact query answers "what changes next turn"** — `config_get` with
   `impact` (`agentkit/build/impact.go`). ★ It **recomputes**: the configuration
   on disk is read again, the dependencies are computed from it, and the result
   is compared with the running tree's. ⇒ The answer is about the **running**
   tree, while `config_get` with a `path` answers about the **disk** — two
   questions, two sides.

#### The `mcps/` partition

The `mcps/` partition is one file per MCP server, and the file's presence **is** the
definition — there is no `enabled` key.

- **Declared** by the constant `DirMCP = "mcps"` (`agentkit/spec/config.go:28`) and the
  `Categories` entry (`agentkit/spec/config.go:87`), which is editable, hot and
  `.yaml`.
- **Loaded** by `loadMCP` (`agentkit/spec/load.go`): one file, one server.
- ★ **"Hot" for this partition means the client is rebuilt.** The declaration is the
  server's identity, so a changed declaration means a changed server: the old client
  is torn down and a new one is started (`agentkit/build/mcpmanager.go:447`), keyed on
  the declaration's fingerprint (`agentkit/build/mcpmanager.go:646-679`). ★ A hot partition
  whose resources are not rebuilt lies about being hot.
- **The write gate** refuses a name that could not be read back:
  `validateFileName` (`agentkit/spec/write.go:166-206`) accepts only a `<server>.yaml` whose
  name is a valid server name (`agentkit/spec/write.go:185`) — the file's name is the
  server's name, and the server's name is the namespace segment of that server's tools.
- **The scaffold** is `Skeleton` (`agentkit/spec/write.go:280`), and the `mcps/` branch
  (`agentkit/spec/write.go:309`) writes a **loadable** file: ★ a file under `mcps/`
  **defines** a server, so a file that cannot be parsed is not a server that is off, it
  is a configuration that does not load. The optional fields are written as comments,
  and the `command` is a placeholder that is not installed — so the server does not come
  up, the log says so, and the agent carries on.
- ★ **The scaffold is one file, and the leading underscore is what says it is not one to
  install.** `agentkit/templates/files/mcps/_example.yaml` is the skeleton the
  configuration editor hands out (`agentkit/spec/write.go`), and `openheron init` writes
  the three servers that live beside it — `mcps/fetch.yaml`, `mcps/time.yaml` and
  `mcps/deepwiki.yaml`. ★ The editor is served by the API and the API cannot import
  `initcfg` — it would be a cycle — so the file lives in `agentkit/templates`, a
  **leaf** both can depend on. ★ A copy would drift.

### 3.3 Adding an API route

1. **Register it.** Routes are registered in one place, `api/v2_files.go:40-96`.
   **Registration order matters**: a `/v2` route must be registered **before** the
   catch-all `GET /*`, or the SPA fallback will swallow it.

2. **Error envelope.** Use `v2Fail` from `api/v2_types.go`; do not hand-roll JSON:
   ```json
   {"error": "...", "code": "...", "retryable": false}
   ```

3. **Data sources.** To wire up a new source, add a `SetXxxSource` method on
   `api.Server` (the pattern is `api/server.go:164-191`'s `SetSkillsSource`) and connect it
   in `main.go`. **Do not** let a handler read a global variable directly.

4. **Streaming.** The SSE sink lives in `transport`; `api` only writes the events out.
   Do not invent new event types — use the ones AG-UI already defines.

### 3.4 Adding an agent / changing the topology

Editing `agents/*.md` is enough; no code change is needed. But keep in mind:

- `model` is **required** and never inherited. ★ A model **nobody declares** is no longer
  a startup error: the agent is **left out of the tree** and everything else loads
  (`docs/config-design.md` §4.6). That includes the default agent — no session can start
  until it is fixed, but the process does, and the editor that fixes it lives there.
- An agent referenced by `subagents` must exist and must not form a cycle — both are
  **startup errors**. ★ A sub-agent that was left out is dropped from its parents'
  `subagents:` (`agentkit/spec/load.go:747`), so the delegation tool never offers a worker
  that cannot run — and a `subagents:` entry pointing at such an agent is not a cycle or a
  dangling reference, because the settled tree no longer mentions it.
- Exceeding `max_depth` is a **startup error**, never a silent truncation.

★ **The write gate is the other half of "left out".** `agentkit/spec/write.go:476-486` `checkNoAgentLost` compares the **settled** tree on disk with the **settled** trial tree and
refuses a write, a batch or a delete that would take a working agent out. Without it,
repointing an agent at a nonexistent model would remove it silently — which is exactly the
failure the load-time rule stopped being. ★ Do not "simplify" it by comparing the raw
file set: an agent that was already broken is out on both sides, and counting it as lost
would make every unrelated edit fail.

★ **The delete gate runs before the trial load.** `checkNotReferenced`
(`agentkit/spec/write.go:859-886`) reads the tree as it is **now**, so it can refuse a delete
that something still names — and the refusal names **who names it** and what to remove.
★ It runs before the trial load because the trial load's error is the symptom it replaces:
that error names the deleted file and hides the real reason somewhere else. ★ What the user
has to change is the reference, not the deleted file.

★ **An agent the change removes on purpose is not "lost"** (the `removed` parameter of
`agentsLostBy`) — the gate asks "does an agent that used to work still work", and a user
deleting an agent on purpose is another thing; without the two apart, no agent file could
ever be deleted.

The assembly logic is in `agentkit/build/assemble.go`; the validation logic is in
`agentkit/spec/load.go`.

#### ★ When the agent cannot be built, the turn has to be told

`agentkit/run/loop.go:131-156` `makePrepareAgent` is where the builder is asked for this
turn's agent — and where a configuration problem becomes a runtime one. ★ The error
has to be handed to the turn (`turn.fail`): the framework records it and stops the
loop, but nobody else marks the turn failed, so the waiter sat until the **start
timeout** and the client was told "turn start timeout" — a symptom naming neither the
file nor the model.

The failure carries its own code (`agent_unavailable`, `transport/transport.go:43`) and the
builder's own message (`agentkit/run/errors.go:57` `agentUnavailable`): the sentinel
classifies, it does not prefix, so the user reads the reason once. ★ The same rule
applies to the input assembly in `makeGenInput` — an error the framework records but
nobody hands to the turn is an error the client never sees.

#### The three lists on an agent

`tools:`, `skills:` and `mcps:` are **allow-lists**, and **all three default to
none** — an absent key and an empty list mean the same thing, and they mean "nothing".

| Key | What it names | Absent means |
|---|---|---|
| `tools` | the **non-MCP** tools the agent may use — the **exposed** names, the ones the model sees | no tool |
| `skills` | the skills the agent may load — the folders under `skills/` | no skill |
| `mcps` | the MCP servers the agent **mounts** — each one starts a child process, and mounting one **hands the agent all of that server's tools** | no server |

★ **Do not write `disabled_tools`.** It was the **opposite** of `tools` — one removed
tools, the other names them — so the loader **refuses** the file
(`agentkit/spec/load.go:127`) rather than renaming the key: renaming it alone would
have turned a blacklist into a whitelist without saying so. The message says which way
round the two mean. ★ **There is no alias**: an alias that still worked with the old
meaning would keep the blacklist alive, and an alias that worked with the new one would
flip the agent's tool set on the user's behalf.

★ **The tool set is the snapshot's, and the list narrows it.** The snapshot's tools are
one set for the whole snapshot; each agent's `tools:` list removes what that agent may
not use (`agentkit/build/topology.go:72-74` `specTable`), and the model never sees a tool
the list removed. ★ **There is no "nothing to do" shortcut**
(`agentkit/build/policy.go:197`): an **empty** list removes **everything**.

★ **MCP has one key, and mounting is the grant.** `mcps:` says which servers are
**mounted** — and mounting one hands the agent **all of that server's tools**. ★ `tools:`
does not name MCP tools: an `mcp__<server>__*` entry there grants nothing, is
dropped, and is reported as a **notice** (`agentkit/spec/load.go:982-1012`
`checkAgentMCPNames`) — not a load-time error, because the meaning changed rather than
contradicting itself. ★ **The cost is real**: narrowing one agent's MCP tools is no longer
possible — the server's own file filters them, and that filter is shared by every agent
that mounts it. ★ **Approval is untouched**: an MCP tool's tier comes from that server
file's `allows:`, and the default there is still `ask` — mounting is not approving.

#### The three notices

All three are **notices**, not errors — the configuration is legal, it just does not say
what the author meant (`agentkit/spec/load.go:854-897` `noticeAgentTools`):

| Notice | What it means | What to do |
|---|---|---|
| `tools` names a tool that does not exist | the built-in tools are the ones in `decl.BuiltinToolNames`, and a provider's tool exists only when its file under `tools/` is written | check the spelling; write the `tools/` file if the provider is missing |
| `tools` names the `skill` tool but `skills` is empty | the agent can ask for a skill and there is none to load | name the skill in `skills:`, or drop `skill` from `tools:` |
| `tools` names MCP tools | `tools` does not name MCP tools; `mcps:` is what mounts a server **and** grants its tools | drop the `mcp__*` lines and put the server in `mcps:` |

★ **An `mcp__*` name is skipped by the "does not exist" check**: a server's tools are
discovered at runtime, so a name it does not have yet is not a typo. The MCP notice is a
different one — it says the line does not do what it reads as.

### 3.5 Adding a vendor / model

1. Declare the provider in `llm/<vendor>.yaml`. **The protocol layer hardcodes no
   vendor's field names** — `hint_keys` only exists to give an accurate hint when a
   request is rejected.

2. The `reasoning` tier table is the **translation layer**: the agent writes
   `reasoning: high`, and the table decides what this endpoint actually sends.
   ★ **A tier missing from the table is a load-time error** — the configuration is
   refused, and the message names the agent, the tier and the levels the model does
   declare. Always fill the table in for a new endpoint.

3. `reasoning_default` is the tier used when the agent names no `reasoning`.
   Leave it empty and **nothing is injected**.

4. Sampling-parameter precedence (see the assertions in `llm/provider_test.go`):
   **the agent's explicit parameters > `extra` > the vendor default**.
   `extra` is layered, with later layers overriding earlier ones.

5. The **key** is not in the profile any more: the provider's file name says where
   it comes from — `LLM_<PROVIDER>_API_KEY` or the keyring entry `llm:<provider>`
   (§3.14). ★ A profile that still carries an `api_key:` line is **refused**, with a
   message that names both.

### 3.6 Context compaction

A long conversation eventually stops fitting in the model's window. openheron compacts it: the
conversation is replaced by a summary, and the summary is what the agent carries forward.

**The threshold** is per agent, in `agents/<name>.md`:

```yaml
---
model: deepseek/deepseek-flash
summarize_at: 80%              # of the model's context_window
---
```

Three spellings: `80%` (a share of the window), an absolute token count (`104858`), and `0`
(or `off`) for never. Leave it out and the agent gets **80% of its window** — compaction is on
by default.

★ **The threshold belongs to the agent, the window to the model.** The window says how big the
context is; the threshold says how much of it this agent fills before its history is summarized.
One model can serve several agents with different policies. The two meet in exactly one place,
`spec.SummarizeAt(threshold, window)` (`agentkit/spec/summarize.go`) — the builder asks there
instead of resolving either on its own.

★ **A percentage needs a window.** No `context_window` means nothing to take 80% of: that agent
never compacts, and the spec package says so in `deferred` when it loads the configuration
(`noticeCompactionWindows` in `agentkit/spec/load.go`). An absolute token count needs no window
and is never reported.

★ **The old model field still parses, and is not read.** `models[].summarize_at` is deprecated:
it keeps an old configuration loading (the field is `KnownFields`-strict, so deleting it would
make every `llm/*.yaml` that mentions it fail at startup) and the spec package points at the
agent setting instead.

The middleware is mounted on **every agent that declares a threshold** — the root's compaction
is the one that reaches the transcript, a sub-agent's lives and dies inside its own run, where
it still protects that agent's window. The derivation only picks up the **root's** compaction
(`agentkit/emit/emit.go`): a sub-agent's summary is not a boundary of the session's history.

**The chain**, end to end:

| Step | Where | What happens |
|---|---|---|
| the trigger | `agentkit/build/summarize.go` | eino's summarization middleware counts the agent's state before every model call and compacts it past the threshold |
| the finalizer | `finalize`, same file | the replacement history is the agent's system messages **plus the summary** — openheron's context prompt is a system message (`agentkit/run/input.go`), and dropping it would leave the agent without its rules for the rest of the turn |
| the announcement | eino's `after_summarize` event | the middleware publishes the replacement history on the agent's event stream |
| the pickup | `compactionFrom` in `agentkit/emit/emit.go` | the derivation reads the event and puts the compacted message on `Artifacts.Compaction` — the **summary**, not the system message that shares the replacement history |
| the write | `archiveCompaction` in `agentkit/run/loop.go:380-401` | the message is appended to the transcript **before the turn's own messages** |
| the boundary | `message/compaction.go:103` | the marker rides on that message, so the transcript stays the single source of truth |

★ **The write order is not a detail.** The compacted message summarizes everything that came
before the turn's messages, so it has to be written first. Written later, the summary would sit
at the end of the conversation, where it summarizes nothing.

**The manual compaction** (`/compact`) is the same thing with a different trigger — the user
instead of the token count:

| Piece | Where | What it does |
|---|---|---|
| the summarizer | `build.SummarizerFor` in `agentkit/build/summarize.go` | the agent's own model and the same finalizer, built into an eino middleware whose `Summarize` is called directly — the trigger never fires |
| the write | `run.Compact` in `agentkit/run/compact.go` | the effective history is summarized, the marker is stamped, and the summary is appended to the transcript — the same marker and the same estimate as `archiveCompaction`. The summary covers the **same messages** the automatic one would: the sub-agents' messages are filtered out, because they are not in the root agent's context |
| the endpoint | `POST /v2/sessions/{id}/compact` in `api/v2_compact.go` | refuses while a turn runs or an approval waits; returns what the compaction achieved |

★ **The manual path ignores the threshold.** "Off" means "do not compact on your own", not "you
may not compact": a manual command is the user asking for it. The summarizer is therefore built
independently of the agent's `summarize_at`.

★ **The summarizer is an interface in `run`, not the builder's type.** `run` never imports the
agent package — that is the rule the `AgentBuilder` interface exists for — so `run.Compact` takes
a `run.Summarizer` and the API layer hands it one from the builder.

**Two views of a session**, and which one to ask for:

```go
Messages(effective bool) []*schema.Message
```

- `false` (the default) — the whole transcript: the audit trail, and what the UI renders.
- `true` — the effective history: the last compaction message and everything after it. **This
  is what the agent's context is built from** (`agentkit/run/loop.go`).

★ Compaction is **not** deletion. The superseded messages stay on disk and stay readable; the
marker says where the cut happened.

**What the client does with the marker.** The messages view stamps it on the message
(`api/v2_convert.go:63`), the history hydration reads it (`web/src/lib/store/history.ts:42`),
and the message list draws a divider in place of the chat bubble
(`web/src/components/message-list.tsx:158`, drawn by
`web/src/components/compaction-divider.tsx`). A compaction that happens **mid-turn** is
announced on the stream instead: the transport emits a `CUSTOM "context_compacted"` event
(`transport/transport.go:266`) and the reducer puts a boundary into the list at once
(`web/src/lib/events.ts:448`).

★ The live event carries **no numbers**. The numbers — how many messages were superseded, how
many tokens the summary saved — are measured against the transcript, and the transcript is
written when the turn ends; the transport has no transcript to measure against. The live
divider therefore reads *"earlier messages · compacted into a summary"*, and the counts arrive
with the marker on the next load.

★ The summary must keep the user's own words — eino splices the recent user messages back into
it, and openheron's finalizer leaves that alone. A test pins it.

★ The interface has no optional parameters in Go, so the default is the zero value: `false`
means "everything", and every call site says which view it wants.

### 3.7 The context meter

How full an agent's context is, and where the number comes from.

**The number** is the size of that agent's **most recent request** — the endpoint's own
count, not a sum over the session. `emit.ContextUsageOf` (`agentkit/emit/context.go`) walks the
messages and keeps each agent's last assistant message that carried usage. A session can carry
a large total and an almost empty context; only the last request answers the question.

**The window** comes from the builder: `Builder.Contexts` (`agentkit/build/context.go`) resolves
each agent's model the same way the assembly does, including a sub-agent that inherits its
parent's model. The API layer asks the builder — it must not re-derive which model an agent
runs on.

**Two channels, one number**:

| Channel | Where | When |
|---|---|---|
| the live path | the transport emits a `CUSTOM "context_usage"` event after every model call | while the run goes |
| the history path | `GET /v2/sessions/{id}` carries `usage.context` | after a refresh |

Both call `emit.ContextUsageOf`, so the number on screen and the number after a refresh
cannot disagree.

★ **`usage.byAgent` and `usage.context` are different quantities.** The first is a cumulative
spend; the second is a point-in-time occupancy. The frontend keeps them apart, and a test
keeps the labels apart.

★ **A window of zero means the user configured none.** The occupancy is still reported, but no
ratio is shown — "0 %" would be a lie.

### 3.8 Session admission — one session, one turn

**The rule: a session has at most one live turn.** A second `POST /v2/run` on a busy
session is refused with `409 session_busy`; it never takes the running turn over.

★ **The gate lives in `agentkit/run`, not in the API layer.** The API layer must not
re-implement a rule about the runtime's state (§2.2) — the runtime owns that state, so
the runtime owns the rule.

| Function | Where | Refuses |
|---|---|---|
| `ensureIdle` | `agentkit/run/runtime.go` | a new **query** when a turn executes or an approval waits |
| `ensureNoLiveQuery` | `agentkit/run/runtime.go` | a new **resume** when a **query** turn executes — it lets another **resume** through |
| `claimTurn` | `agentkit/run/runtime.go` | nothing on its own: it takes the busy test **and** the takeover under one lock |

**Why a resume behind a resume is allowed.** A resume continues the interrupted turn
it answers — the same round of the conversation, and `contract.TurnKind` says so.
Two resumes do overlap: the second one finds the approval already consumed, and a
replayed approve has to be told "there is nothing to answer"
(`ErrNoPendingInterrupt`), not "the session is busy".

★ **The slot holds one turn, and it asks one question.** `conflictTurns` refuses
everything else — a query behind a query, a query behind a resume, a resume behind a
query. ★ **A legal resume never meets a live query turn:** the approval is written
*after* the round that raised it has finished, so by the time the user can answer,
that round is over. ★ The old rule — refuse only a query behind a live turn — left
the cross-type case open: the two pre-checks do not overlap, so a simultaneous
`Submit` and `Resume` could both pass them and then both claim the slot. The first
one to claim was killed with `ErrSuperseded`.

★ **Only a turn that still holds the slot goes back into it.** `releaseClaim` asks
`holdsSlot()` before it restores the displaced turn. A claim that was itself
displaced already gave up, and putting it back would leave a loop that was never
run in the slot — eino's `TurnLoop.Wait` blocks for ever when `Run` was never
called, so the shutdown would hang and the session would read as busy for ever.

★ **A refusal must change nothing.** The checkpoint discard and the pending-approval
clear in `Submit` run **after** the gate. Before this change they ran first, so a
refused request deleted the running turn's checkpoint and approval — the other surface's
turn was destroyed by the request that was supposed to be refused.

★ **The claim is the rule; the check is the message.** `ensureIdle` gives a friendly
error, but two simultaneous requests could both pass it. `claimTurn` takes the test and
the takeover under one lock, so exactly one wins.

#### The three orderings that matter

Each of these was a bug before it was a rule:

| Ordering | Why |
|---|---|
| `Complete` returns **after** the archive lands | The HTTP response goes out before the archive otherwise, so the client is told "done" while the server still says "busy" — and the next turn would read an incomplete history. |
| the pending approval is written **after** the checkpoint | The framework writes the checkpoint when the loop stops; the approval was written inside the callback, i.e. *before* it. The user saw the card, and answering it failed with `no_checkpoint`. |
| the gate reads the **loop**, not the turn pointer | `st.turn` is cleared when the archive lands, so it lags: a turn that already produced its answer still reads as running. |

★ **A gate that reads a lagging pointer is a gate with a hole in it.** When a fact
about a turn is read at two different moments, make the second one **wait** for the
first rather than guessing at it.

#### The frontend half

The composer must read the **server's** answer, not its own memory:

- `GET /v2/sessions/{id}/messages` carries `state`; `seedFromHistory` feeds it into
  `convo.status` (`web/src/lib/store/history.ts`). Without it a second tab hydrates as
  idle and its send button works.
- ★ **A second tab does not stay out — it attaches.** The scan
  (`GET /v2/sessions/{id}/runs`) says which run owns the session, and the client
  follows that run (`attachToLiveRun` in `web/src/lib/store/actions.ts`). The
  attach is a **read**: it claims nothing, so it cannot collide with the gate.
- `runStream`'s `onError` carries the error **code** (`web/src/lib/api.ts`). The prose
  cannot tell "busy elsewhere" from "failed" — the code can.
- A `session_busy` refusal **rolls back the optimistic user message**: the server never
  took it, so the transcript must not claim it (`markBusy` in
  `web/src/lib/store/actions.ts`).

★ **A busy session is not a failed session.** It gets `convo.busy`, not
`status: "error"` — the turn is fine, it just belongs to someone else. The composer
shows the stop button, which is how the user takes over.

★ **"Busy" and "running" are two fields.** `status: "running"` says the **session**
is running; `convo.busy` says the live turn belongs to **somebody else** — this
surface is not following it. ★ The attach clears `convo.busy` as soon as the run
starts, so a surface that is watching the turn never says it is busy elsewhere.

### 3.9 CI and releases

`.github/workflows/ci.yml` is the whole pipeline: the checks, a draft release, and
the install gate in front of it.

| Job | What it runs | Needs |
|---|---|---|
| `go` | `task lint-go` + `task test` + `task test-race` | Go |
| `web` | `task lint-web` + `bun run test:unit` | bun |
| `e2e` | `task test-e2e` — the fake backend it ships with | bun + chromium |
| `secrets` | gitleaks over the whole history (§5.9) | — |
| `tag-check` | the tagged commit has to be on `main` | — |
| `install-script` | `task test-install` — the installer against a local fake release | — |
| `release` | `task release`, then a **draft** GitHub Release | the checks and the tag check |
| `install` | installs the assets of that draft on every platform we ship for | `release` |
| `publish` | turns the draft into the public release | `install` |

★ **The release waits for the checks** (`needs`), so a tag on a red commit publishes
nothing. That is why the pipeline is one file: a job cannot wait for a job in another
workflow, so two files would have to run the checks a second time.

★ **And the release waits for the tag check.** `tag-check` asks whether the tagged
commit is an ancestor of `main` — the rule this section states in prose. A rule that
lives only in prose gets broken under time pressure: a tag on a side branch publishes
a release nobody merged, `main` keeps the old version, and the release page counts
commits that will never line up. The pipeline refuses it instead, and the annotation
says what to do: merge the commit into `main` first, then cut the tag there.

★ **The release also waits for the install gate.** The `install` job installs the very
assets the `release` job built, on every platform we publish for, and only then does
`publish` make the release public — a binary nobody can install never becomes public.
★ **A failed leg says why in an annotation**, not only in a log line: a job log is
readable with admin rights alone, while an annotation is readable from the API by
anyone.

★ **The smokes are not in CI.** `task smoke` needs a model that answers, and a model
that answers is not reproducible on a runner — a failure there would be noise, not a
signal. The E2E is the deterministic half, and it is the half that can gate a release.

★ **The commands are the repo's own.** CI calls `task lint-go` / `task test` /
`task test-race` / `task test-e2e` — the commands §5.2 lists — so the recipe lives in
the Taskfile and nowhere else. `task lint-go` and `task lint-web` are the two halves of
`task lint`, split so that a job installs only the toolchain it needs.

★ **The race detector is a step of the `go` job, not a job of its own.** The branch
protection already requires that job's name, so a step inside it is covered by the
protection — a new job would be a check that nothing waits for, and a check nobody
waits for is not a gate. For the same reason the job's **name** does not change: a
renamed job is a new check name, and the old one goes missing.

#### Cutting a release

★ A release is cut by hand: a **tag on `main`**, pushed. GitHub does the rest.

**Before tagging**

1. ★ **The release is merged into `main` first.** The version bump is a pull
   request that touches two lines, and it is merged before the tag is cut: the
   tag goes on `main`'s tip. A tag on a side branch publishes a release nobody
   merged, and `tag-check` refuses it.
2. `main` is green — the last run in the Actions tab.
3. The working tree is clean and `main` is up to date: `git pull --ff-only`.
   The tag has to point at a commit that **is on `main`**.
4. The tag name is decided. `v*` is the convention (`v0.1.0`), and the tag is
   also the version stamped into the binary.
5. ★ **The tag ruleset is `release-tag`** (Settings → Rules → Rulesets). It
   refuses to **delete or move** a tag, and that is deliberate: a failed
   release's tag stays in the repository as the record of what was tried.
   Creating tags is allowed.

**Tagging**

```bash
git checkout main
git pull --ff-only
git tag -a v0.1.0 -m "openheron v0.1.0"
git push origin v0.1.0
```

★ Use an **annotated** tag: its message is what the release page shows.

**What happens next**

The workflow runs on the tag — the three checks, then `release` publishes a
**draft**, then `install` installs the published assets on every platform we
ship for, and only then `publish` turns the draft into the release. A binary
nobody can install never becomes public.

**Check the result**

- The release page lists the six platform archives, `checksums.txt` and the
  two installers.
- Verify a download: `sha256sum -c checksums.txt --ignore-missing`.
- Install it for real:
  `curl -fsSL https://github.com/ouranoshong/openheron/releases/latest/download/install.sh | sh`
  — then `openheron version`.

**When it fails**

★ The release stays a **draft**, so nothing public was published. But the
**tag exists**, and the ruleset refuses to delete or move it. A failed release
is therefore fixed by **cutting a new tag** (`v0.1.1`), not by repairing the
old one — and the failed tag stays in the repository as the record of what was
tried.

To publish an existing tag again, run the workflow by hand and give it the tag.

The two installers (`scripts/install.sh`, `scripts/install.ps1`) travel with the
release, so `releases/latest/download/install.sh` always refers to the script
that belongs to the binaries next to it. `task test-install` checks the installer
against a local fake release: the download, the checksum gate (including a
corrupted archive, which must install nothing), the install and the version
check.

★ **The fake release has to look like the real one — including the URL
shapes.** The API lives on another host than the web
(`https://api.github.com`, not `https://github.com/api`), and a fake server
that serves one path for both hides exactly that kind of mistake: the harness
went green for a request the installer never makes in production.

#### How a change lands in `main`

`main` is protected by a ruleset: every change goes through a pull request, force pushes
and deletion are refused, and the three CI checks must be green.

| Rule | What it means in practice |
|---|---|
| A pull request is required | A direct `git push` to `main` is refused — for the owner too |
| Required status checks | The three CI jobs have to pass |
| Required approvals | 0 — a one-person repository has nobody to approve |
| Stale approvals are dismissed | A new commit invalidates the previous approval |
| Branches must be up to date | The pull request has to contain the current `main` |

★ **The required checks are the job display names** — `go (vet + gofmt + tests)` and so
on. Renaming a job therefore breaks the gate **silently**: the merge button then waits
for a check that never arrives. When a job is renamed, the ruleset has to be updated in
the same breath.

★ **Merging does not publish anything.** The release job only runs for a `v*` tag, so a
merge means "the code is on `main`", not "a binary exists".

#### The Kit's version

★ **The version lives in one place: `KIT_VERSION` in the Taskfile.** Everything
else either gets it from there or does not name it:

| Where | How it gets the version |
|---|---|
| `Taskfile.yml` — `KIT_VERSION: …` | **the source** |
| `sandbox-kit/openheron/openheron.yaml` — `args.version.default` | stamped in by the build (`sed` on the staged copy) |
| the published image tag | `{{.KIT_VERSION}}` |
| the guide (`sandbox-kit/TUTORIAL.md`) | it names `latest`, which CI points at the release |

★ **So a release is a pull request that touches two lines.** Open one that
changes `KIT_VERSION` in the Taskfile and `args.version.default` in the
descriptor, and nothing else: the guide says `latest`, and CI derives the tag
from the version you tag.

```sh
# the whole contract of a release pull request — $NEXT is the version you tag
sed -i "s/^  KIT_VERSION: .*/  KIT_VERSION: $NEXT/" Taskfile.yml
sed -i "s|^    default: .*|    default: \"$NEXT\"|" sandbox-kit/openheron/openheron.yaml
```

★ **Why the descriptor carries a version at all, when the build overwrites
it.** The build always stamps it, so the value in the file is a placeholder —
but it has to be a *legal* one: the descriptor's `pattern` rejects anything
that is not a version, and `sbx` reads the file directly when a kit is
installed from a local directory. A placeholder that does not parse would be
a descriptor that cannot be read at all.

★ **`latest` is a pointer, not a build.** CI creates it from the image the
release pushed, so both tags carry the same digest, and the job checks that
they do. A `latest` that pointed somewhere else would be a lie the guide
tells.

★ **The version tag is what a consumer pins.** `latest` moves; `0.0.7` does
not. Both are published, and the tutorial says which to use when.

### 3.10 ★ Putting something on a message

A message carries more than its text: an id, a compaction marker, an attachment
list. All of it rides in `message.Extra`, and there are **four rules** that
are not obvious until they have bitten.

**1. The value in `Extra` must be on gob's allow-list.** `Extra` is encoded
with gob when the checkpoint is written, and gob cannot encode a value of an
unregistered type inside an interface. A `[]message.Attachment` therefore fails
the checkpoint write **at stop time** — long after the code that put it there
looked fine — and leaves a half-written approval behind. The allow-list is
`string` / `int64` / `int` / `bool` / `float64` / `[]byte`.

★ **So a structured value is stored as JSON bytes**, and the reader accepts
every shape it can meet: the bytes this package writes, the **base64 string**
they become after a JSON round trip (JSON encodes `[]byte` as a string — and
the transcript is JSON), and the struct slice a caller may have put there
directly.

**2. The stamp is written once.** `message.put` is write-once, deliberately: a
message's identity is decided when it is born, and a message that is stamped
again on its way through the pipeline keeps what it was born with.

**3. The model must see the object the transcript holds.** The turn's user
message is **built first and persisted second** (`agentkit/run/loop.go`):
`buildInput` receives the message object, and `sess.Append` happens after it
succeeds. ★ The other order has a hole — `Append` only logs its failure, so a
failed append would leave the model with a question it never saw. The same
ordering is what lets the attachment list reach the model: it is stamped on
the one message, and the model is handed that one message.

★ **A message has an id of its own** (`message/identity.go`). The derived id
that `api/v2_convert.go` falls back to mixes the content with the message's
**position**, so inserting a compaction marker in front of it renumbers it — and
the frontend, which keys its messages by this id, would rebuild the whole
conversation on every compaction. The fallback is what makes it safe to ship:
a transcript written before messages carried ids still gets a usable id,
derived exactly as before.

★ **And a message may not carry its text and its multimodal parts at the same
time.** The wire has one `content` field: it is either a string or a list. The
openai adapter fills `Content` from `inMsg.Content` **and** builds
`MultiContent` from the parts, so a message with both is refused by the client
before it is even sent —

```
can't use both Content and MultiContent properties simultaneously
```

★ The text therefore moves into a **text part** and `Content` is cleared. And
the message the model sees is a **copy** in that case: the transcript's message
keeps its text and never carries the base64 of a picture (the transcript is a
JSONL log with an 8 MiB line limit, and a 2 MiB picture is 2.7 MiB of base64).
★ **This only shows up against a real model** — the fake backend does not
serialize, and the Go tests never reach the adapter. It belongs to
`task smoke`, not to CI.

**4. The shape is settled at the wire, not in the assembly.** The rule above
governs the message **this turn** assembles. The history is durable data, and it
carries whatever shape it was written with: a session recorded before the
assembly learned to move the body holds a message with a `Content` **and** a
picture part, and that message fails the rule above every single time it is
loaded. ★ A session cannot rewrite its own history, so the repair has to happen
on the way out — and it has to happen for **every** message, not only for the
one this turn produced.

`llm/common/shape.go` (`normalizeWireShape`) settles it in `Generate` /
`Stream`, just before the request is handed to the adapter: the body moves into
a **text part**, `Content` is cleared, and the deprecated `MultiContent` is
emptied rather than merged. ★ The parts are the richer shape — they can carry a
picture, and a picture without its body is a picture the model cannot place.
The original message is left alone: the copy on the wire is the only one that
changes, and it shares the `Extra` map, so the id and the attachment list ride
along.

★ One more rule lives at the same boundary. A turn that ends after reasoning
only — a thinking budget that ran out, or a stream cut short — is persisted
with an empty `Content`, no `tool_calls`, and a `ReasoningContent`. The client
declares `content` as `omitempty`, so the message goes out with no `content`
and no `tool_calls` at all, and the endpoint refuses the whole request
("content or tool_calls must be set"). `normalizeWireShape` therefore also
calls `withVisibleAssistantContent`: it puts `noVisibleResponseText` in the
copy's `Content`, says what happened instead of inventing an answer, and leaves
the transcript and its reasoning alone. An assistant message with `tool_calls`
is already legal and is passed through untouched.

### 3.11 ★ Where an uploaded file lands

An upload becomes a file in the session's workspace, and **two decisions are
made at that moment**: whether it is compressed, and what it is called.

**The name carries a hash.** A file is stored as `<original name>-<8 hex
characters><extension>`, where the hash is `sha256` of the original name, the
stored size and the modification time, separated by `0x00`.

★ **Why:** the same name uploaded twice must not overwrite. An overwrite makes
the transcript lie — the first message's attachment list names a file that is
now the second one. ★ The hash is what makes the name unique; the original
name is kept in front of it so that a human can still recognise the file.

★ **The hash can be recomputed.** Read the file, stat it, hash the three
inputs, and the name checks out. ★ That works because the modification time
is **pinned**: `os.Chtimes` sets it to the moment of the upload, so the
time in the hash and the time on the file are the same value. ★ The time is
milliseconds, not nanoseconds — FAT32 has a two-second granularity, and a
nanosecond hash cannot be recomputed on it.

★ **The original name is remembered beside the session**, in `uploads.json`
next to the transcript — **not inside the workspace**, which is the directory
the model reads. The listing endpoint uses it to show the name the user typed;
without it the interface would show a list of hashes.

**A picture is compressed on the server.** `agentkit/imaging` does it:
`Compress` scales the longest edge down to 1600 pixels and re-encodes **in the
same format** — a PNG stays a PNG, transparency intact. ★ It is done on the
server because that is where the gain lands: the base64 that goes into the
request is encoded from the compressed bytes.

★ **Three things are deliberately left alone.** A **GIF** is stored as it is —
decoding one takes the first frame, so re-encoding it would throw the
animation away. A **WebP** is stored as it is — there is no WebP encoder in
Go. And a **JPEG's EXIF orientation** is applied before scaling, because Go's
JPEG encoder writes no EXIF and a phone photo would come out sideways; the
orientation is read with `github.com/rwcarlsen/goexif` and the picture is
turned upright first.

**The bytes are served by one endpoint**, `GET /v2/sessions/:id/files/raw`,
which resolves the name inside the workspace and answers in one of four
shapes:

| Kind | Answer |
|---|---|
| A picture | its own image type, inline; `?max=<pixels>` scales it on the way out |
| A PDF | `application/pdf`, inline |
| Text | **`text/plain; charset=utf-8`**, inline |
| Anything else | `application/octet-stream`, as a download |

★ **The text rule is the one that matters.** A file named `.html` or `.svg` can
carry a script, and a browser that renders it as a document — or as an image —
runs that script **on this origin**. ★ So the server never interprets the
content: it hands the bytes over and names a type that means "this is
characters". The interface renders Markdown and code itself, so nothing is
lost by it. ★ `image/svg+xml` is therefore not a picture here, and
`agentkit/imaging` treats an SVG as text for the same reason.

★ The only boundary is the workspace: the path is resolved by the session,
and a name that escapes it is refused.

### 3.12 ★ How an uploaded file reaches the model

★ **A non-picture text file is not inlined.** The model's copy of the user
message starts with one `@` line per file, holding the path in its
**absolute** form:

```text
@"<workspace>/notes-a1b2.md"

what does it say?
```

★ The path is absolute because `agentkit/fsx/fsx.go` resolves a relative
`path` against the project root, not the session workspace: a
workspace-relative name would send `read_file` to the wrong file. A path
containing whitespace is quoted, and the context prompt tells the model to
drop the quotes.

★ The header is a **view**, not a rewrite. The transcript keeps the user's
own words and the workspace-relative `path` in `Extra`
(`openheron_attachments`); the client renders `UserText` and the attachment
chip from metadata. The header is rebuilt for history messages too, so "that
file you just sent" still names a file one turn later.

**Pictures still become image parts.** `inlineImage` reads the bytes at
request time and `maxInlineImageBytes` bounds them. A picture over the limit,
or a binary attachment (a PDF, an archive), is named in the prompt as
"cannot be processed yet" — it gets no `@` path, because `read_file` on bytes
that are not text produces noise.

★ **There is no fallback chain.** `llm/common/model.go` sends one request.
An endpoint that refuses a picture fails the turn with its own error; the
user retries with a different model or wording. `llm/common/files.go` and
`llm/common/vision.go` were removed together with the file-block and retry
path.

★ The context prompt (`agentkit/run/input.go`) makes reading an obligation:
`MUST call read_file` on every `@` path, and for a large file read it in
chunks with `offset` and `limit` — the tool returns at most 2000 lines per
call. If the model did not open the file, the user prompts it again; there is
no automatic second attempt.

### 3.13 ★ What a change rebuilds — the tree's identity

★ **The tree's identity is (the configuration object, the MCP tool surface).**
There is no generation counter any more: the builder **compares** instead of
being **notified**. `snapshotFor` reads both under the builder's lock and
rebuilds when either moved (`agentkit/build/snapshot.go:223-238`). ★ **Read order =
build order**, so the tree never goes backwards — a caller that arrives late
with an older configuration cannot put an older tree back.

★ **The MCP manager notifies nobody.** A changed tool list is a changed
*surface*, and the surface is part of the identity — so there is no channel to
forget and no counter to fall behind. The wiring is in
`docs/config-design.md` §8.4.

| Contract | Where |
|---|---|
| one agent's **dependency fingerprint** — a file that says nothing about the agent does not rebuild it, and a file that starts naming one of its tools does | `agentkit/build/fingerprint.go:24` |
| the pool's key is **(name, fingerprint)** — a change to one file no longer swaps the whole tree | `agentkit/build/pool.go:48` |
| **"the next turn uses it" is a promise, not a guess** — the write path only **marks**; the builder re-reads the configuration before it builds | `reloadIfMarked` in `agentkit/build/builder.go:315-334` |
| the **impact query** — `config_get` with `impact` answers "who depends on this file, and who the next turn rebuilds" | `agentkit/build/impact.go:26` |
| a **file tool that writes into the configuration root goes through the configuration service** — the service's checks run, and a refusal comes with the service's reason | `agentkit/fsx/configgate.go:11`, `agentkit/build/configgate.go:19` |

★ **The impact query recomputes.** It reads the configuration on disk again and
computes the dependencies from it, and compares the result with the running
tree's — so it answers about the **running** tree, while `config_get` with a
`path` answers about the **disk**. Two questions, two sides
(`docs/config-design.md` §8.5).

★ **A round interrupted by an approval comes back to the tree it started with.**
The turn pins the tree's fingerprint (`turn.pin`, `agentkit/run/runtime.go:693`),
the run ledger records it (`TreeFingerprint`, `storage/runledger.go:188`), and the
resume asks the pool for that entry by name (`Lookup`,
`agentkit/build/pool.go:90`). ★ The pool **keeps** the old entry — a run that
pinned the previous tree still needs it — and the old entries are reclaimed when
the process exits, not before.

★ **The round waits for the agent.** The framework reads the agent's state when
the loop stops, and the agent's stream is what writes it — so a round that ended
while the agent was still winding down left the framework reading a field the
agent was still writing. ★ The fix is to **drain** the agent's event stream
before the round ends (`Options.Drained` in `agentkit/emit/emit.go:110`,
`settleAgent` in `agentkit/run/loop.go:260-270`). ★ Draining **cancels nothing**: the
turn's context is what the framework writes the checkpoint with, and a cancelled
context would take the checkpoint with it.

★ **One race is still open.** On the `rt.Abort` / `rt.Shutdown` path the
framework stops the loop and cancels the agent itself, and that is a real
read/write race — a known boundary, not a fixed one (`docs/pitfalls.md` §1.1).

### 3.14 ★ The secret system

A secret is **named**, not placed. The name says which namespace it belongs to, and
where the value comes from is a separate question with one answer: **the environment
first, the keyring second**.

| | the model key of `deepseek` | the token of `mcps/github` |
|---|---|---|
| the environment (the override) | `LLM_DEEPSEEK_API_KEY` | `MCP_GITHUB_TOKEN` |
| the keyring (the store) | `llm:deepseek` | `mcp:github` |

★ **The environment is asked first** because it is the **override**: a container, a CI
runner and a sandbox have no keyring, and there the environment is the only place the
key can be. The other way round, a stale keyring entry would silently win over the
value an operator just exported, and nobody would know which one the server used.

★ **The name is derived, never written down.** The provider's **file name** is the
provider's id (`agentkit/spec/load.go:19`), so `llm/deepseek.yaml` can only ever be
`LLM_DEEPSEEK_API_KEY` and `llm:deepseek`. One rule instead of a table — and a profile
cannot disagree with its own file name. ★ The MCP side is the same shape
(`agentkit/spec/load.go:560`): a `${MCP_GITHUB_TOKEN}` in `env:` or in `headers:` is
**that server's token**, while every other `${NAME}` keeps its old meaning — a plain
environment lookup.

| Contract | Where |
|---|---|
| the two namespaces and the derived names | `agentkit/spec/secret.go:33` |
| `SecretStore` — the interface the keyring implements | `agentkit/spec/secret.go:160` |
| the resolver — the environment first, the keyring second | `agentkit/spec/secret.go:272` |
| the status the interface shows — "stored" and "in force" are two questions | `agentkit/spec/secret.go:360` |
| the keyring backend | `agentkit/spec/secret_keyring.go:22` |
| the loader's refusal of the retired `api_key` line | `agentkit/spec/load.go:48` |
| the write gate's refusal of the same line | `agentkit/spec/write.go:1004` |
| the HTTP surface | `api/v2_secrets.go:89` |
| the command line | `secretcmd.go:32` |

★ **The keyring is a global OS resource, so it is reached only where somebody asked for
it.** `spec.KeyringStore()` is called in exactly three places: the server's composition
root (`main.go:531`), `openheron init` (`initcmd.go:98`) and `openheron secret`
(`secretcmd.go:35`). ★ Everything else — a library user, a test — gets **no store at
all**, and `Service.SecretStore()` returns `nil`. ★ A test that wrote to the
developer's own credential store would leave an entry nobody would remember to delete.

★ **A store that cannot be reached is a soft failure.** The resolver answers
`Unavailable` and the tree still loads; the notice says the keyring is not available on
this machine. ★ The only **hard** error is a `@file:` path that does not resolve: the
user wrote a path, and the path is wrong.

★ **The value is write-only.** `/v2/secrets` never returns a value — not even its
length — and the interface shows **where** a key is and **whether** it is in force.
`openheron secret get` is the one exception, and it prints the value **that is in
force**: the environment's when it is set, the keyring's otherwise.

★ **Writing a secret marks the tree.** The key is not in the configuration tree, so the
watcher would never notice that it changed: `MarkSecret` marks the file that **names**
the entity, and the next turn rebuilds (`agentkit/spec/config.go:380`).

★ **The keyring cannot be enumerated**, so the list of secrets is driven by the
**configuration**: the providers and the MCP servers that exist. An entry whose entity
is gone is invisible and cannot be removed — a known boundary
(`docs/secrets-design.md` §7).

★ **The old `api_key:` line has no compatibility layer.** A profile that still carries
it is refused, with a sentence naming the variable and the keyring entry that replace
it — the migration is "delete the line" (`docs/secrets-design.md` §6).

### 3.15 ★ The project root of a session

A session belongs to a project, and a project is a directory — so the directory a round
works in is **per session**, not per process.

`agentkit/run/runtime.go:472` reads it at the **start of the round** (the root of the
project the session belongs to) and puts it into that round's context
(`fsx.WithProjectRoot`, `agentkit/fsx/context.go:25`). Two consumers read it from there,
and they must agree:

| Consumer | Where | What it does with the root |
|---|---|---|
| The prompt | `agentkit/run/input.go:260` | names it: `Project root: …` |
| The tools | `agentkit/fsx/fsx.go:311-381` | the write boundary, and the base of a relative path |

★ **Never bake a root into the filesystem backend.** The backend is built **once** and
shared by every round (`agentkit/build/snapshot.go:85`), so a root inside it is the root
of the last round that used it. ★ The context's root **replaces** the backend's own: a
session that works in another project must not be able to write into this one, and the
boundary is not widened — the shared extra roots (the uploads, the skills) stay writable
in every round.

★ **Outside a round**, ask the table: `projects.Registry.RootOf(ctx, sessionID)`. The
relation "session → project → directory" is domain logic and lives in the `projects`
package — the API layer only writes and reads the `projectId`.

★ **The root is read at the start of the round, and only there.** A project that moved
between rounds is picked up by the next one; the round that is running keeps the root it
began with.

### 3.16 ★ Choosing a directory on the server's machine

★ **The browser cannot tell a page where a chosen directory lives.** The File API hands
the page the **name** of the folder and the paths inside it; the File System Access API
hands it a handle with a name and nothing else. ★ The absolute path is the one thing the
page cannot get — and it is the one thing a project root has to be.

⇒ **The machine is asked.** openheron runs on the user's machine, so the server opens the
operating system's own chooser — the window a person would open by hand — and the path
comes back whole.

| | |
|---|---|
| The leaf | `agentkit/dirpick` — a **leaf**: it knows about processes and about three operating systems, and nothing about openheron |
| The endpoint | `POST /v2/fs/pick-directory` (`api/v2_dirpick.go`) |
| The client's half | `web/src/lib/projects.ts`'s `directoryPick` — the three answers, as a pure function |

★ **Three platforms, three commands.** Windows asks PowerShell for
`System.Windows.Forms.FolderBrowserDialog`, macOS asks `osascript` for `choose folder`,
and Linux asks `zenity` or `kdialog` — the first one that is installed wins, and a
machine with none is told so plainly (`ErrUnavailable` → 503).

★ **Three things the Windows call has to get right**, and each of them is a bug that
happened first:

- ★ **The script travels as `-EncodedCommand`** (base64 of UTF-16LE), not as `-Command`.
  `-Command` takes the rest of the command line and **re-parses** it, so a path with a
  space in it arrives as two arguments.
- ★ **The start directory travels in the environment**, not in the command line — for the
  same reason, and so that a path with a quote in it cannot become code.
- ★ **The output is UTF-8 without a byte-order mark.** A path may hold any character the
  keyboard can produce, and a home directory with a Chinese name is the ordinary case.

★ **A closed chooser is not a failure.** It is how a person says "not now", so it is its
own answer (`{"picked": false}`), and the field keeps what was typed.

★ **Only a local client may open it.** The chooser puts a window on the desktop of the
machine that runs the server: a remote caller would not see it, and would leave a window
behind on somebody else's screen. ★ It is also the only guard the endpoint needs — the
request starts a process on the host, and that must not be something anybody on the
network can ask for.

★ **The chooser is a seam** (`Server.SetDirectoryPicker`): the real one opens a **window**,
and a test may not do that on the machine it runs on.

### 3.17 ★ One current project, one value

★ **The interface names the project in two places** — the label under the input box and the
file list of the `@` mention picker — and they must **never disagree**. ⇒ They read **one**
value: `activeProjectId` in the store, which means "the project the composer works in".

| Surface | Reads |
|---|---|
| The label under the input box (`web/src/components/projects-dialog.tsx`) | `selectActiveProjectId` — the session's project first |
| The `@` mention picker (`web/src/components/composer.tsx`) | `selectActiveProjectId` |

★ **The conversation on screen owns that value.** `openSession` and `refreshList` copy the
session's project into `activeProjectId`: the conversation you are reading is where the
composer works, so the label follows it. ★ `refreshList` does it too because at startup the
session is opened **before** the list arrives — at that moment the session does not know its
own project yet.

★ **A session's project is immutable.** `PATCH /v2/sessions/:id` does not take a `projectId`,
so switching **leaves** a session that belongs to another project: the composer comes back
empty, the session stays in the sidebar with its history, and the next question opens a
session in the project that was picked. ⇒ That decision is a **pure function**
(`projectSwitch` in `web/src/lib/projects.ts`) — it is the only judgment in this story, and a
judgment belongs where it can be tested.

★ **A switch belongs to the moment where nothing is decided yet.** The button under the input
box is a **switch** on the empty page and a **label** on a conversation page: a session's
project cannot change, so the only thing a switch could do there would be to leave the
session. ⇒ `selectIsEmptyView` is the judgment, and it is a selector
(`web/src/lib/store/selectors.ts`).

★ **"Default Project" is a choice — and it is the fallback.** The dialog offers it — it is
the **first** row of the list — and the server accepts it (the session works in the default
project root), so `resolveActiveProject` keeps an empty id; **null** ("nothing was picked
yet") and a project the table no longer has both fall back to it. ★ It is not the first
project in the table: "Default Project" *is* the default project root, and the first project
is a directory the user did not pick for this conversation. ★ A refresh must not undo it.

★ **`startNewThread` lets go of the project too** (`web/src/lib/store/actions.ts`): the
project was the conversation's, so the composer comes back with **no** project — the button
says "Default Project", and the next session works in the default project root. ★ The
single-project mode keeps the scope: the process serves one directory, and there is nowhere
else to go. ★ `startThreadInProject` writes the project **after** it — the other order would
be undone by it.

★ **A new project goes through the same switch** (`createProject` → `switchProject`): the
project you just made is the one you work in.

The whole rule, in the design document: `docs/projects-design.md` §3.6.

★ The sidebar's own shape — its folders, its rows, the menu on a project, and the fold —
is `docs/sidebar-design.md`.

### 3.18 ★ The session's announcement channel

★ **The channel belongs to the session, not to a run.** `GET /v2/sessions/{threadId}/events`
is an SSE stream of **facts about the session**, and the facts outlive the run that
raised them. A run's stream closes with the run; an approval does not: the round ends,
the question stays, and the surface waiting on the question has no stream left to hear
that it was answered.

★ **Facts are notifications; the scan is the truth.** The truth is
`GET /v2/sessions/{id}/messages` and `GET /v2/sessions/{id}/runs`. ★ A client
subscribes **first** and scans after: whatever happened before the scan is in the scan,
and whatever happened after it arrives here.

| Fact | Frame | Payload |
|---|---|---|
| a round began | `run_started` | `run_id` `kind` |
| ★ **an approval is waiting** | `approval_pending` | `interrupt_id` `reason` `message` `tool_call_id` `tool_name` `arguments` `requested_by_agent` `subagent_run_id` `created_at` `run_id` |
| the approval was answered | `approval_resolved` | `interrupt_id` `approved` `reason` `run_id` |

★ **All three are CUSTOM frames.** AG-UI has no vocabulary for "an approval is
waiting", and its frames are about a **round** — while these three are about the
**session**.

★ **The channel has no terminal frame.** It ends when the client goes away, and the
client reads that as "come back to the scan" — not as "the session is over".

#### ★ Announce a fact only once it is durable

★ **A fact that names something the server cannot honour is a bug in the client's
hands.** So the order in `agentkit/run/bridge.go` is fixed:

1. write the approval to disk — a `writeHeldApproval` that fails announces **nothing**;
2. raise the barrier — the ledger's row becomes terminal (`waiting_approval`);
3. announce — `announceApprovalPending`;
4. release the slot.

★ **Announcing before the write would hand a surface a card that errors when it is
clicked** — an approval that was never persisted cannot be answered. ★ Announcing
before the barrier would let a surface show a card and then read a ledger that still
says "running".

★ **One fact per approval.** A card that carries several approvals is answered as one
thing, while the surface drops exactly one card per fact — so a bundle would leave a
card that never goes away.

#### ★ The card travels with the fact

★ **The payload carries the card's data, not just the fact that there is one.** A
surface that was not watching the round which raised the approval has no stream of its
own, so the tool name and the arguments exist nowhere else for it — and a card
without them is a card nobody can judge.

★ **Two spellings, one card.** The scan answers the same card in the REST spelling
(`interruptId`, `pendingApprovals`); the channel spells it in its own (`interrupt_id`).
★ The client translates **once**, in one place: `readInterrupt` in
`web/src/lib/session-events.ts`. ★ Do not add a second translation — a card that says
one thing on one surface and another thing on another is exactly the bug this rule
exists to prevent.

#### Adding a fact

| Step | Where |
|---|---|
| the kind | `contract/runevent.go` — a `RunEvent` kind |
| the announcement | `agentkit/run/announce.go` — a `publish` on the session's bus |
| the frame | `transport/transport.go` — `RenderSession` and an `emit…` |
| the client | `web/src/lib/session-events.ts` — `parseSessionFact` and `applySessionFact` |

★ **The client has to be able to say "I do not know this".** A frame it does not know
is not an error — the channel is a live path, and the server may add facts to it. ★
What must not happen is a frame that is **half** understood: an approval without an id
names no card, so it is dropped.

★ **The client merges by id.** The surface that asked for the round already saw the
interrupt on the run's own stream, and the channel says the **same** card — so a
second copy of it would be two cards for one question.

The whole rule, in the design document: `docs/api-v2-design.md` §7.

### 3.19 ★ The session's authorization mode

A session runs at one of three approval levels — `default` (ask), `trusted` (writes
inside the trusted paths do not ask) and `full` (nothing asks). The whole rule is in
`docs/authorization-design.md` (Chinese only). What a developer needs to know is **where
each fact lives**:

| Fact | Where it lives |
|---|---|
| the three names | `contract/authz.go` — `AuthorizationMode`, `ParseAuthorizationMode` |
| carrying it to the call | `agentkit/authz/context.go` — `WithMode` / `ModeOf`, `WithSessionWorkspace` / `SessionWorkspace` |
| where the session keeps it | `storage/filestore/session.go` — `state.json`'s `authorization` / `authorization_confirmed` |
| who reads it | `agentkit/run/runtime.go` — once per round, into the round's context |
| who judges a write | `agentkit/build/scope.go` — the trusted paths |
| the wire | `api/v2_authorization.go` — `PATCH /v2/sessions/{id}/authorization` |
| the interface | `web/src/components/authorization-picker.tsx` |

★ **The mode is read from the context, never from the agent.** Agents are pooled by
fingerprint and shared by every session, so a mode baked into one leaks into all the
others. ★ If you add a place that needs the mode, take it from the context — and if you
add a place that needs the **trusted paths**, ask `agentkit/build/scope.go`, not
`agentkit/fsx` directly: the path judgement is fsx's, but the **three roots** are the
gate's business.

★ **The gate has two wrappers and both must waive.** `WrapInvokableToolCall` and
`WrapStreamableToolCall` are the same gate reached two ways (`docs/pitfalls.md` §1.2) —
a waiver only one of them knows about leaves the shell unguarded.

★ **Fail-closed.** A call whose target cannot be read asks. A path that lands outside
every trusted path asks. The shell (`execute`) always asks below `full` — it can write
anywhere, so "inside a trusted path" is not a question a command line can answer.

★ **The MCP half is a declaration, not a judgement.** `mcps/<server>.yaml`'s `writes:`
names the server's own writers; the gate cannot read an MCP tool's arguments. ★ The
declaration is the user's configuration — openheron cannot verify that a server writes
only where it says it writes, exactly as with `allows:`.

★ **Full authorization is confirmed by the server.** `PATCH` without `confirm` gets
`409 confirmation_required`; the session remembers the confirmation, so the second
switch does not ask again. ★ Do not move that check into the client: a client that
forgot to ask would otherwise be able to grant full authorization by accident.

## 4. The frontend

### 4.1 The pure layers

| File | Responsibility | Dependencies |
|---|---|---|
| `web/src/lib/sse.ts` | SSE framing: cut a byte stream into events | **none** (zero imports) |
| `web/src/lib/events.ts` | AG-UI event decoding + reducer | `import type` only (erased at compile time) |
| `web/src/lib/store.ts` | **barrel**, re-exporting the below | see below |
| `web/src/lib/store/state.ts` | Type contract | `import type` only |
| `web/src/lib/store/selectors.ts` | Pure selectors + module-level empty constants | `import type` only |
| `web/src/lib/store/history.ts` | Rebuild session state from the REST history | `import type` only |
| `web/src/lib/store/events.ts` | Event routing inside the store | **`localStorage`** |
| `web/src/lib/store/actions.ts` | The zustand store itself + all async actions | **zustand**, `fetch`, `localStorage` |
| `web/src/lib/secrets.ts` | The secrets panel's pure layer: the status, the wording, the source label | `import type` only (erased at compile time) |
| `web/src/lib/projects.ts` | The projects' pure layer: the sidebar's grouping, and the rules the new-project form enforces | `import type` only (erased at compile time) |

★ **Be precise about this**: the genuinely framework-independent modules are `sse.ts`,
`events.ts`, `store/state.ts`, `store/selectors.ts`, `store/history.ts`,
`secrets.ts` and `projects.ts`.
`store.ts` itself **is a barrel**, and `store/actions.ts` owns the zustand instance —
so importing `store.ts` pulls in zustand, `fetch` and `localStorage` as well.

`store/events.ts` is not pure either: it writes `localStorage`
(`active-thread.ts`). Purity holds up to `store/history.ts`.

★ **Put new logic in these layers** and keep them pure — correctness is proven by
`bun test`, which is far faster than "changed the UI, now open a browser".

### 4.2 The shape of the reducer

`reduceEvent(state, event)` in `events.ts` is a **pure function**: old state in, new
state out. `handleEvent` in `store/events.ts` wraps it and deals with the "current run
key" (which turn an event belongs to, when several agents run in parallel).

`closeAllOpenParts` finishes every part that is still open (text, reasoning, tool
calls) when the stream breaks — without it the interface would show a spinner bubble
forever.

### 4.3 ★ Reference stability in zustand selectors

This is the easiest trap in the frontend; it shows up as a
`Maximum update depth exceeded` white screen.

**The rule: a selector must return a reference-stable value.**

```tsx
// ✗ allocates a new array on every call → Object.is always says "changed" → endless re-render
const selectMessages = (s: State) => s.convo?.messages ?? []

// ✓ a module-level empty constant
const EMPTY: Message[] = []
const selectMessages = (s: State) => s.convo?.messages ?? EMPTY
```

`web/src/lib/store/selectors.ts` uses exactly this pattern: `EMPTY_MESSAGES` (:26),
`EMPTY_INTERRUPTS` (:27), `EMPTY_CONVERSATION` (:28) and `EMPTY_ATTACHMENTS` (:62).

★ **Never write `?? []` in a selector** — allocating a new array makes the snapshot
always look "changed". A selector that returns an array should be paired with
`useShallow`.

### 4.4 ★ Feature memo: virtualizing long conversations

★ **This is a memo, not a to-do.** It records what we know we want, why, and
what has to be true before it is worth doing. Nothing in the tree depends on
it.

**The problem.** A conversation with hundreds of messages renders hundreds of
DOM rows. Each row holds parsed markdown, a tool card, a reasoning block. The
browser's layout and paint cost grows with the row count, and the scroll
container has to lay the whole list out whenever anything inside it changes.

**What is already done** (and why virtualization is not the first move):

| Done | What it removed |
|---|---|
| the frame batching in `web/src/lib/api.ts` | one state update per token → one per frame |
| `memo` on `MessageRow` and `MessageParts` | every row re-rendering per token → only the touched one |
| the `ResizeObserver` in `web/src/components/message-list.tsx` | one forced layout per render → one per content growth |
| the memoized `MarkdownText` | the markdown of the *finished* messages being re-parsed |

★ What is left is the DOM itself: the rows exist, they are just not re-rendered.
A list of 500 finished rows costs layout and paint once per change, not once
per token — which is usually good enough.

**The proposal.** Virtualize the list: render only the rows in the viewport
(plus a small overscan), and keep the total height with spacers. The obvious
choice is `react-window` — it is small, it does one thing, and it is not a
framework.

**What has to be true first** — these are the reasons it is deferred, not
implementation details:

- ★ **The "stick to the bottom" behaviour must survive it.** The scroll
  container pins itself to the newest message while the user is at the
  bottom, and lets go the moment they scroll up
  (`web/src/components/message-list.tsx` — `pinnedRef`). A virtualized list
  has to preserve that, including the case where the newest message arrives
  while the user is reading something older.
- ★ **The row height is not known in advance.** The rows contain parsed
  markdown, code blocks with syntax highlighting and collapsible tool cards —
  their heights change with their content and with the user's clicks. A
  virtualizer that assumes a fixed height will jump. The measurement pass
  has to re-measure on every content change, which is the expensive part
  that virtualization was supposed to avoid.
- ★ **The tool cards and the reasoning blocks fold.** A collapsed card is
  short; an expanded one is tall. The height cache has to be invalidated
  when the user folds one.

**Acceptance.** A conversation with 500 messages must stay responsive while a
turn streams — measured as: the frame rate does not drop below 30fps during
the stream, and the time between two tokens and their appearance stays under
100ms. Today the equivalent check is the scroll spec
(`web/test/e2e/scroll.spec.ts`).

**How to measure before doing it.** React DevTools' Profiler, recording one
long conversation while a turn streams. The three numbers to look at: the
commit duration of the message list, the layout count, and the time spent in
`MarkdownText`. If the layout count is low and the commit duration is small,
the DOM is not the problem and virtualization would buy nothing.

### 4.5 Build and embedding

- `vite.config.ts`: `@` → `src`; dev port `5173` (`15173` in test mode),
  `strictPort: true`; `/v2` is proxied to `OPENHERON_API_TARGET`.
- `web/dist` is embedded into the binary with `go:embed` (`main.go`, at the repository
  root — the pattern resolves against the package directory, so it cannot live in
  `webui/`; that package serves the embedded files).
- `task build` builds the frontend first, then the Go binary.

### 4.6 ★ The layout tokens and the theme

★ **The width of the chat is one token, not a number repeated in six places.**
`web/src/index.css` defines three:

| Token | What it is |
|---|---|
| `--chat-column` | the column the conversation lives in (64rem) |
| `--prose-column` | the **measure** of running text that is read on its own (46rem) |
| `--welcome-column` | the width of the **welcome page** — one question, not an answer (52rem) |
| `--chat-gutter` | the space on both sides of the column |

★ The conversation is **that column**, and the text in it **fills** it. The prose used to stop
short of the column's right edge while the user's bubble sat on that edge — so on a wide
screen the answer looked pushed to the left and the right half of the window stayed empty.
⇒ The cap left the message. What is left is a **measure** for what is read **on its own** — a
**document** (the file preview), where running text is read alone and a paragraph of sixty
characters is a hard read. ★ That is why `markdown.tsx` carries two classes: `FILL` for a
message, `PROSE` for a document.

★ The **welcome page** has a width of its own (`--welcome-column`, `web/src/app/shell.tsx`):
that page holds one question, not a long answer, so at the column's width the box stretched
across half the window. ★ The whole block narrows with it — the mark, the line of copy and
the line of facts under the box — because narrowing only the box would leave that line
sticking out on both sides of it.

★ **The welcome column stays above 48rem, on purpose.** The line of facts under the box
drops its names below that width: the project and the authorization mode become icons with
tooltips. ★ The welcome page is the **first** screen — the project is what the conversation
works in, and the authorization mode is a decision about what the agent may do on its own —
so those two have to be readable there. ⇒ 52rem: narrower than the conversation, wide enough
for the line under the box to keep its words.

★ A table has **two** limits, and they answer different questions: a **floor** of 7rem per
column is what makes a table of many columns overflow and scroll inside its own wrapper, and
a **ceiling** of 28rem per cell is what makes a long sentence wrap inside its cell instead of
stretching the table. ★ A table with no ceiling is a table as wide as its longest cell, and a
cell with no floor is a column squeezed into a sliver.

★ The **theme** is decided **before the first paint**, by a script in `web/index.html`, and
read from one place — `web/src/lib/theme.ts`. A component that needs it subscribes with
`useSyncExternalStore`; the settings editor's CodeMirror theme follows it too, so a switch
while the editor is open repaints it.
★ The CodeMirror editor is given `theme="none"` on purpose: the library's default is
`theme="light"`, which paints the editor **white**, and that rule sits **after** ours in the
stylesheet — so it won, and the dark theme had white text on a white background. The editor
takes its colors from the app's tokens instead.
★ The light and the dark palette are **the same token set with two values**, so a color that
exists in one exists in the other — and a hard-coded `sky-500` in a component is a bug: the
status colors are `--info`, `--warning` and `--success`.

### 4.7 ★ An entry's position is part of its identity

★ **React identifies the children of a component by position, not by key.** A child
that moves from index 1 to index 2 is a **different** child: React unmounts the old
one and mounts a new one, and everything local to it is lost.

That is not a theory — it is what the project dialog did. `ComposerMeta` renders the
line under the input box, and its content **changes shape** with the agent's state (a
skeleton, an error, the badge). The project button was that line's extra child, so the
moment the shape changed the button was unmounted and remounted — and the dialog's
`open` state went with it: **the dialog closed itself** right after the first project
was created, with no error and no failing request.

★ **The fix is to pin the position, not to hunt the trigger.** The content goes into
one wrapper and the extra child sits beside it, so its index never changes:

```tsx
// ✗ the action's index moves with the branch
return (
  <>
    {loading ? <Skeleton /> : <Badge />}
    {action}
  </>
)

// ✓ one shape: the content is wrapped, the action is always the last child
return (
  <>
    <div className="contents">{body}</div>
    {action}
  </>
)
```

`web/src/components/composer-meta.tsx` takes the extra child as an `action` prop, and
`web/src/components/composer.tsx` passes the project button as it. ★ `contents` is what
keeps the wrapper out of the layout: the wrapper has no box of its own, so the gaps and
the wrapping are still the row's.

★ **The same trap waits in every place where a component renders a conditional
child.** A dialog, a menu or an open popover holds local state, and that state is the
first thing a remount takes away.

### 4.8 ★ A key the platform handles: ask it, do not compete with it

★ **Escape is the platform's key inside a dialog.** Radix listens for it on the
document in the **capture phase**, and the capture phase runs **before** React's
handlers — so `preventDefault()` in a component's `onKeyDown` arrives too late to
stop the dismissal.

★ The one place that can still say no is the **`onEscapeKeyDown` prop**: Radix asks
it before it looks at `defaultPrevented`.

```tsx
<DialogContent
  onEscapeKeyDown={(e) => {
    // ★ While a field is being edited, Escape cancels the edit and not the
    //   dialog — and this prop is the only place that can say so.
    if (editing !== null) e.preventDefault()
  }}
>
```

★ **The general rule**: when the platform owns a key, use the hook it offers rather
than fighting it from the inside. A `preventDefault` in a handler that runs *after*
the platform's is a line of code that looks like it should work — and does not.

### 4.9 ★ The interface's language

★ **The copy is a catalog, not a string in the code.** Every entry in
`web/src/lib/locales/parts/` carries its English and its Chinese side by side:

```ts
export const composer = {
  "composer.input.placeholder": { en: "Send a message...", zh: "" },
} as const
```

⇒ A sentence is written **once**, in one place, in both languages. The key set is a
**type** (`MessageKey` is `keyof typeof catalog`), so a key that does not exist is a
**compile error** where it is used — not a hole in the interface at runtime.

★ `zh: ""` means **not written yet**: the interface falls back to the English, and
`web/test/i18n.test.ts` counts how many sentences are still missing.

★ **How to add a string**: add the entry to the part file of that surface (both
languages), then use it in the component:

```tsx
const t = useT()
…
<button title={t("composer.input.placeholder")}>{t("composer.input.placeholder")}</button>
```

★ **Two checks run in CI** (`web/test/i18n.test.ts`): no key that nothing reads, and no
English written straight into a component. ★ A sentence written into the component cannot be
translated — that check is what stops it.

★ The pure functions in `lib/` that produce copy (the tool titles, the authorization
modes, the thinking label) cannot use a hook — a hook would make them impure — so they
**take the translator as an argument**: `toolTitle(name, t)`. The caller passes the one it
has. ★ A language that has not written the string yet falls back to **English**: a rough
edge is better than an empty space.

★ **The language is decided in one place** (`web/src/lib/i18n.ts`): the stored preference
first, then the browser's language, then English. A stored preference beats the browser —
the user said which language they want, and the browser is only a guess. The choice also
lands on `<html lang>`, because a screen reader pronouncing Chinese with English rules
gets the pauses and the word breaks wrong.

★ **The runtime stays English in every language** (AGENTS.md): the sentences the server
sends are the server's English, and the interface shows them as they are. Model output,
tool names and the hand-written timestamp format are not translated either.

★ **The tests pin the language once**: `web/playwright.config.ts` sets `locale: "en-US"`,
so `navigator.language` is English and the specs that assert the English copy keep
passing. ⇒ Without that line, a developer whose browser is Chinese sees the whole suite
go red.

## 5. Testing

### 5.1 Port and state isolation

**Different ports do not mean different data.** openheron writes its sessions under
`<openheron-root>/state/`, so a test writing there pollutes the real history. The test
instance names its own openheron root (`.openheron-test/`), its own config root
(`.openheron-test/configs/`), its own data dir (`.openheron-test/state/`) and its own
project (`.openheron-test/project/`) — and since the config root
**never searches upwards**, it structurally cannot reach the repository's copy.
**Ports and state must be isolated together.**

The ports live in `.env.test` at the repository root (committed):

| | Development | Test |
|---|---|---|
| openheron itself | :8080 | **:18099** |
| Vite | :5173 | **:15173** |
| E2E fake backend | — | **:18180** |

To change a port, change only that one file.

### 5.2 Commands

| Command | Covers | Requires |
|---|---|---|
| `task test` | All of Go (`go test ./...`) | — |
| `task test-race` | The same suite under the race detector (`go test -race -count=1 ./...`) | — |
| `cd web && bun run test:unit` | The pure layers (reducer / framing / store / highlighting) | — |
| `task test-e2e` | A real browser + a deterministic fake backend | nothing (it brings its own fake backend) |
| `task smoke` | Real-backend integration: SSE framing, history replay, approval wiring | **the test instance running, and a reachable model** |
| `task lint` | Go vet + gofmt + oxlint + tsc | — |
| `task lint-go` / `task lint-web` | The two halves of `task lint`, for a job that only has one toolchain | — |
| `task check` | `lint` + `test` — run this before committing | — |
| `task install-hooks` | Install the pre-commit hooks (gitleaks + gofmt) | `pre-commit` |

To start the test instance:

```bash
task test-env-backend   # foreground, :18099, its own config + its own session directory
task test-env-reset     # only rebuild the test directories, do not start
task test-env-sync      # ★ must be run after you change the development-side agent definitions
```

★ **`task test-env-sync` is mandatory, not optional** — the test instance's
`agents/ llm/ tools/ skills/` are **copied** from the development side, so change an
agent without syncing and you are still testing the old definition.

★ **The smokes need a model that answers.** They run a real turn against the
test instance, and the test instance's `llm/` points at a local endpoint. If
that endpoint is down or slow, the smoke fails — and the failure looks like a
protocol bug rather than a missing model. **Check the endpoint first**
(`curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:1234/v1/models`) and
skip the smokes until it answers.

Individual smoke scripts (they connect to :18099 by default, so **you do not write
`OPENHERON_BASE` yourself**):

```bash
cd web && bun run smoke:interop            # SSE framing, concatenation, history hydration
cd web && bun run smoke:no-undefined-url   # no malformed URLs are emitted
cd web && bun run smoke:hitl               # the approval resume path works
cd web && bun run smoke:config             # config_write's approval round trip (see (8) below)
```

★ **One check is not hermetic, and it is opt-in.** The HTTP tool's `proxy:` key can only be
proved against a real proxy: a fake one proves the plumbing, only a real one proves the
**route**. So the check lives behind an environment variable and the suite skips it:

```bash
OPENHERON_TEST_PROXY=http://127.0.0.1:7890 go test ./agentkit/build -run TheProxyKeyAgainstARealProxy -v
```

It fetches one target twice — once through the proxy, once directly — and **two different
egress addresses** are the proof that the request really went through the proxy. It also
checks the rule the setting exists for: a private target is refused without a proxy and
handed to the proxy with one. And it fetches the target once more through `proxy: auto` —
the same environment route the default uses — which has to reach the same proxy. The
explicit `none` route stays direct.

### 5.3 Go unit tests

`go test ./...` runs over every package; **26** of them carry tests. The
contracts are pinned mainly here:

| Package | Contract it pins |
|---|---|
| `agentkit/spec` | Config root resolution, strict frontmatter decoding, depth validation, cycle detection, write gates |
| `agentkit/build` | Tool assembly, the allow/ask tier table, the gate, topology, nested resume, the skill scope, **the per-agent fingerprint and the pool's `(name, fingerprint)` key**, the impact query, and the mark-then-rebuild promise |
| `agentkit/run` | Input construction (a sub-agent's messages do not mix into the parent's history), event bridging, **the tree an interrupted round is pinned to**, and the drain that ends a round only after the agent's stream closed |
| `api` | Routing, SSE frames, the error envelope, `threadId` being required |
| `kb` | Indexing, scoring, the catalog format (including legacy Chinese header compatibility) |
| `storage/filestore` | Append writes, atomic rewrites, checkpoints, pending-approval persistence |
| `transport` | Event types, attribution, per-agent usage accounting |
| `initcfg` | The completeness of the factory templates |
| `agentkit/fsx` | The write boundary (including symlink escapes), **the round's project root that replaces the backend's own**, the `ls`/`glob`/`grep` caps, absolute glob patterns, the built-in search engine that stands in for `ripgrep`, and **the configuration gate a write inside the config root goes through** |
| `projects` | The project table: the write lock, the re-read before a write, **the session's project root**, and the rule that a session is never moved between projects |
| `agentkit/shell` | Which shell the `execute` tool runs commands with, and the dialect the tool's description tells the model |
| `agentkit/imaging` | The attachment's picture path: what is resized, what keeps its format, and the EXIF orientation that turns a phone photo upright |

★ **Run the race detector too**: `task test-race` (`go test -race ./...`). The plain
  suite is green while the detector is red more often than one would like — a race
  needs two goroutines to meet, and the plain suite does not care when they do.
  The three production races it caught (2026-11-06) were all the same mistake:
  **the lock was there, and one path did not go through it.** A mutex in the middle
  of a struct reads as "it guards the fields below it", and that reading is how
  `FileSession`'s identity fields ended up outside the protection. ⇒ When you add
  a field to a type that has a lock, write down what the lock covers — next to the
  lock — and make every read and write of that field go through it.

### 5.4 The knowledge-base corpus convention (`docs/`)

The `kb` package's corpus **is this repository's `docs/`** (`repoCorpusDir` in
`kb/corpus_test.go`; override it with `OPENHERON_KB_CORPUS`). So the markdown documents
under `docs/` have to satisfy the extraction contract:

| Requirement | Rule |
|---|---|
| **Has a title** | Line 1 is `# Title` |
| **Has a summary** | One of three: a `description:` field in the frontmatter / a TLDR section under the title (`一句话` `tldr` `summary` `概要` `摘要`) / a **contiguous blockquote right after the title**, `> ...` |
| **Section line numbers are valid** | Every section's `Line` must fall within the document's line count |
| **Sections are not truncated** | The section count must stay under the hard cap (exceeding it is recorded in `SectionsTruncated` and fails the test) |

★ The documents in this repository open with a **blockquote** (the same shape the
upstream documents use):

```markdown
# Title

> One sentence saying what this document covers.
> A second sentence may continue in the same blockquote.
```

★ **This is a hard rule for every document under `docs/`, and the corpus is bigger
than the bilingual set.** `docs/` holds **six Chinese-only design documents** — the
configuration system, the runtime, the tools and integrations, the interface and its
resources, the secret system, and the pitfall register — next to the **four bilingual**
ones (the README lives at the repository root). ★ A Chinese-only design document has no
English twin (AGENTS.md says so), and that is **not** an exemption: the extractor reads one
document at a time, and the Chinese one has to yield a title and a summary on its
own. ★ A document that opens with a plain paragraph **yields no summary** —
`TestExtractAgainstRepoDocs` then reports
`no summary extracted; §6.1 promises every doc in this corpus yields one`.

★ The upstream recall record (`TestRealCorpusRecallMatchesTheV1Record`) is **guarded by
the corpus's identity**: `kb-design.md` present means this is the upstream design
corpus and the record must hit; absent means a different corpus, the record does not
apply, and the case skips loudly (not silently).

★ The corpus holds both language versions of each document. Each of them must satisfy
the contract on its own — the extractor does not read one language to help the other.

### 5.5 Frontend unit tests

`cd web && bun run test:unit` (`bun test test/*.test.ts`) — **32 test files, 405
cases**, covering the pure layers: `sse.ts` / `events.ts` / `store/` / `highlight.ts` /
`thinking.ts` / `turns.ts` / `approval.ts` / `settings-store.ts` / `projects.ts` and friends.

★ **The client keeps no configuration rules at all.** It used to: a copy of the
partition table, the tools/ file whitelist, the MCP server-name pattern, and a per-key
scan of every file, written when validation was synchronous. The server has always known
the line numbers — yaml.v3 reports them — so the copy earned nothing but drift, and it
had drifted (`corpus` where the loader says `corpus_dir`). `settings-validate.ts` is now
string shaping and rendering: `issueLine`, `suggestPath`, `resolveTemplate`.

★ **What replaced it is a round trip with a stamp.** An edit schedules one question 250 ms
after the typing stops (`web/src/lib/settings-store.ts:269` `scheduleValidate`), and a
save asks again immediately and cancels the pending one. Every reply is stamped
(`:42` `validateSeq`): a reply that is no longer the newest, or no longer about the
selected file, is dropped — otherwise the slower of two answers wins, which is the one
about text the user has already changed.

★ **A rule that was the client's moved to the server rather than disappearing.** An
agent's `reasoning` level is checked against the model's declared vocabulary in
`agentkit/spec/load.go:814-835` `checkReasoning` — where every file passes, not only the
edits made in the settings editor. ★ Deleting a client rule is only a simplification if
the server already has it; that is the question to ask of the next one.

★ `store.test.ts` exercises the **whole zustand store**, so it stubs
`globalThis.localStorage` and `globalThis.fetch` before running
(`store.test.ts:35-91`). Bun has no `localStorage` of its own; without the stub it
explodes.

★ Event replay and history hydration **must converge on the same state** —
`store-parity.test.ts` pins exactly that, plus a block of "known differences, pinned,
do not touch" assertions.

### 5.6 E2E

`task test-e2e` → `playwright test`, **21 specs, 271 cases**: `agents` `approval-recovery`
`attachments` `authorization` `chat` `compaction` `composer-autocomplete` `composer-meta` `history`
`mcps` `motion` `multi-agent` `operations` `projects` `reattach` `scroll` `secrets` `session-busy`
`session-events` `settings` `theme`.

Playwright starts two servers itself (`webServer` in `playwright.config.ts`): the fake
backend (`web/test/serve.ts`) and Vite (`--mode test`).

The configuration is **one worker, no retries** (`workers: 1`, `retries: 0`,
`fullyParallel: false`) — the E2E suite shares one fake-backend state, and running in
parallel would cross-contaminate.

The fake backend (`web/test/fake-server.ts`, 1300+ lines) creates determinism through
**scenario scripts**: 19 named scenarios (`simple` `approval` `approvalMulti`
`streaming` `multiAgentStream` `error` `slowRun` …) selected with
`POST /__fake/scenario?name=…`, and `POST /__fake/reset` restores threads, settings
and the request log before every case. Thread ids, timestamps and marker strings are
all hard-coded constants.

★ The `slowRun` scenario **deliberately never closes the stream** — it is there to
exercise "how does the interface behave when the stream stalls".

### 5.7 ★ Traps to avoid

**(1) E2E uses the fake backend; do not switch it to the real one.** The real backend
depends on the model cooperating, so a failure cannot tell you whether the interface is
broken or the model misbehaved; turn on `retries` and failures become noise that nobody
reads after the third round. Protocol-level verification against a real backend is
`task smoke`'s job — the two are complementary.

**(2) Let a busy port fail loudly.** `reuseExistingServer: false` in
`playwright.config.ts` and `strictPort: true` in Vite are both deliberate: reusing the
development vite makes E2E "all green" while the browser is talking to the real
backend, and `OPENHERON_API_TARGET` was never injected. **Do not "save time" by
changing it to `!CI`.**

**(3) A force-killed Playwright leaves an orphan holding the port.** The next run
reports `already used`, and that is not a broken configuration — clear the process
first.
★ Do not clear processes **while E2E is running**: one `pkill -x vite` kills the
webServer the current run is using, while Playwright is still waiting for its health
check — which shows up as "the port never comes up, the test hangs at startup". Stop
the test first, then clean up.

**(4) Use `pkill` with `-x`, not with `-f`.** `-f` matches the full command line, so it kills
the very shell running the command (whose command line contains that string).
★ `ps | grep | kill` is the same disease. To kill by name, use `pgrep -x <name>`.
★ When a process name exceeds 15 characters the kernel truncates `comm`, and then `-x`
no longer matches — find the PID by port (`ss -ltnp`) and kill them one by one.

**(5) Put long-running work in a background task, not the shell's `&`.** A background
process does not survive the tool call, which shows up as "it ran for a while and then
vanished" or "the port never came up" — and the log holds only the first line, so
nothing tells you who killed it.

**(6) ★ A one-shot measurement measures the wrong moment.** The composer switches
layout when the conversation renders, which is later than the send that triggers
it. Measuring right after the send catches the composer **before** it moves, and
then "after > before" is false for a composer that has not moved *yet*. It passes
on a fast workstation and fails on a CI runner — which is how a timing bug in a
test looks like a flaky test.
★ Measure with `expect.poll`, the way the neighbouring layout assertions do it:
it waits for the state instead of guessing when it arrives.

**(7) `smoke:hitl` is flaky — roughly 1 in 5.** It depends on the model *choosing* to
call `write_file` in order to trigger an approval. That is the model's freedom, not a
code regression; the script retries, and when nothing triggers it **reports an error
explicitly** rather than pretending the wiring is broken.
★ It has a **precondition**: the agent that actually calls the tool must have
`write_file` in the `ask` tier — ★ that is the **default**: no file names it in an
`allows:` list — **and** the agent's own `tools:` list must name it, or the tool is
not in the agent's tool set at all. With the tool out of reach there is no approval to
trigger.
★ Do not look at `main` for this. The factory configuration gives `main`
`tools: [ls, read_file, glob, grep, task, write_todos]` — the readers and the
delegation tool, no writers — but `main` only orchestrates: it **delegates** the work
to `task`, and `task`'s `tools:` list names `write_file`, which is in the `ask` tier —
so the approval fires anyway. Measured event stream:
`TOOL_CALL_START name=task` (a sub-agent is invoked as a tool), then
`TOOL_CALL_START name=write_file subagentRunId=task`, and the interrupt's
`subagentRunId` is `task` too.
To check whether a tier is reachable, look at **each** agent's effective tool table:
`GET /v2/agents` and `GET /v2/agents/task` report the tier and the reason per tool.

**(8) `smoke:config` needs a configuration that could not ship as a default.**
`config_write` is absent from every template on purpose — handing an agent the pen that
edits its own configuration is a decision — so no shipped agent can call it, and the
smoke's turn would have nothing to trigger. The script therefore **checks its own
precondition first** and exits `2` with the line to add, instead of looking flaky:

```yaml
# .openheron/agents/main.md
tools: [..., config_write]
```

then `task test-env-sync`. ★ It refuses to run when `config_write` is **not** in the
`ask` tier either: an allow-tier `config_write` would have written the file without an
approval, which is the one thing the smoke exists to catch. The tier comes from the file
that owns the family — `tools/config.yaml` — so the smoke needs that file to leave
`config_write` out, and it says which line to change instead of reporting a broken
wiring. That is also why the target is `task smoke-config` and not a step of `task smoke`
— it can never pass on a default install.

★ It puts the tree back: the probe file is deleted through the API at the end, and the
script asserts it is gone. A smoke that leaves an agent file behind changes what the
next run tests.

**(9) Changing the interface requires browser verification.** "I changed it and the tests
are green" is not evidence — script-level tests cannot see the rendering layer.

### 5.8 ★ The cost benchmark

`benchmarks/` measures what the multi-agent topology costs against one strong
model doing the same work. It is a measurement with assertions, not a unit
test: the runner sweeps the arms, and `analyze.ts` checks the result.

```bash
# the server, pointed at a scratch config root and a scratch project root
./bin/openheron --config-root $PWD/.openheron-bench --default-project-root $PWD/benchmarks/out/work

# the sweep: --arm and --task take comma-separated lists
bun run benchmarks/run.ts --base http://127.0.0.1:18099 \
  --config $PWD/.openheron-bench --work $PWD/benchmarks/out/work \
  --arm a2-max-parent-flash-workers-cited,b-max-solo \
  --task write-a-file,two-file-change,add-a-method-to-three-types --repeats 3

# the analysis: per-phase costs, medians, ratios — and the assertions
bun run benchmarks/analyze.ts --report benchmarks/out/report.json --config $PWD/.openheron-bench
```

★ **Three things about it that are easy to get wrong.**

**(1) `--work` is scratch, and the fixture tree is the source.** The runner
wipes the work directory and copies `benchmarks/fixtures/work/` into it before
every task, so every task starts from the same tree and the checks read the
files the agents left behind. Pointing `--work` at the fixture directory
destroys the fixtures; the runner refuses to start if you do.

**(2) The cost is priced by the model the agent ran on, not by the one the
arm table says it should run on.** The transcript carries it per message — the
agent's name is on the message and the model is in its metadata
(`api/v2_convert.go`). Read that, not the arm table: the arm table is the
fallback for the rare case of one agent running on two models, and that case
is reported (`modelConflicts`) rather than priced silently.

**(3) A run that never finished is not a free run.** The provider bills every
call it made, including the ones that never came back — those produce no
message, so no local accounting can see them. A failed run's cost is a
**lower bound**, and the report marks it `costIncomplete`.

★ **And one trap:** the connection subscribes to the run; it does not consume
it, so **a client that gives up leaves the run going** (`api/v2_run.go`). The
runner therefore calls `POST /v2/sessions/{id}/abort` when it times out —
without that, the sweep keeps paying for calls whose answers nobody reads.
The abort is idempotent, so it is safe on a run that already ended.

★ `--repeats 3` is the minimum for a claim: the model is stochastic, and a
single repeat moved by 2× on the same task. Report the **median**.

The findings, the price table's verification against the provider's bill, and
the two shapes the benchmark measures are in `benchmarks/README.md`.

### 5.9 Secrets in the repository

Two layers, because they see different things:

| Where | What it scans | When |
|---|---|---|
| The pre-commit hook | The **staged** diff | On every commit, locally |
| The `secrets` CI job | The **whole history** | On every push and pull request |

★ The hook is the cheap one, and it is the one that stops a key from being
written. The CI job is the one that finds what the hook cannot: a secret that was
committed before the hook existed, or on a machine without it.

Install the hooks with `task install-hooks` (it needs `pre-commit` — `pipx install
pre-commit`). The gitleaks revision is **pinned** in `.pre-commit-config.yaml`, so
a new upstream rule cannot turn every commit red on a day nobody touched the
security setup.

★ **The configuration tree holds no secret at all.** The key lives in the keyring or
in the environment (§3.14), and the `api_key:` line is retired — so a provider profile
carries a *name*, never a value. ★ That is why the scan is the second line of defence
rather than the first: the tree cannot hold a key to begin with.

★ The rules are not loosened. When gitleaks reports something that is not a
secret, the fix is a **narrow path allowlist** in a `.gitleaks.toml` — a path
that is known to hold fixtures, not a regular expression that matches "anything
that looks like a key". A broad allowlist is a hole with a config file on it.

★ **The report is redacted** (`--redact`): the log says where the finding is, not
what the secret is. A CI log is not a place to print a live key.

★ **The CI job runs the binary, not the action.** The gitleaks **action** runs a
licence check — fine for an organisation with a licence, a step that only gets in
the way for the rest. The scanner itself is MIT, so the job downloads the release
binary and runs it. ★ The **checksum is pinned too**: a binary fetched over the
network without one is exactly what this job exists to catch, so the job would
be the first place a substituted binary gets noticed.

★ **The escape hatch is `SKIP=gitleaks git commit`** — for the emergency case,
where the finding is not a secret and the rule needs fixing first. The CI job has
no escape hatch: that is the point of having it.

★ **What the CI job's range actually is.** The scan is
`git log -p -U0 --full-history --all --diff-filter=tuxdb` — every ref the
checkout holds — and the checkout holds a lot: `fetch-depth: 0` is "all
history for all branches and tags", and a pull request is checked out as its
merge commit, whose parents are the branch's own commits. A merge commit has no
diff of its own, so the commit *count* gitleaks reports is lower than the
commit count git reports; the content is scanned either way, because it
arrives with the parents.

★ **Do not add `--log-opts`.** It REPLACES that command with the arguments you
give it, and `--all` is not among them: the scan silently narrows to the
commits reachable from HEAD (`gitleaks/sources/git.go:93-94` — upstream's own
source, at the pinned revision). A narrower scan that still passes is the worst
kind of gap — so the flag stays off unless someone measures that the default
misses something.

## 6. Troubleshooting

| Symptom | Check first |
|---|---|
| Startup reports a missing configuration | The `config root` line in the startup log — it prints the root actually used and the project root |
| A config change does not take effect | Is that partition hot-reloaded? `llm/` `agents/` `tools/` `mcps/` `skills/` are hot; `server/` needs a restart |
| Startup fails with `disabled_tools` was renamed to `tools` | ★ The two mean **opposite** things — one removed tools, the other names them. Delete `disabled_tools` and list the tools the agent should have in `tools:` (`agentkit/spec/load.go:127`) |
| A notice says `tools` names MCP tools | ★ `tools` does not name MCP tools, and `mcps:` is what mounts a server **and** grants its tools: drop the `mcp__*` lines and put the server in `mcps:` (`agentkit/spec/load.go:982-1012`) |
| An agent cannot call an MCP tool | Is the server in that agent's `mcps:`? Mounting **is** the grant — the agent's `tools:` list has nothing to do with it (`agentkit/spec/decl/decl.go:164`) |
| A notice says `tools` names a tool that does not exist | The built-in tools are the ones in `decl.BuiltinToolNames` (`agentkit/spec/decl/decl.go:383`); a provider's tool exists only when its file under `tools/` is written |
| A notice says `tools` names the `skill` tool but `skills` is empty | The configuration is legal but self-contradictory: name the skill in `skills:`, or drop `skill` from `tools:` |
| An agent cannot call a tool | `GET /v2/agents/:agentId` for the effective tool table; then read the tool's `reason` — `tools`, or the default `ask` tier, which asks |
| An agent has **no** tools at all | ★ The tool list is an allow-list and it **defaults to none**: an absent `tools:` means no tool. List the tools the agent should have |
| A leftover `policy/` directory still seems to carry your old tiers | The partition was retired: the tiers live in the files that provide the tools, and the default tier is `ask`. The startup log says so — the notice lands in `deferred` |
| `reasoning` seems to do nothing | Is that tier declared in the model profile? An undeclared tier is a load-time error, not a silent no-op |
| The editor blames the file you are editing for a problem in **another** file | ★ Every issue names the file it is about (`Issue.Path`), and the editor shows another file's issue under **that** file's name — as a link that opens it. ★ But the tree has to load: a broken file anywhere still refuses the save, so fix that file first |
| An approval cannot resume | Is the checkpoint still there? Check `pendingApprovals` on `/v2/sessions/:id` |
| White screen + `Maximum update depth exceeded` | Is some selector returning a new array/object? |
| E2E reports `already used` | An orphan from the previous force-killed run holds the port; clear it and retry |
| The event stream is incomplete | Did the SSE sink break? **Keep consuming** the stream, or the history will be missing |
| Startup fails with `api_key` is no longer read | ★ The retired line is still in the profile — delete it. The message names the variable and the keyring entry that replace it (§3.14) |
| A provider has no key | `GET /v2/config` → the provider's `keySource`; `openheron secret list` says which of the two places is in force (§3.14) |
| The Secrets tab says the keyring is not available | ★ The machine has no keyring (on Linux, no Secret Service over D-Bus) — the environment still works (§3.14) |
| The terminal shows no address | ★ It travels the notice route: the line reads `the server serves on url=…` — and neither `log.file` nor `log_level` hides it (`docs/runtime-design.md` §4.4) |

★ **Archive before you present** — after the SSE sink breaks, stop rendering but keep
consuming the event stream; otherwise `Outcome.Intermediates` is incomplete and the
history loses entries.

## 7. Known issues

Written down so the next person to hit one does not have to rediscover it. **These are
the current state of the code, not a to-do list** — fixing one is a separate change.

| Symptom | Where | Explanation |
|---|---|---|
| **Usage on a live stream is not accounted per agent** | `contract.Usage` has no `byAgent` field; the frontend's `toUsage` at `events.ts:552` maps only flat counts | `usage.byAgent` **exists only with history hydration**. So in a fresh turn the agent filter's tooltips show no cumulative token counts — they appear once you reload (pulling history). The **context occupancy** is live (§3.7): it arrives as its own `context_usage` event. E2E missed the gap because it tests a **seeded history thread**. |
| **A broken SSE stream does not reconnect** | `web/src/lib/api.ts` | A broken stream is simply broken: it goes to `onError` → the error panel, and the user has to resend. There is no reconnect and no resume-from-offset. |
| **The conflict dialog does not show the on-disk version** | `web/src/components/settings/conflict-dialog.tsx:20-25` | It shows only your stale `baseRevision` plus a hard-coded "changed by someone else", and **never fetches the disk version**. There is no "overwrite anyway" button either — "Keep editing" merely clears the conflict marker, so the next save resends the same stale revision and conflicts again. |
| **Four runtime dependencies sit in `devDependencies`** | `web/package.json` | `lucide-react` (imported by 10 files), `clsx`, `tailwind-merge` and `class-variance-authority` are all imported by `src/` and bundled into `web/dist`. The build passes (Vite resolves them at build time), but the manifest is wrong. |
| **The comment at `api/server.go:144` points at a route that does not exist** | that line | The comment says "GET /v2/spec", but `SetSkillsSource` actually feeds `/v2/skills`. |
| **A leftover `policy/` directory is dropped — the configuration still loads** | the loader walks the six partitions (`agentkit/spec/config.go:995-1008`); a retired directory is noticed, not read (`noteRetiredDirs`, `agentkit/spec/config.go:1040`) | The `policy/` partition was retired on 2026-11-07: the tiers live in the files that provide the tools, and the default tier is `ask`. A `policy/permissions.yaml` left over from before is **not read** — a tool that used to be denied now asks, and one that used to run without a nod now asks too. ★ The notice lands in `deferred` (the startup log and `/v2/health` carry it) and names the new home; the settings editor refuses the path outright ("unknown config section", `agentkit/spec/write.go:116`). ★ An **empty** `policy/` directory raises nothing — it holds nothing that was dropped. |

## 8. Before committing

```bash
task check        # lint + test
```

- `gofmt -l .` must print nothing.
- Runtime output (logs, errors, warnings, interface text, the contents of files written
  into the user's configuration) is **always English**.
- Code comments are in English, and they say *why*, not *what*; do not turn framework
  semantics into a contract.
- Test case names and test fixture data **stay in Chinese** (that is descriptive text,
  not runtime output).
- When you add or remove cases, update the counts in the documentation.
