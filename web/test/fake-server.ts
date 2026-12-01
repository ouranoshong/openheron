import { createHash } from "node:crypto"

// FakeRun is one run of the fake's session.
//
// ★ The fake keeps it because the real server keeps it: the run ledger is
//   what a client scans to learn whether its run is still going, and the
//   attach path needs the run's events to replay.
export interface FakeRun {
  runId: string
  // ★ "waiting_approval" is the state a run that stopped to ask the user a
  //   question ends in. ★ It is terminal — the answer starts a new run — so
  //   the scan does not report it as the live one.
  state: "starting" | "running" | "completed" | "failed" | "waiting_approval"
  kind: "query" | "resume"
  startedAt: string
  endedAt?: string
  // events are the ones the client has already seen — the window.
  events: RunEvent[]
  // remaining are the ones a client that comes back late still gets.
  remaining?: RunEvent[]
  messageId?: string
}

// FakeProject is one row of the fake's project table.
//
// ★ The shape is the server's `projectView`: the client reads the table
//   through the same contract it reads the real one through.
export interface FakeProject {
  id: string
  name: string
  root: string
  order: number
  sessionCount: number
}

export interface FakeThread {
  threadId: string
  title: string
  createdAt: string
  updatedAt: string
  messages: FakeMessage[]
  state: "idle" | "running" | "waiting_approval"
  agentId?: string
  // projectId is the project the session belongs to.
  //
  // ★ The fake has no project table: the id comes from the **mode** (see
  //   fakeProjectOf), so the same thread is in the same project every time
  //   it is read.
  projectId?: string
  pendings?: PendingApproval[]
  runs?: FakeRun[]
  usage?: Usage
  // ★ The session's authorization mode, and whether this session has already
  //   confirmed the full one. ★ They belong to the session and travel with
  //   it — the fake keeps them on the thread for the same reason.
  authorizationMode?: "default" | "trusted" | "full"
  authorizationConfirmed?: boolean
  // operations is the session's operation log — the timeline the panel reads.
  //
  // ★ A thread without one has **no** activity, and the fake says so with an
  //   empty list: the panel's empty state is a real state, and the fake has
  //   to be able to show it.
  operations?: FakeOperation[]
  files: { name: string; path: string; size: number; mime: string }[]
  // blobs holds the bytes of the uploaded files, keyed by the stored path.
  //
  // ★ The fake needs them because the raw endpoint serves **bytes** — a
  //   fake that answered the preview with a name would test nothing.
  blobs?: Map<string, ArrayBuffer>
}

// FakeOperation is one line of the session's operation log.
//
// ★ The kinds are the server's own vocabulary — the fake uses the same
//   names, so a client that reads them right here reads them right against
//   the real server too.
export interface FakeOperation {
  seq: number
  at: string
  kind: string
  actor: "user" | "system"
  runId?: string
  turnKind?: string
  interruptId?: string
  toolName?: string
  approved?: boolean
  agentId?: string
  projectId?: string
  mode?: string
  title?: string
  path?: string
  name?: string
  size?: number
  state?: string
}

export interface FakeMessage {
  id: string
  role: "system" | "developer" | "user" | "assistant" | "tool"
  content: string
  name?: string
  toolCallId?: string
  toolCalls?: { id: string; type: "function"; function: { name: string; arguments: string } }[]
  toolCallResults?: unknown[]
  metadata?: Record<string, unknown>
}

interface PendingApproval {
  interruptId: string
  reason: string
  message?: string
  toolCallId?: string
  toolName?: string
  arguments?: unknown
  subagentRunId?: string
}

interface ContextUsage {
  agent: string
  provider?: string
  model?: string
  usedTokens: number
  contextWindow: number
  summarizeAt?: number
  summarized?: number
  updatedAt?: string
}

interface Usage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  reasoningTokens: number
  cachedTokens: number
  byAgent?: Record<string, Usage>
  // context is the per-agent context occupancy — a point-in-time reading,
  // unlike byAgent, which is a cumulative spend.
  context?: Record<string, ContextUsage>
}

export interface FakeServer {
  url: string
  stop(): void
  requests: string[]
  threads(): FakeThread[]
  reset(): void
  setScenario(name: ScenarioName): void
}

interface RawInterrupt {
  id: string
  reason: string
  message?: string
  toolCallId?: string
  // ★ metadata is what the wire carries beside the interrupt: the tool's
  //   name and its arguments, so the card can say what it is about.
  metadata?: { toolName?: string; arguments?: unknown }
  // ★ subagentRunId names the agent that raised it.
  subagentRunId?: string
}

interface RunEvent {
  type: string
  outcome?: { type: string; interrupts?: RawInterrupt[]; result?: unknown }
  [k: string]: unknown
}

function started(threadId: string, runId: string): RunEvent {
  return { type: "RUN_STARTED", threadId, runId }
}

function textStart(messageId: string, role: string, name = "main"): RunEvent {
  return { type: "TEXT_MESSAGE_START", messageId, role, name }
}

function announce(messageId: string, name = "main"): RunEvent[] {
  return [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant", name },
    { type: "TEXT_MESSAGE_END", messageId },
  ]
}

function textDelta(messageId: string, delta: string): RunEvent {
  return { type: "TEXT_MESSAGE_CONTENT", messageId, delta }
}

function textEnd(messageId: string): RunEvent {
  return { type: "TEXT_MESSAGE_END", messageId }
}

function reasoningStart(messageId: string, timestamp?: number): RunEvent {
  return { type: "REASONING_START", messageId, ...at(timestamp) }
}

function reasoningDelta(messageId: string, delta: string, timestamp?: number): RunEvent {
  return { type: "REASONING_MESSAGE_CONTENT", messageId, delta, ...at(timestamp) }
}

function reasoningEnd(messageId: string, timestamp?: number): RunEvent[] {
  return [
    { type: "REASONING_MESSAGE_END", messageId, ...at(timestamp) },
    { type: "REASONING_END", messageId, ...at(timestamp) },
  ]
}

function at(timestamp?: number): { timestamp?: number } {
  return timestamp === undefined ? {} : { timestamp }
}

function toolStart(toolCallId: string, name: string, parentMessageId: string): RunEvent {
  return { type: "TOOL_CALL_START", toolCallId, toolCallName: name, parentMessageId }
}

function toolArgs(toolCallId: string, argsJson: string): RunEvent {
  return { type: "TOOL_CALL_ARGS", toolCallId, delta: argsJson }
}

function toolEnd(toolCallId: string): RunEvent {
  return { type: "TOOL_CALL_END", toolCallId }
}

function finished(threadId: string, runId: string): RunEvent {
  return { type: "RUN_FINISHED", threadId, runId, outcome: { type: "success" } }
}

function interrupted(threadId: string, runId: string, p: PendingApproval | PendingApproval[]): RunEvent {
  const list = Array.isArray(p) ? p : [p]
  return {
    type: "RUN_FINISHED",
    threadId,
    runId,
    outcome: {
      type: "interrupt",
      interrupts: list.map((one) => ({
        id: one.interruptId,
        reason: "tool_call",
        message: one.message,
        toolCallId: one.toolCallId,
        ...(one.toolName || one.arguments !== undefined
          ? {
              metadata: {
                ...(one.toolName ? { toolName: one.toolName } : {}),
                ...(one.arguments !== undefined ? { arguments: one.arguments } : {}),
              },
            }
          : {}),
        ...(one.subagentRunId ? { subagentRunId: one.subagentRunId } : {}),
      })),
    },
  }
}

function runError(code: string, message: string): RunEvent {
  return { type: "RUN_ERROR", code, message }
}

// pendingsFrom turns the interrupts of a finished frame into the pending
// approvals the session holds.
//
// ★ The frame is what the client reads; the pending approval is what the
//   transcript answers with. ★ A cut stream never carries the frame, so an
//   approval can be on the server's side without ever being on the wire —
//   and the recovery reads it from here.
function pendingsFrom(hits: RawInterrupt[]): PendingApproval[] {
  return hits.map((hit) => ({
    interruptId: hit.id,
    reason: hit.reason,
    message: hit.message,
    toolCallId: hit.toolCallId,
    toolName: hit.metadata?.toolName ?? "write_file",
    subagentRunId: hit.subagentRunId,
  }))
}

// approvalPendingFrame turns an interrupt into the session's fact.
//
// ★ The card's data travels with the fact: a surface that was not watching
//   the run that raised the approval has no stream of its own, so the tool
//   name and the arguments exist nowhere else for it — and a card without
//   them is a card nobody can judge.
function approvalPendingFrame(hit: RawInterrupt, runId: string): RunEvent {
  return {
    type: "CUSTOM",
    name: "approval_pending",
    value: {
      interrupt_id: hit.id,
      reason: hit.reason,
      message: hit.message,
      tool_call_id: hit.toolCallId,
      tool_name: hit.metadata?.toolName,
      arguments: hit.metadata?.arguments,
      subagent_run_id: hit.subagentRunId,
      run_id: runId,
    },
  }
}

const USAGE: Usage = {
  promptTokens: 100,
  completionTokens: 50,
  totalTokens: 150,
  reasoningTokens: 0,
  cachedTokens: 0,
}

export const SCENARIOS = {
  simple: ["A"],

  twoQuestions: ["A", "B"],

  approval: ["A"],

  // ★ approvalLive: the approval is raised as usual, and the round that
  //   continues after the answer stays **live**. ★ It is the case a second
  //   surface needs: the other surface attaches to that round, and the
  //   server refuses a run that is not live.
  approvalLive: ["A"],

  slowRun: ["A"],

  dropped: ["A"],

  approvalMulti: ["A"],

  streaming: ["A"],

  multiAgentStream: ["A"],

  agentWorkflow: ["A"],

  agentWorkflowLive: ["A"],

  agentWorkflowTempo: ["A"],

  agentWorkflowNested: ["A"],

  agentWorkflowFailed: ["A"],

  error: ["A"],

  // ★ agentUnavailable: the agent could not be built — the configuration is
  //   broken, not the turn. The client must show the reason, because the
  //   answer is "fix a file", not "send it again".
  agentUnavailable: ["A"],

  code: ["A"],

  table: ["A"],

  wideTable: ["A"],

  lists: ["A"],

  typography: ["A"],

  longStream: ["A"],

  bigChunks: ["A"],

  toolDone: ["A"],

  // ★ toolFailed: a call that came back with an error. ★ The failure is a
  //   frame of its own — the tool result frame carries the content and
  //   nothing else, and the content says what the **model** read, not what
  //   happened to the call (transport/transport.go's emitToolFailed).
  toolFailed: ["A"],

  // ★ toolMany: **two calls in one message** — the model asked for both at
  //   once. ★ They are one thing that happened, and the interface says so.
  toolMany: ["A"],

  toolJson: ["A"],

  // ★ toolConfig is the **most common tool in a real run**: the
  //   configuration service answers more calls than the filesystem does.
  toolConfig: ["A"],

  // ★ toolUnknown: a tool the title table does not name.
  toolUnknown: ["A"],

  reasoningDone: ["A"],

  compaction: ["A"],

  // busySession: the session already has a live turn, so a second run is
  // refused with 409 session_busy — the cross-client case.
  busySession: ["A"],

  // ★ cutApproval: the round's stream is cut **before** its last frame, and
  //   the round ends with an approval. ★ The approval never reaches the
  //   wire — it stays on the server's side — which is what the real server
  //   does when a subscriber falls behind (agentkit/run/publish.go): the
  //   stream is cut, not finished, and no terminal frame is written for it.
  cutApproval: ["A"],

  // ★ cutResume: the query round ends with an approval as usual, and the
  //   round that follows the answer is cut the same way. ★ This is the case
  //   the user reported: the approval after the answer never showed up, and
  //   only a page reload brought it back.
  cutResume: ["A"],

  // ★ cutLive: the round's stream is cut and the round goes on — it raises
  //   its approval a moment later. ★ The approval is never on the wire.
  cutLive: ["A"],

  // ★ approvalOnChannel: the round's stream is cut, and the approval reaches
  //   the surface over the **session's channel** — the fact the channel now
  //   carries (agentkit/run/announce.go). ★ The transcript and the ledger
  //   catch up later, so a card that is on screen before they do can only
  //   have come from the channel.
  approvalOnChannel: ["A"],

  // ★ refusedAttach: the round's stream is cut, and the client comes back
  //   for it — and the server refuses the attach **while the ledger's row
  //   is still open**. ★ This is the window the user hit: the runtime
  //   releases its turn first, the approval is written next, and the row
  //   closes last (agentkit/run/bridge.go). ★ A client that reads the
  //   transcript right away finds no approval in it, and the card never
  //   shows up until the page is reloaded.
  refusedAttach: ["A"],
} as const

export type ScenarioName = keyof typeof SCENARIOS

export const THREAD_A = "11111111-1111-4111-8111-111111111111"
export const THREAD_B = "22222222-2222-4222-8222-222222222222"

export const THREAD_LONG = "33333333-3333-4333-8333-333333333333"

export const THREAD_EMPTY = "44444444-4444-4444-8444-444444444444"
export const THREAD_HISTORY = "55555555-5555-4555-8555-555555555555"

export const THREAD_MULTI = "66666666-6666-4666-8666-666666666666"

export const THREAD_COMPACT = "77777777-7777-4777-8777-777777777777"
export const THREAD_NO_ROOT = "123e4567-e89b-42d3-a456-426614174999"

// A session whose context holds a fraction of a percent of a very large
// window — the case where "0 %" would be a lie.
export const THREAD_TINY = "88888888-8888-4888-8888-888888888888"

// LATE_DELTA is what a run publishes **after** a second surface attached.
//
// ★ It is the proof that the attached surface is still receiving: the
//   window was replayed at the attach, and this was published after it.
export const LATE_DELTA = " \u2014 and still going"

// LATE_DELAY_MS is how long the run waits before publishing it.
export const LATE_DELAY_MS = 150

export const MARKER_A = "MARKER-ALPHA"
export const MARKER_B = "MARKER-BRAVO"
export const MARKER_LONG = "MARKER-LONGCVT"
export const MARKER_HISTORY = "MARKER-HISTORY"
export const MARKER_MULTI_MAIN = "MARKER-MULTI-MAIN"
export const MARKER_MULTI_CODER = "MARKER-MULTI-CODER"
export const MARKER_COMPACT = "MARKER-COMPACT"
export const SUMMARY_COMPACT = "SUMMARY-OF-THE-CONVERSATION"

/** Mirrors api/commands.go — names and kinds are what the UI branches on. */
const FAKE_SKILLS = [
  {
    name: "refactor",
    description: "重构既有代码：先读懂，再小步改，每步都跑验证。",
    context: "inline",
  },
  {
    name: "research",
    description: "调研一个主题：检索、交叉验证、给出带出处的结论。",
    context: "fork",
    agent: "worker",
  },
  {
    name: "review-docs",
    description: "审阅文档的准确性与结构。",
    context: "inline",
  },
]

// The MCP view the fake backend serves.
//
// ★ It carries the three states the panel has to show: a server that is up,
//   one that is unreachable, and one the agent does not use.
const FAKE_MCP_SERVERS = [
  {
    name: "github",
    transport: "stdio",
    status: "ready",
    error: "",
    tools: [
      {
        name: "read_issue",
        exposedName: "mcp__github__read_issue",
        tier: "ask",
        status: "available",
        reason: "",
      },
      {
        name: "delete_repo",
        exposedName: "mcp__github__delete_repo",
        tier: "ask",
        status: "available",
        reason: "",
      },
    ],
  },
  {
    name: "files",
    transport: "http",
    status: "unreachable",
    error: "the command is not on the PATH",
    tools: [
      {
        name: "read_file",
        exposedName: "mcp__files__read_file",
        tier: "allow",
        status: "available",
        reason: "",
      },
    ],
  },
  {
    name: "deploy",
    transport: "stdio",
    status: "unused",
    error: "",
    tools: [],
  },
]

// ★ A server that is on its way: it carries no error, because there is no
// error yet — it is starting, and the tools it brings join the next turn.
const FAKE_MCP_STARTING_SERVER = {
  name: "pending",
  transport: "stdio",
  status: "starting",
  error: "",
  tools: [],
}

const FAKE_COMMANDS = [
  { name: "new", description: "Start a new thread", kind: "action", action: "new_thread" },
  { name: "stop", description: "Stop the current run", kind: "action", action: "stop_run" },
  { name: "attach", description: "Attach files to this thread", kind: "action", action: "attach_files" },
  { name: "settings", description: "Open configuration", kind: "action", action: "open_settings" },
  {
    name: "agents",
    description: "Switch the active agent",
    kind: "action",
    action: "open_agents",
    argumentHint: "[agent]",
  },
  {
    name: "compact",
    description: "Compact the conversation into a summary",
    kind: "action",
    action: "compact",
  },
  {
    name: "mcps",
    description: "Show the MCP servers of this agent",
    kind: "action",
    action: "open_mcps",
  },
  {
    name: "skill",
    description: "Use a named skill for this task",
    kind: "prompt",
    argumentHint: "<skill> [task]",
  },
  {
    name: "review",
    description: "Review the current changes or given paths",
    kind: "prompt",
    argumentHint: "[path]",
  },
  {
    name: "test",
    description: "Run the relevant tests and summarize failures",
    kind: "prompt",
    argumentHint: "[path]",
  },
  {
    name: "explain",
    description: "Explain how the given code works",
    kind: "prompt",
    argumentHint: "<path or symbol>",
  },
  {
    name: "fix",
    description: "Find the root cause and fix the given problem",
    kind: "prompt",
    argumentHint: "<problem>",
  },
]

const FAKE_AGENTS = {
  defaultAgent: "main",
  maxDepth: 1,
  version: "fake-v1",
  agents: [
    {
      id: "worker",
      description: "Worker agent",
      model: {
        provider: "openai",
        model: "fast",
        reasoning: "low",
        reasoningAvailable: ["high", "low"],
        reasoningDefault: "low",
        contextWindow: 8192,
      },
      maxIterations: 20,
      subagents: [],
      tools: [],
    },
    {
      id: "main",
      description: "Root agent",
      model: {
        provider: "deepseek",
        model: "deepseek-v4",
        reasoning: "high",
        reasoningAvailable: ["high", "low", "off"],
        reasoningDefault: "off",
        contextWindow: 131072,
      },
      maxIterations: 40,
      subagents: ["worker"],
      tools: [],
    },
  ],
}

const FAKE_AGENTS_MULTI = {
  defaultAgent: "main",
  maxDepth: 2,
  version: "fake-multi-v1",
  agents: [
    {
      id: "coder",
      description: "Coder agent",
      model: { provider: "openai", model: "fast", reasoning: "low", reasoningAvailable: ["low"], reasoningDefault: "low" },
      maxIterations: 20,
      subagents: [],
      tools: [],
    },
    {
      id: "lead",
      description: "Lead agent",
      model: { provider: "deepseek", model: "deepseek-v4", reasoning: "high", reasoningAvailable: ["high", "off"], reasoningDefault: "off" },
      maxIterations: 40,
      subagents: ["coder"],
      tools: [],
    },
    {
      id: "main",
      description: "Root agent",
      model: { provider: "deepseek", model: "deepseek-v4", reasoning: "high", reasoningAvailable: ["high", "off"], reasoningDefault: "off" },
      maxIterations: 40,
      subagents: ["lead"],
      tools: [],
    },
  ],
}

const FAKE_AGENTS_MANY = {
  defaultAgent: "main",
  maxDepth: 1,
  version: "fake-many-v1",
  agents: Array.from({ length: 12 }, (_, i) => ({
    id: i === 0 ? "main" : i === 1 ? "worker" : `agent-${i}`,
    description: `Agent ${i}`,
    model: { provider: "openai", model: "fast", reasoning: "low", reasoningAvailable: ["low"], reasoningDefault: "low" },
    maxIterations: 20,
    subagents: [],
    tools: [],
  })),
}

const FAKE_AGENTS_GREW = {
  defaultAgent: "main",
  maxDepth: 1,
  version: "fake-v2",
  agents: [
    ...FAKE_AGENTS.agents,
    {
      id: "latecomer",
      description: "Agent added after a config reload",
      model: { provider: "openai", model: "fast", reasoning: "low", reasoningAvailable: ["low"], reasoningDefault: "low" },
      maxIterations: 20,
      subagents: [],
      tools: [],
    },
  ],
}

const fakeAgentIds = (): Set<string> =>
  new Set(
    [
      ...FAKE_AGENTS.agents,
      ...FAKE_AGENTS_MULTI.agents,
      ...FAKE_AGENTS_MANY.agents,
      ...FAKE_AGENTS_GREW.agents,
    ].map((a) => a.id),
  )

const FAKE_PROJECT_FILES = [
  "web/src/components/composer.tsx",
  "docs/frontend-design.md",
  "kb/store.go",
  "docs/a b.md",
  "web/src/lib/api.ts",
]

const T0 = "2026-10-12T10:00:00Z"
const T1 = "2026-10-12T10:05:00Z"

function seedThreads(): FakeThread[] {
  const longMessages = Array.from({ length: 14 }, (_, i) => [
    { id: `l-u${i}`, role: "user" as const, content: `${MARKER_LONG} 第 ${i + 1} 个问题` },
    { id: `l-a${i}`, role: "assistant" as const, content: `${MARKER_LONG} 第 ${i + 1} 个回答，内容要够长才能撑出滚动条。` },
  ]).flat()

  const toolResult = Array.from({ length: 80 }, (_, i) => `tool output line ${i + 1}`).join("\n")
  const historyMessages: FakeMessage[] = [
    {
      id: "h-u1",
      role: "user",
      content: `${MARKER_HISTORY} first line\nsecond line`,
    },
    {
      id: "h-a1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "h-call-1",
          type: "function",
          function: { name: "read_file", arguments: '{"file_path":"docs/big.txt"}' },
        },
      ],
    },
    { id: "h-t1", role: "tool", content: toolResult, toolCallId: "h-call-1" },
    {
      id: "h-a2",
      role: "assistant",
      content: `${MARKER_HISTORY} answer`,
      // ★ A call that failed: the tool result carries the failure in its
      //   metadata, the way api/v2_convert.go stamps it. ★ The history has
      //   to show it — a reload that lost it would show a failed call as a
      //   successful one.
      //
      //   ★ The failed call hangs off the **answer** message, and not off
      //     the one that holds the successful call: two calls in one
      //     message are one run, and a run is a bar — the cards only exist
      //     once the reader opens it. The history's own card would
      //     disappear into that bar.
      toolCalls: [
        {
          id: "h-call-2",
          type: "function",
          function: { name: "read_file", arguments: '{"file_path":"/tmp/missing.txt"}' },
        },
      ],
    },
    {
      id: "h-t2",
      role: "tool",
      content: "[tool error] file not found: /tmp/missing.txt",
      toolCallId: "h-call-2",
      metadata: { toolError: "file not found: /tmp/missing.txt" },
    },
  ]

  const multiMessages: FakeMessage[] = [
    { id: "m-u1", role: "user", content: `${MARKER_MULTI_MAIN} question` },
    { id: "m-a1", role: "assistant", content: `${MARKER_MULTI_MAIN} planning`, name: "main" },
    { id: "m-a2", role: "assistant", content: `${MARKER_MULTI_CODER} patching`, name: "coder" },
    { id: "m-a3", role: "assistant", content: `${MARKER_MULTI_CODER} verifying`, name: "coder" },
  ]

  const noRootMessages: FakeMessage[] = [
    { id: "nr-u1", role: "user", content: "build the feature" },
    {
      id: "nr-pm",
      role: "assistant",
      content: "delegating implementation",
      name: "product-manager",
      toolCalls: [
        {
          id: "nr-call-fe",
          type: "function",
          function: { name: "task", arguments: JSON.stringify({ subagent_type: "frontend-engineer" }) },
        },
        {
          id: "nr-call-be",
          type: "function",
          function: { name: "task", arguments: JSON.stringify({ subagent_type: "backend-engineer" }) },
        },
      ],
    },
    {
      id: "nr-fe-result",
      role: "tool",
      content: "[tool error] frontend failed",
      toolCallId: "nr-call-fe",
      metadata: { toolError: "frontend failed" },
    },
    {
      id: "nr-be-result",
      role: "tool",
      content: "[tool error] backend failed",
      toolCallId: "nr-call-be",
      metadata: { toolError: "backend failed" },
    },
    { id: "nr-fe-msg", role: "assistant", content: "frontend done", name: "frontend-engineer" },
    { id: "nr-be-msg", role: "assistant", content: "backend done", name: "backend-engineer" },
  ]

  // A transcript that was compacted: the messages above the marker are still
  // there, and the marker itself is a message carrying the compaction
  // metadata — the way api/v2_convert.go stamps it.
  const compactMessages: FakeMessage[] = [
    { id: "c-u1", role: "user", content: `${MARKER_COMPACT} first question` },
    { id: "c-a1", role: "assistant", content: `${MARKER_COMPACT} first answer` },
    {
      id: "c-compact",
      role: "user",
      content: SUMMARY_COMPACT,
      name: "main",
      metadata: {
        compaction: { superseded: 12, savedTokens: 62000, at: "2026-10-29T13:04:11.512Z" },
      },
    },
    { id: "c-a2", role: "assistant", content: `${MARKER_COMPACT} answer after the compaction` },
  ]

  return [
    {
      threadId: THREAD_MULTI,
      title: "Multi agent conversation",
      createdAt: T0,
      updatedAt: T1,
      state: "idle" as const,
      files: [],
      messages: multiMessages,
      usage: {
        promptTokens: 900,
        completionTokens: 300,
        totalTokens: 1200,
        reasoningTokens: 0,
        cachedTokens: 0,
        byAgent: {
          main: { promptTokens: 500, completionTokens: 100, totalTokens: 600, reasoningTokens: 0, cachedTokens: 0 },
          coder: { promptTokens: 400, completionTokens: 200, totalTokens: 600, reasoningTokens: 0, cachedTokens: 0 },
        },
        context: {
          main: {
            agent: "main",
            provider: "deepseek",
            model: "deepseek-v4",
            usedTokens: 18432,
            contextWindow: 131072,
            summarizeAt: 104858,
            updatedAt: T1,
          },
          coder: {
            agent: "coder",
            provider: "openai",
            model: "fast",
            usedTokens: 6144,
            contextWindow: 8192,
            updatedAt: T1,
          },
        },
      },
    },
    {
      threadId: THREAD_NO_ROOT,
      title: "No root conversation",
      createdAt: T0,
      updatedAt: T1,
      state: "idle" as const,
      files: [],
      messages: noRootMessages,
    },
    {
      threadId: THREAD_COMPACT,
      title: "Compacted conversation",
      createdAt: T0,
      updatedAt: T1,
      state: "idle" as const,
      files: [],
      messages: compactMessages,
    },
    {
      threadId: THREAD_HISTORY,
      title: "History conversation",
      createdAt: T0,
      updatedAt: T1,
      state: "idle" as const,
      files: [],
      messages: historyMessages,
    },
    {
      threadId: THREAD_EMPTY,
      title: "Empty conversation",
      createdAt: T0,
      updatedAt: T0,
      state: "idle" as const,
      files: [],
      messages: [],
    },
    {
      threadId: THREAD_LONG,
      title: "Long conversation",
      createdAt: T0,
      updatedAt: T1,
      state: "idle" as const,
      files: [],
      messages: longMessages,
    },
    {
      threadId: THREAD_A,
      title: "Alpha conversation",
      createdAt: T0,
      updatedAt: T0,
      state: "idle",
      files: [],
      messages: [
        { id: "a-u1", role: "user", content: `${MARKER_A} first question` },
        { id: "a-a1", role: "assistant", content: `${MARKER_A} first answer` },
      ],
      // ★ The session's operation log. ★ The lines cover the kinds the
      //   timeline shows: the session, a turn, an approval that was asked
      //   for and answered, and the turn's end.
      operations: [
        {
          seq: 1,
          at: "2026-10-12T10:00:00Z",
          kind: "session.created",
          actor: "system",
          agentId: "main",
        },
        {
          seq: 2,
          at: "2026-10-12T10:01:00Z",
          kind: "run.started",
          actor: "user",
          runId: "run-alpha-0001",
          turnKind: "query",
        },
        {
          seq: 3,
          at: "2026-10-12T10:02:00Z",
          kind: "approval.requested",
          actor: "system",
          interruptId: "int-alpha-0001",
          toolName: "write_file",
        },
        {
          seq: 4,
          at: "2026-10-12T10:03:00Z",
          kind: "approval.resolved",
          actor: "user",
          interruptId: "int-alpha-0001",
          toolName: "write_file",
          approved: true,
        },
        {
          seq: 5,
          at: "2026-10-12T10:04:00Z",
          kind: "run.finished",
          actor: "system",
          runId: "run-alpha-0001",
          state: "completed",
        },
      ],
      // A model that declares no window: the occupancy is reported, and
      // there is no ratio to show.
      usage: {
        promptTokens: 1200,
        completionTokens: 300,
        totalTokens: 1500,
        reasoningTokens: 0,
        cachedTokens: 0,
        context: {
          main: { agent: "main", usedTokens: 1200, contextWindow: 0, updatedAt: T1 },
        },
      },
    },
    {
      threadId: THREAD_TINY,
      title: "Tiny context conversation",
      createdAt: T1,
      updatedAt: T1,
      state: "idle",
      files: [],
      messages: [
        { id: "t-u1", role: "user", content: "tiny first question" },
        { id: "t-a1", role: "assistant", content: "tiny first answer" },
      ],
      // A context that holds a third of a percent of a very large window.
      // Rounding that to "0 %" would say "nothing is in there".
      usage: {
        promptTokens: 4300,
        completionTokens: 0,
        totalTokens: 4300,
        reasoningTokens: 0,
        cachedTokens: 0,
        context: {
          main: { agent: "main", usedTokens: 4300, contextWindow: 1311000, updatedAt: T1 },
        },
      },
    },
    {
      threadId: THREAD_B,
      title: "Bravo conversation",
      createdAt: T1,
      updatedAt: T1,
      state: "idle",
      files: [],
      messages: [
        { id: "b-u1", role: "user", content: `${MARKER_B} only question` },
        { id: "b-a1", role: "assistant", content: `${MARKER_B} only answer` },
      ],
    },
  ]
}

function eventsFor(
  scenario: ScenarioName,
  threadId: string,
  marker: string,
  runId: string,
): RunEvent[] {
  switch (scenario) {
    case "approvalLive":
    // ★ cutResume: the query round is an ordinary approval round — the cut
    //   happens in the round that follows the answer.
    case "cutResume":
    case "approval":
      return [
        started(threadId, runId),
        toolStart("call_1", "write_file", "m-1"),
        toolArgs("call_1", JSON.stringify({ file_path: "/tmp/x.txt", content: "hi" })),
        toolEnd("call_1"),
        textStart("m-1", "assistant"),
        textDelta("m-1", "I need approval to write that file."),
        textEnd("m-1"),
        interrupted(threadId, runId, {
          interruptId: "int-1",
          reason: "needs_approval",
          message: "write_file requires approval",
          toolCallId: "call_1",
          toolName: "write_file",
          arguments: { file_path: "/tmp/x.txt", content: "hi" },
          subagentRunId: "worker",
        }),
      ]

    case "approvalMulti":
      return [
        started(threadId, runId),
        toolStart("call_1", "write_file", "m-1"),
        toolArgs("call_1", JSON.stringify({ file_path: "/tmp/x.txt", content: "hi" })),
        toolEnd("call_1"),
        textStart("m-1", "assistant"),
        textDelta("m-1", "I need approval for three things."),
        textEnd("m-1"),
        interrupted(threadId, runId, [
          {
            interruptId: "int-1",
            reason: "tool_call",
            message: "write_file requires approval",
            toolCallId: "call_1",
            toolName: "write_file",
            arguments: { file_path: "/tmp/x.txt" },
          },
          {
            interruptId: "int-2",
            reason: "tool_call",
            message: "execute requires approval",
            toolCallId: "call_2",
            toolName: "execute",
            arguments: { command: "go test ./..." },
          },
          {
            interruptId: "int-3",
            reason: "tool_call",
            message: "edit_file requires approval",
            toolCallId: "call_3",
            toolName: "edit_file",
            arguments: { file_path: "/tmp/y.txt" },
          },
        ]),
      ]

    case "slowRun":
    case "busySession":
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", `${marker} still working`),
        reasoningStart("m-1"),
        reasoningDelta("m-1", "still figuring it out"),
      ]

    case "multiAgentStream": {
      return [
        started(threadId, runId),
        textStart("m-coder", "assistant", "coder"),
        textDelta("m-coder", "MARKER-CODER-1 "),
        textStart("m-reviewer", "assistant", "reviewer"),
        textDelta("m-reviewer", "MARKER-REVIEWER-1 "),
        textDelta("m-coder", "MARKER-CODER-2"),
        textEnd("m-coder"),
        textEnd("m-reviewer"),
        finished(threadId, runId),
      ]
    }

    case "agentWorkflow":
    case "agentWorkflowTempo":
    case "agentWorkflowLive":
      return [
        started(threadId, runId),
        textStart("wf-main", "assistant", "main"),
        toolStart("wf-task", "task", "wf-main"),
        toolArgs("wf-task", JSON.stringify({ subagent_type: "task", description: "inspect the code" })),
        toolStart("wf-review", "task", "wf-main"),
        toolArgs("wf-review", JSON.stringify({ subagent_type: "reviewer", description: "review the plan" })),
        textStart("wf-task-msg", "assistant", "task"),
        textStart("wf-review-msg", "assistant", "reviewer"),
        {
          type: "TOOL_CALL_START",
          toolCallId: "wf-read",
          toolCallName: "read_file",
          parentMessageId: "wf-task-msg",
          subagentRunId: "task",
        },
        toolArgs("wf-read", JSON.stringify({ file_path: "web/src/App.tsx" })),
        toolEnd("wf-read"),
        { type: "TEXT_MESSAGE_CONTENT", messageId: "wf-task-msg", delta: "MARKER-WORKFLOW-TASK ", subagentRunId: "task" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "wf-review-msg", delta: "MARKER-WORKFLOW-REVIEW ", subagentRunId: "reviewer" },
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "wf-read",
          content: "export default function App() {}",
          role: "tool",
          subagentRunId: "task",
        },
        textEnd("wf-task-msg"),
        textEnd("wf-review-msg"),
        { type: "TOOL_CALL_RESULT", toolCallId: "wf-task", content: "task finished", role: "tool" },
        { type: "TOOL_CALL_RESULT", toolCallId: "wf-review", content: "review finished", role: "tool" },
        textStart("wf-final", "assistant", "main"),
        textDelta("wf-final", "MARKER-WORKFLOW-DONE"),
        textEnd("wf-final"),
        finished(threadId, runId),
      ]

    case "agentWorkflowNested":
      return [
        started(threadId, runId),
        textStart("wf-main", "assistant", "main"),
        toolStart("wf-lead", "task", "wf-main"),
        toolArgs("wf-lead", JSON.stringify({ subagent_type: "lead", description: "coordinate implementation" })),
        toolStart("wf-review", "task", "wf-main"),
        toolArgs("wf-review", JSON.stringify({ subagent_type: "reviewer", description: "review the plan" })),
        textStart("wf-lead-msg", "assistant", "lead"),
        textStart("wf-review-msg", "assistant", "reviewer"),
        toolStart("wf-code", "task", "wf-lead-msg"),
        toolArgs("wf-code", JSON.stringify({ subagent_type: "coder", description: "write the code" })),
        textStart("wf-code-msg", "assistant", "coder"),
        textDelta("wf-code-msg", "MARKER-WORKFLOW-NESTED"),
        textEnd("wf-code-msg"),
        textEnd("wf-lead-msg"),
        textEnd("wf-review-msg"),
        { type: "TOOL_CALL_RESULT", toolCallId: "wf-code", content: "code done", role: "tool" },
        { type: "TOOL_CALL_RESULT", toolCallId: "wf-lead", content: "lead done", role: "tool" },
        { type: "TOOL_CALL_RESULT", toolCallId: "wf-review", content: "review done", role: "tool" },
        textStart("wf-final", "assistant", "main"),
        textDelta("wf-final", "MARKER-WORKFLOW-NESTED-DONE"),
        textEnd("wf-final"),
        finished(threadId, runId),
      ]

    case "agentWorkflowFailed":
      return [
        started(threadId, runId),
        textStart("wf-main", "assistant", "main"),
        toolStart("wf-task", "task", "wf-main"),
        toolArgs("wf-task", JSON.stringify({ subagent_type: "task", description: "run a command" })),
        textStart("wf-task-msg", "assistant", "task"),
        {
          type: "TOOL_CALL_START",
          toolCallId: "wf-run",
          toolCallName: "execute",
          parentMessageId: "wf-task-msg",
          subagentRunId: "task",
        },
        toolEnd("wf-run"),
        { type: "TOOL_CALL_RESULT", toolCallId: "wf-run", content: "[tool error] command failed", role: "tool", subagentRunId: "task" },
        { type: "CUSTOM", name: "tool_failed", value: { tool_call_id: "wf-run", tool_name: "execute", error: "command failed" } },
        { type: "CUSTOM", name: "tool_failed", value: { tool_call_id: "wf-task", tool_name: "task", error: "delegation failed" } },
        textEnd("wf-task-msg"),
        finished(threadId, runId),
      ]

    case "streaming": {
      const out: RunEvent[] = [started(threadId, runId), textStart("m-1", "assistant")]
      const text = `${marker} streamed answer for incremental rendering`
      for (let i = 0; i < text.length; i += 3) out.push(textDelta("m-1", text.slice(i, i + 3)))
      out.push(textEnd("m-1"), finished(threadId, runId))
      return out
    }

    case "bigChunks": {
      const para = Array.from(
        { length: 40 },
        (_, i) => `第 ${i + 1} 段：一次渲染就涨好几行，跟随必须照样生效。`,
      ).join("\n\n")
      const chunks: string[] = []
      for (let i = 0; i < para.length; i += 120) chunks.push(para.slice(i, i + 120))
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        ...chunks.map((c) => textDelta("m-1", c)),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "toolJson": {
      return [
        started(threadId, runId),
        toolStart("call_1", "execute", "m-1"),
        toolArgs("call_1", JSON.stringify({ command: "ls -la" })),
        toolEnd("call_1"),
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_1",
          messageId: "call_1",
          role: "tool",
          content: JSON.stringify({ exit_code: 0, stdout: "main.go\ngo.mod", duration_ms: 12 }, null, 2),
        },
        finished(threadId, runId),
      ]
    }

    case "toolDone": {
      const msg: RunEvent[] = [
        started(threadId, runId),
        toolStart("call_1", "read_file", "m-1"),
        toolArgs("call_1", JSON.stringify({ file_path: "/tmp/x.txt", line_start: 1, line_end: 20 })),
        toolEnd("call_1"),
        { type: "TEXT_MESSAGE_START", messageId: "m-2", role: "assistant", name: "main" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m-2", delta: "已经读完这个文件。" },
        { type: "TEXT_MESSAGE_END", messageId: "m-2" },
      ]
      return [
        ...msg,
        { type: "TOOL_CALL_RESULT", toolCallId: "call_1", messageId: "call_1", content: "package main\n\nfunc main() {}\n", role: "tool" },
        ...announce("m-1"),
        finished(threadId, runId),
      ]
    }

    // ★ toolFailed: a call that came back with an error. ★ The result frame
    //   carries the content the model read; the failure is a **separate**
    //   frame, because the content cannot say what happened to the call.
    case "toolFailed": {
      return [
        started(threadId, runId),
        toolStart("call_1", "read_file", "m-1"),
        toolArgs("call_1", JSON.stringify({ file_path: "/tmp/missing.txt" })),
        toolEnd("call_1"),
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_1",
          messageId: "call_1",
          role: "tool",
          content: "[tool error] file not found: /tmp/missing.txt",
        },
        {
          type: "CUSTOM",
          name: "tool_failed",
          value: {
            tool_call_id: "call_1",
            tool_name: "read_file",
            error: "file not found: /tmp/missing.txt",
          },
        },
        ...announce("m-1"),
        finished(threadId, runId),
      ]
    }

    // ★ toolMany: **two calls in one message**, the way a model asks for
    //   two things at once. ★ The interface gathers the calls that follow
    //   each other into one run — one line on the screen, not two cards.
    case "toolMany": {
      return [
        started(threadId, runId),
        toolStart("call_1", "read_file", "m-1"),
        toolArgs("call_1", JSON.stringify({ file_path: "/tmp/x.txt" })),
        toolStart("call_2", "grep", "m-1"),
        toolArgs("call_2", JSON.stringify({ pattern: "TODO", path: "/tmp" })),
        toolEnd("call_1"),
        toolEnd("call_2"),
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_1",
          messageId: "call_1",
          role: "tool",
          content: "package main\n\nfunc main() {}\n",
        },
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_2",
          messageId: "call_2",
          role: "tool",
          content: "x.txt:3:\t// TODO: fix me\n",
        },
        { type: "TEXT_MESSAGE_START", messageId: "m-2", role: "assistant", name: "main" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m-2", delta: "两个都看过了。" },
        { type: "TEXT_MESSAGE_END", messageId: "m-2" },
        ...announce("m-1"),
        finished(threadId, runId),
      ]
    }

    case "toolConfig": {
      return [
        started(threadId, runId),
        toolStart("call_1", "config_get", "m-1"),
        toolArgs("call_1", JSON.stringify({ path: "agents/main.md" })),
        toolEnd("call_1"),
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_1",
          messageId: "call_1",
          role: "tool",
          content: JSON.stringify({ path: "agents/main.md", exists: true, hot: true }, null, 2),
        },
        finished(threadId, runId),
      ]
    }

    case "toolUnknown": {
      // ★ A tool the title table does not name: an MCP server's tool. The
      //   card shows the name the model called, not the word "tool".
      return [
        started(threadId, runId),
        toolStart("call_1", "mcp__github__create_issue", "m-1"),
        toolArgs("call_1", JSON.stringify({ title: "a bug" })),
        toolEnd("call_1"),
        {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call_1",
          messageId: "call_1",
          role: "tool",
          content: JSON.stringify({ number: 7 }, null, 2),
        },
        finished(threadId, runId),
      ]
    }

    case "longStream": {
      const para = Array.from(
        { length: 40 },
        (_, i) =>
          `第 ${i + 1} 段：滚动跟随要跟着新内容往下走，否则新回复落在视口之外看不见。` +
          `这一段刻意写长一点，好让它在窄屏上折行，占据真实的垂直空间。`,
      ).join("\n\n")
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        ...para.split("").map((ch) => textDelta("m-1", ch)),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "code": {
      const md = [
        "这是两种写法：",
        "",
        "```go",
        "package main",
        "",
        "func main() {",
        "\tprintln(\"hello\")",
        "}",
        "```",
        "",
        "行内代码比如 `panic()` 会渲染成行内的样子。",
      ].join("\n")
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", md),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "table": {
      const md = [
        "| Setting | Description |",
        "| --- | --- |",
        `| timeout | ${"a deliberately long description that must not widen the page ".repeat(4)} |`,
        "| retries | three |",
      ].join("\n")
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", md),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "wideTable": {
      // ★ Twelve columns, so the table's floor (7rem per column) is wider
      //   than the chat column: this is the case where the table is
      //   **meant** to overflow and scroll inside its own wrapper.
      const cols = [
        "alpha",
        "bravo",
        "charlie",
        "delta",
        "echo",
        "foxtrot",
        "golf",
        "hotel",
        "india",
        "juliet",
        "kilo",
        "lima",
      ]
      const md = [
        `| ${cols.join(" | ")} |`,
        `| ${cols.map(() => "---").join(" | ")} |`,
        `| ${cols.map((c) => `${c}-value`).join(" | ")} |`,
      ].join("\n")
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", md),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "lists": {
      const md = [
        "- alpha",
        "- beta",
        "  - nested",
        "",
        "1. first",
        "2. second",
        "",
        "- [ ] todo",
        "- [x] done",
      ].join("\n")
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", md),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "typography": {
      const md = [
        "## 中英混排 Heading",
        "",
        "这是一段包含 **粗体 bold**、*斜体 italic*、`inline_code()` 的中英混排 mixed text，用来检查行高与换行。",
        "",
        "> 引用 quote：中英文混排时保持左侧引用线。",
        "",
        "---",
        "",
        `长链接：https://example.com/${"a".repeat(240)}`,
      ].join("\n")
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", md),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "error":
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", "starting"),
        textEnd("m-1"),
        runError("upstream_error", "upstream provider is unavailable"),
      ]

    case "agentUnavailable":
      return [
        started(threadId, runId),
        runError(
          "agent_unavailable",
          'agent "main" is left out of the tree: the model openai/gpt-4o-mini is not declared under llm/',
        ),
      ]

    case "reasoningDone": {
      const base = 1750000000000
      return [
        started(threadId, runId),
        reasoningStart("m-1", base),
        reasoningDelta("m-1", "先看看这个仓库的结构", base),
        ...reasoningEnd("m-1", base + 1500),
        textStart("m-1", "assistant"),
        textDelta("m-1", `${marker} thought it through`),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
    }

    case "compaction":
      // The compaction lands mid-turn: the boundary goes in before the
      // answer that follows it.
      return [
        started(threadId, runId),
        {
          type: "CUSTOM",
          name: "context_compacted",
          value: { agent: "main", at: "2026-10-29T13:04:11.512Z" },
        },
        textStart("m-1", "assistant"),
        textDelta("m-1", `${marker} answer after the compaction`),
        textEnd("m-1"),
        finished(threadId, runId),
      ]

    default:
      return [
        started(threadId, runId),
        textStart("m-1", "assistant"),
        textDelta("m-1", `${marker} scripted answer`),
        textEnd("m-1"),
        finished(threadId, runId),
      ]
  }
}

function applyToMessage(msg: FakeMessage, ev: RunEvent): void {
  switch (ev.type) {
    case "TEXT_MESSAGE_CONTENT":
      msg.content += String(ev.delta ?? "")
      break
    case "REASONING_MESSAGE_CONTENT": {
      msg.metadata ??= {}
      const meta = msg.metadata
      meta.reasoning = `${String(meta.reasoning ?? "")}${String(ev.delta ?? "")}`
      if (typeof ev.timestamp === "number") {
        if (meta.reasoningStartedAt === undefined) meta.reasoningStartedAt = ev.timestamp
      }
      break
    }
    case "REASONING_MESSAGE_END":
    case "REASONING_END": {
      const meta = msg.metadata
      if (!meta) break
      const start = meta.reasoningStartedAt
      if (typeof start === "number" && typeof ev.timestamp === "number") {
        meta.reasoningMs = ev.timestamp - start
      }
      delete meta.reasoningStartedAt
      break
    }
    case "TOOL_CALL_START": {
      msg.toolCalls ??= []
      const existing = msg.toolCalls.find((t) => t.id === ev.toolCallId)
      if (!existing) {
        msg.toolCalls.push({
          id: String(ev.toolCallId),
          type: "function",
          function: { name: String(ev.toolCallName ?? ""), arguments: "" },
        })
      }
      break
    }
    case "TOOL_CALL_RESULT": {
      msg.toolCallResults ??= []
      msg.toolCallResults.push({ toolCallId: String(ev.toolCallId), content: String(ev.content ?? "") })
      break
    }
    case "TOOL_CALL_ARGS": {
      const tc = msg.toolCalls?.find((t) => t.id === ev.toolCallId)
      if (tc) tc.function.arguments += String(ev.delta ?? "")
      break
    }
    default:
      break
  }
}

function lastUserText(messages: FakeMessage[] | undefined): string {
  if (!Array.isArray(messages)) return ""
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === "user") return typeof m.content === "string" ? m.content : ""
  }
  return ""
}

// ── HTTP ──────────────────────────────────────────────────────────────────

export function startFakeServer(port = 0): FakeServer {
  let threads = seedThreads()
  let requests: string[] = []
  let seq = 0
  let scenario: ScenarioName = "simple"
  let agentsMode: "default" | "multi" | "many" | "grew" = "default"
  let mcpMode: "default" | "empty" | "starting" = "default"
  let projectsMode: "default" | "multi" | "single" = "default"
  // ★ The chooser's answer. ★ It is a mode, not a constant: the client has
  //   to tell "a directory was chosen" from "the chooser was closed" from
  //   "this machine has no chooser", and only a mode can produce the last
  //   two on demand.
  let dirPickMode: "picked" | "cancelled" | "failed" = "picked"
  let dirPickPath = "/tmp/picked-project"
  // ★ The table is **mutable**: the interface can write to it, and a project
  //   that was created has to be in the list the next GET answers with — or
  //   the dialog would show a project that does not exist.
  let fakeProjectTable: FakeProject[] = []
  let defaultRoot = "main"

  // seedProjects fills the table the mode asks for.
  const seedProjects = (mode: "default" | "multi" | "single") => {
    if (mode === "multi") {
      fakeProjectTable = [
        { id: "alpha", name: "Alpha", root: "/tmp/alpha", order: 0, sessionCount: 2 },
        { id: "beta", name: "Beta", root: "/tmp/beta", order: 1, sessionCount: 2 },
      ]
      return
    }
    if (mode === "single") {
      fakeProjectTable = [{ id: "alpha", name: "Alpha", root: "/tmp/alpha", order: 0, sessionCount: 1 }]
      return
    }
    fakeProjectTable = []
  }
  seedProjects(projectsMode)

  const find = (id: string) => threads.find((t) => t.threadId === id)

  // ── the session's announcement channel ─────────────────────────────────
  //
  // ★ The channel is the session's, not a run's: an approval belongs to the
  //   session, and the run that raised it is over by the time anybody can
  //   answer it. ★ A second surface has to hear that the approval was
  //   answered — otherwise it keeps a card the server refuses every answer
  //   on.
  const channels = new Map<string, Set<ReadableStreamDefaultController<Uint8Array>>>()

  // publish hands one fact to the session's subscribers.
  //
  // ★ A session with no subscribers gets nothing: the fact is a
  //   notification, and the durable truth is the transcript.
  const publish = (threadId: string, ev: RunEvent) => {
    const subs = channels.get(threadId)
    if (!subs) return
    const bytes = encode(ev)
    for (const c of subs) {
      try {
        c.enqueue(bytes)
      } catch {
        // The reader is gone.
      }
    }
  }

  // fakeAgents is the agent table the fake server currently serves.
  //
  // ★ The health endpoint answers with the **same** version: the client's
  //   watcher reads the cheap signal and compares it against the one it
  //   already has, so the two have to be the same number.
  const fakeAgents = (): { version: string } => {
    if (agentsMode === "multi") return FAKE_AGENTS_MULTI
    if (agentsMode === "many") return FAKE_AGENTS_MANY
    if (agentsMode === "grew") return FAKE_AGENTS_GREW
    return FAKE_AGENTS
  }

  // fakeProjectOf says which project a session belongs to.
  //
  // ★ It is a **pure function of the thread id and the mode**: the fake has
  //   no project table, and a table that changed under the reader would
  //   show the same conversation in two places.
  //
  // ★ A project that is not in the table any more counts as no project: the
  //   same thing the real server does when a project is deleted — the
  //   conversations fall back to "no project".
  const fakeProjectOf = (threadId: string): string => {
    let id = ""
    if (projectsMode === "multi") {
      if (threadId === THREAD_A || threadId === THREAD_MULTI) id = "alpha"
      else if (threadId === THREAD_B || threadId === THREAD_COMPACT) id = "beta"
    } else if (projectsMode === "single") {
      if (threadId === THREAD_A) id = "alpha"
    }
    if (!id) return ""
    return fakeProjectTable.some((p) => p.id === id) ? id : ""
  }

  // fakeProjects is the project table the fake serves, and the scope.
  //
  // ★ The scope is null in the multi-project mode and names the project in
  //   the single-project mode — the same two answers the real server gives.
  const fakeProjects = (): {
    items: FakeProject[]
    scope: { projectId: string; name: string; root: string } | null
  } => {
    if (projectsMode === "single") {
      const one = fakeProjectTable.find((p) => p.id === "alpha")
      return {
        items: fakeProjectTable,
        scope: one ? { projectId: one.id, name: one.name, root: one.root } : null,
      }
    }
    return { items: fakeProjectTable, scope: null }
  }

  const meta = (t: FakeThread) => ({
    threadId: t.threadId,
    title: t.title,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    messageCount: t.messages.length,
    state: t.state,
    hasPendingApproval: !!t.pendings?.length,
    agentId: t.agentId ?? "main",
    // ★ The project the session belongs to — the same answer the real
    //   server reads from the project table.
    projectId: t.projectId ?? fakeProjectOf(t.threadId),
    // ★ The authorization mode is always sent: a missing field says "this
    //   version does not know about modes", and an empty one would say
    //   "this session has no mode" — two different things.
    authorizationMode: t.authorizationMode ?? "default",
    authorizationConfirmed: t.authorizationConfirmed ?? false,
  })

  function queryParams(u: URL): Record<string, string> {
    const out: Record<string, string> = {}
    u.searchParams.forEach((v, k) => {
      out[k] = v
    })
    return out
  }

  // mimeOf guesses a content type from a file name.
  //
  // ★ The real server derives it the same way: from the **name**, not from
  //   what the client said about the file.
  function mimeOf(name: string): string {
    const ext = name.slice(name.lastIndexOf(".")).toLowerCase()
    switch (ext) {
      case ".png":
        return "image/png"
      case ".jpg":
      case ".jpeg":
        return "image/jpeg"
      case ".gif":
        return "image/gif"
      case ".webp":
        return "image/webp"
      case ".txt":
        return "text/plain"
      case ".md":
      case ".markdown":
        return "text/markdown"
      case ".json":
        return "application/json"
      case ".csv":
        return "text/csv"
      case ".html":
      case ".htm":
        return "text/html"
      case ".xml":
        return "application/xml"
      case ".yaml":
      case ".yml":
        return "application/yaml"
      case ".pdf":
        return "application/pdf"
      case ".zip":
        return "application/zip"
      default:
        return "application/octet-stream"
    }
  }

  // hashedName is the name a file is stored under.
  //
  // ★ The fake mirrors the real server here on purpose: the stored name
  //   carries a hash, so a second upload of the same name does not
  //   overwrite the first one — and the interface still shows the name the
  //   user typed, because the name and the path are two different fields.
  //
  // ★ The hash is over the name, the size and the time, separated by zero
  //   bytes, so "ab" + "12" and "a" + "b12" cannot collide.
  function hashedName(name: string, size: number, mtime: number): string {
    const idx = name.lastIndexOf(".")
    const stem = idx > 0 ? name.slice(0, idx) : name
    const ext = idx > 0 ? name.slice(idx) : ""
    const h = createHash("sha256")
    h.update(name)
    h.update(Buffer.from([0]))
    const n = Buffer.alloc(8)
    n.writeBigUInt64BE(BigInt(size))
    h.update(n)
    h.update(Buffer.from([0]))
    const m = Buffer.alloc(8)
    m.writeBigUInt64BE(BigInt(mtime))
    h.update(m)
    return `${stem}-${h.digest("hex").slice(0, 8)}${ext}`
  }

  async function readJSON(req: Request): Promise<Record<string, any>> {
    const text = await req.text()
    if (!text) return {}
    return JSON.parse(text) as Record<string, any>
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })

  const fail = (status: number, error: string, code: string, retryable = false) =>
    json({ error, code, retryable }, status)

  const notFound = () => fail(404, "session not found", "thread_not_found")

  // ── /v2/settings ────────────────────────────────────────────────────────

  interface SettingFile {
    path: string
    body: string
    rev: string
  }
  const settingsDisk: SettingFile[] = []
  let settingsRev = 0
  const nextRev = () => "rev-" + ++settingsRev

  const seedSettings = () => {
    settingsDisk.length = 0
    settingsRev = 0
    const put = (path: string, body: string) => settingsDisk.push({ path, body, rev: nextRev() })
    put("tools/http.yaml", "methods: [get]\nallows: [request_get]\n")
    // ★ The configuration tools' own file. It is in the real tree, and the
    //   editor must be able to open it — a file the real server has and the
    //   fake does not is a file no spec can see.
    put("tools/config.yaml", "allows: [config_get, config_validate, config_template, config_notices, config_tier]\nmax_read_bytes: 65536\n")
    // ★ An mcps/ file on disk, so the editor can be opened on the partition
    //   that carries YAML like tools/ does. Without it the MCP partition has
    //   no item to select, and "mcps/ is not highlighted" cannot be seen.
    put("mcps/filesystem.yaml", "transport: stdio\ncommand: npx\nargs:\n  - mcp-server-filesystem\ntimeout: 30s\n")
    put("agents/main.md", "---\nmodel: deepseek/flash\ndescription: root\n---\nbody\n")
    // ★ A second agent, so an issue about another file has a file to be
    //   about — and so the editor's link to it goes somewhere.
    put("agents/agent-expert.md", "---\nmodel: openai/gpt-4o-mini\ndescription: expert\n---\nexpert body\n")
    put("llm/deepseek.yaml", "type: openai\nbase_url: https://x\nmodels:\n  - id: flash\n")
    // ★ A skill, so the tree has a folder that is two levels deep — the one
    //   partition whose path is not `<section>/<file>`.
    put("skills/code-review/SKILL.md", "---\ndescription: reviews a diff\n---\nbody\n")
    put("server/config.yaml", 'listen_addr: ":8080"\n')
  }
  seedSettings()

  // ── /v2/secrets ─────────────────────────────────────────────────────────
  //
  // ★ An in-memory keyring. The entries are the ones the **configuration**
  //   names — the same rule the real server follows, because a keyring
  //   cannot be enumerated: an entry whose entity is gone is invisible, and
  //   so is one whose provider file was never written.
  const secretStore = new Map<string, string>()
  // ★ The variables the fake says are set. One entry is stored **and** its
  //   variable is set, so the shadowing case has a stable subject: "the
  //   environment overrides the keyring" is the trap the whole design has to
  //   show, and a fake that never showed it would not test it.
  const secretEnvSet = new Set<string>(["MCP_FILESYSTEM_TOKEN"])
  secretStore.set("mcp:filesystem", "fake-token")

  const secretEntities = (group: string): string[] => {
    const prefix = group === "llm" ? "llm/" : "mcps/"
    return settingsDisk
      .filter((f) => f.path.startsWith(prefix) && f.path.endsWith(".yaml"))
      .map((f) => f.path.slice(prefix.length, -".yaml".length))
      .sort()
  }

  const secretEnvName = (group: string, name: string): string =>
    group === "llm" ? `LLM_${name.toUpperCase()}_API_KEY` : `MCP_${name.toUpperCase()}_TOKEN`

  const secretUser = (group: string, name: string): string => `${group}:${name}`

  const secretItem = (group: string, name: string) => {
    const user = secretUser(group, name)
    const envVar = secretEnvName(group, name)
    const stored = secretStore.has(user)
    const envSet = secretEnvSet.has(envVar)
    return {
      name,
      stored,
      source: stored ? `keyring:${user}` : "",
      effective: envSet ? `env:${envVar}` : stored ? `keyring:${user}` : "none",
      shadowed: stored && envSet,
      envVar,
    }
  }

  const secretList = () => ({
    groups: [
      {
        id: "llm",
        label: "Providers",
        items: secretEntities("llm").map((n) => secretItem("llm", n)),
      },
      {
        id: "mcp",
        label: "MCP servers",
        items: secretEntities("mcp").map((n) => secretItem("mcp", n)),
      },
    ],
  })

  const SETTINGS_MANIFEST = {
    // ★ The order mirrors the real server's partition table
    //   (spec.Categories): llm, agents, server, tools, mcps. The client picks
    //   the **first editable** item when the dialog opens, so a fake with a
    //   different order tests a different file than the real one does.
    categories: [
      { id: "llm", label: "Providers", editable: true, hot: true },
      { id: "agents", label: "Agents", editable: true, hot: true },
      { id: "server", label: "Server", editable: false, hot: false, note: "not hot-reloaded; changes apply on restart" },
      { id: "tools", label: "Tools", editable: true, hot: true },
      // ★ The MCP partition, exactly as the real server ships it: editable
      //   and hot. The client's own list of editable sections is a second
      //   truth — it is what made "mcps/ is not editable" appear.
      { id: "mcps", label: "MCP servers", editable: true, hot: true },
      // ★ A skill is a folder: skills/<name>/SKILL.md. Nested, editable, hot.
      { id: "skills", label: "Skills", editable: true, hot: true },
    ],
    items: [
      { path: "llm/deepseek.yaml", exists: true, hot: true, revision: "r4" },
      { path: "agents/main.md", exists: true, hot: true, revision: "r3" },
      { path: "agents/agent-expert.md", exists: true, hot: true, revision: "r3" },
      { path: "server/config.yaml", exists: true, hot: false, revision: "r5" },
      { path: "tools/http.yaml", exists: true, hot: true, revision: "r1" },
      { path: "tools/config.yaml", exists: true, hot: true, revision: "r1" },
      { path: "mcps/filesystem.yaml", exists: true, hot: true, revision: "r1" },
      { path: "skills/code-review/SKILL.md", exists: true, hot: true, revision: "r1" },
    ],
    templates: {
      agents: "---\nmodel: \ndescription: \n---\n\n# available models: deepseek/flash\n",
      llm: "type: openai\nbase_url: \nmodels: []\n",
      mcps: "transport: stdio\ncommand: mcp-example-server\nargs: []\ntimeout: 30s\ncall_timeout: 60s\n",
      skills: "---\ndescription: \n---\n\n# Instructions\n",
      // ★ The tools section template is **nothing but comments**, exactly as
      //   the real server ships it. A file built from it has no YAML
      //   document at all, so the skeleton the dialog must offer is the
      //   FILE's template — this is the shape the bug lived in.
      tools:
        "# tools/ one file = one tool:\n" +
        "#   http.yaml         request_get / request_post / request_put / request_delete\n" +
        "#   web_search.yaml   duckduckgo_search\n" +
        "#   wikipedia.yaml    wikipedia_search\n" +
        "#   kb.yaml           knowledge base\n" +
        "#   filesystem.yaml   ls / read_file / write_file / edit_file / glob / grep / execute\n" +
        "#   config.yaml       config_get / config_validate / config_template / config_notices / config_tier / config_write\n" +
        "#\n" +
        "# ★ The content of the file IS **that tool's own configuration** (no outer wrapper key).\n" +
        "#   A provider whose configuration is absent mounts nothing, so for those tools\n" +
        "#   the file's presence IS the switch — turning a tool off = deleting that file.\n" +
        "#   The filesystem and configuration tools are mounted either way: for those\n" +
        "#   two, a missing file takes away an exception, not the tool.\n" +
        "#\n" +
        "# ★ tools/ is hot-reloaded: the change takes effect on the next turn, no process restart.\n",
      "tools/config.yaml":
        "# tools/config.yaml\n" +
        "#\n" +
        "# The configuration tools. ★ They are **always mounted** — the provider\n" +
        "#   answers from the configuration service, and no file switches them on.\n" +
        "#   This file names their exceptions and tunes them.\n" +
        "#\n" +
        "# The tools this file configures:\n" +
        "#   config_get  config_validate  config_template  config_notices\n" +
        "#   config_tier  config_write\n" +
        "#\n" +
        "# ★ `allows:` is **additive**, like every other file under tools/: a name\n" +
        "#   here joins the exceptions and never takes one away. It speaks **this\n" +
        "#   file's own vocabulary** — the tool names as they are exposed.\n" +
        "#\n" +
        "# ★ Absent, every tool this provider offers asks — the read-only ones\n" +
        "#   included: this file is what says that a question about the\n" +
        "#   configuration does not cost an approval.\n" +
        "#\n" +
        "# ★ `config_write` is not named below, and that is a **default, not a rule**:\n" +
        "#   it edits the configuration — this file among them — so a change to the\n" +
        "#   configuration should cost an approval. Nothing forbids naming it; to let\n" +
        "#   an agent rewrite the configuration unattended, replace the line below\n" +
        "#   with this one:\n" +
        "#\n" +
        "#   allows: [config_get, config_validate, config_template, config_notices, config_tier, config_write]\n" +
        "#\n" +
        "# ★ The largest file `config_get` hands back. It **refuses** a file bigger\n" +
        "#   than this rather than truncating it: a tool that returns half a file\n" +
        "#   invites the model to edit the half it got and write it back.\n" +
        "#   1024..1048576; the default is 65536.\n" +
        "allows: [config_get, config_validate, config_template, config_notices, config_tier]\n" +
        "\n" +
        "max_read_bytes: 65536\n",
      "tools/filesystem.yaml":
        "# The filesystem tools. ★ They are **always mounted** — this file does not\n" +
        "#   switch them on, it tunes their tiers.\n" +
        "#\n" +
        "# ★ `allows:` here is **additive**: a name joins the exceptions, and it never\n" +
        "#   takes one away.\n" +
        "allows: []\n",
      "tools/http.yaml":
        "# HTTP tool. Writing this file enables it.\n" +
        "#\n" +
        "# ★ methods defaults to get only — write methods (post/put/delete) must be named\n" +
        "#   explicitly, otherwise \"just adding a POST\" turns into an outbound channel.\n" +
        "methods: [get]\n" +
        "headers: {}\n" +
        "timeout: 30s\n",
      "tools/web_search.yaml":
        "# Web search. Writing this file enables it.\n" +
        "#\n" +
        "# ★ provider has only two options: duckduckgo (zero config, zero key) and searxng (self-hosted).\n" +
        "provider: duckduckgo\n" +
        "max_results: 10\n" +
        "timeout: 60s\n" +
        "region: \"\"\n",
      "tools/wikipedia.yaml":
        "# Wikipedia lookup. Writing this file enables it.\n" +
        "top_k: 3\n" +
        "language: zh\n" +
        "timeout: 15s\n" +
        "base_url: \"\"\n",
      "tools/kb.yaml":
        "# Knowledge base. Writing this file enables it.\n" +
        "#\n" +
        "# ★ corpus is the **corpus directory**, relative to the project root. Empty string = knowledge base off.\n" +
        "#   It lives and dies with the index: change the directory without rebuilding the index and it will confidently return unrelated answers.\n" +
        "corpus: \"\"\n" +
        "index: default\n" +
        "# model must point at a model with kind: embedding in llm/*.yaml; empty = pure lexical retrieval.\n" +
        "model: \"\"\n" +
        "query_instruction: \"\"\n" +
        "batch_size: 10\n" +
        "max_batch_chars: 1200\n" +
        "top_k: 8\n",
    },
    modelRefs: ["deepseek/flash"],
    reasoningLevels: { "deepseek/flash": ["off", "low", "high", "max"] },
    configVersion: "fake-v1",
  }

  const hotFor = (path: string) => !path.startsWith("server/")

  // validateProbe answers `/v2/settings/validate` the way the loader answers
  // Diagnostics: a list of issues, each with a line when it has one.
  //
  // ★ The editor asks the server now instead of running its own copy of the
  //   rules, so the fake has to model the two findings the specs are about:
  //   a key written out in plain text, and a file with no YAML document at
  //   all. Everything else validates — which is what "the fake is not a
  //   loader" means, and the real loader's own cases live in Go.
  const validateProbe = (path: string, content: string) => {
    const issues: { path?: string; line: number; severity: "error" | "hint"; message: string }[] = []
    const hasDocument = content.split("\n").some((l) => {
      const t = l.trim()
      return t !== "" && !t.startsWith("#")
    })
    if (!hasDocument) {
      issues.push({
        path,
        line: 0,
        severity: "error",
        message: "the file is empty (or contains only comments)",
      })
      return issues
    }
    if (path.startsWith("llm/")) {
      const m = /^\s*api_key:/m.exec(content)
      if (m) {
        issues.push({
          path,
          line: content.slice(0, m.index).split("\n").length,
          severity: "error",
          message:
            "api_key is no longer read — the key comes from LLM_<PROVIDER>_API_KEY (or from the keyring entry llm:<provider>); delete this line",
        })
      }
    }
    // ★ An agent whose model is not declared is **left out of the tree**: the
    //   tree still loads, the reason is said out loud, and the problem lands
    //   on **that agent's own file** — not on the file being edited. The
    //   notice belongs to the tree, so it is there whichever file is open.
    const expertStillBroken =
      path !== "agents/agent-expert.md" || content.includes("model: openai/gpt-4o-mini")
    if (expertStillBroken) {
      issues.push({
        path: "agents/agent-expert.md",
        line: 0,
        severity: "hint",
        message:
          "agent agent-expert references model openai/gpt-4o-mini which is not declared under llm/; the agent is left out",
      })
    }
    // ★ The same shape for the MCP server: an unset environment variable
    //   leaves its entry out, and the notice is on the server's own file.
    issues.push({
      path: "mcps/memory.yaml",
      line: 0,
      severity: "hint",
      message:
        "env MEMORY_FILE_PATH refers to OPENHERON_MCP_MEMORY_FILE, which is not set; the entry is left out",
    })
    // ★ **The gate.** A change that would take a **working** agent out of the
    //   tree is refused — and the refusal is on the file being edited, because
    //   that is the change being made. The agent that would be lost is named.
    if (path === "agents/main.md" && content.includes("model: deepseek/gone")) {
      issues.push({
        path,
        line: 0,
        severity: "error",
        message:
          'the change would leave the agent "main" out of the tree: the model deepseek/gone is not declared under llm/',
      })
    }
    return issues
  }

  // pathProbe stands in for `spec.ValidatePath` in the two refusals the specs
  // are about: a file name a partition does not accept, and a server name that
  // could not be read back.
  //
  // ★ This is the **server** side of the fake, so it may hold a copy of the
  //   rules — that is what a fake is for. The client holds none.
  const pathProbe = (path: string): Response | null => {
    const [section = "", file = "", extra = ""] = path.split("/")
    const editable = ["agents", "llm", "tools", "mcps", "skills"]
    if (!file || !editable.includes(section)) {
      return fail(400, `unknown config section ${section}`, "config_path_invalid")
    }
    if (section === "skills") {
      // ★ A skill is a folder: skills/<name>/SKILL.md, and the folder name is
      //   the skill's name.
      if (!extra || extra !== "SKILL.md") {
        return fail(400, "skills/ accepts <name>/SKILL.md", "config_path_invalid")
      }
      if (!/^[a-z0-9]+([_-][a-z0-9]+)*$/.test(file)) {
        return fail(
          400,
          "the skill name is its folder name and must match ^[a-z0-9]+([_-][a-z0-9]+)*$",
          "config_path_invalid",
        )
      }
      return null
    }
    if (extra) {
      return fail(400, `${section}/ holds <name>`, "config_path_invalid")
    }
    if (section === "tools") {
      const known = ["config.yaml", "filesystem.yaml", "http.yaml", "kb.yaml", "web_search.yaml", "wikipedia.yaml"]
      if (!known.includes(file)) {
        return fail(400, `tools/ only accepts ${known.join(", ")}; other files here are rejected at load time`, "config_path_invalid")
      }
    }
    if (section === "mcps") {
      const name = file.endsWith(".yaml") ? file.slice(0, -".yaml".length) : ""
      if (!/^[a-z0-9]+(_[a-z0-9]+)*$/.test(name)) {
        return fail(
          400,
          `mcps/ accepts <server>.yaml, and the server name must match ^[a-z0-9]+(_[a-z0-9]+)*$`,
          "config_path_invalid",
        )
      }
    }
    return null
  }

  const writeSetting = (path: string, body: string, baseRevision?: string): Response => {
    // ★ The `api_key:` line is **retired**: the provider's name says where
    //   the key comes from, so a file that carries one is a file the loader
    //   refuses. Any line is refused — not only a literal one.
    if (path.startsWith("llm/") && /^\s*api_key:/m.test(body)) {
      return fail(
        400,
        "api_key is no longer read — the key comes from LLM_<PROVIDER>_API_KEY (or from the keyring entry llm:<provider>); delete this line",
        "config_key_field_retired",
      )
    }
    if (body.includes("BROKEN")) {
      return fail(
        422,
        'the change would leave the agent "main" out of the tree: the model deepseek/gone is not declared under llm/',
        "config_would_break_merge",
      )
    }
    const existing = settingsDisk.find((f) => f.path === path)
    if (existing && baseRevision && existing.rev !== baseRevision) {
      return fail(409, "this file changed on disk", "config_write_conflict")
    }
    if (existing) {
      existing.body = body
      existing.rev = nextRev()
    } else {
      settingsDisk.push({ path, body, rev: nextRev() })
    }
    return json({
      path,
      revision: settingsDisk.find((f) => f.path === path)!.rev,
      configVersion: "fake-v2",
      applied: !body.includes("NO_WATCH"),
    })
  }

  async function handleRun(req: Request): Promise<Response> {
    if (!(scenario in SCENARIOS)) {
      return fail(400, `unknown scenario: ${scenario}`, "invalid_body")
    }

    let body: {
      threadId?: string
      runId?: string
      query?: string
      messages?: FakeMessage[]
      resume?: unknown[]
      attachments?: { name: string; path: string; size?: number }[]
    }
    try {
      body = await req.json()
    } catch {
      return fail(400, "invalid body", "invalid_body")
    }

    const runId = body.runId ?? `run-${++seq}`
    let thread = body.threadId ? find(body.threadId) : undefined

    // \u2605 stillRunning is the scenario that leaves a live turn behind: the
    //
    //   run stays open in the ledger and the session stays busy.
    const stillRunning = scenario === "busySession" || scenario === "slowRun"

    // ★ resumedStaysLive keeps the round that continues after an answer
    //   open. ★ It is what a second surface attaches to: the server refuses
    //   a run that is not live.
    const resumedStaysLive = scenario === "approvalLive"

    // ★ cutLive: the round goes on after its stream was cut — it raises its
    //   approval a moment later. ★ The attach has to wait for the round:
    //   the round is what ends, not the connection.
    const cutLive = scenario === "cutLive"

    if (!body.threadId) {
      return fail(400, "threadId is required; create the session with POST /v2/sessions first", "invalid_body")
    }
    if (!thread) return notFound()

    if (Array.isArray(body.resume) && body.resume.length > 0) {
      if (!thread) return notFound()
      const answers = body.resume as {
        interruptId: string
        payload?: { approved: boolean; reason?: string }
      }[]
      const pendings = thread.pendings ?? []
      if (pendings.length === 0) {
        return fail(409, "interruptId does not match", "interrupt_mismatch")
      }
      for (const a of answers) {
        if (!pendings.some((p) => p.interruptId === a.interruptId)) {
          return fail(409, "interruptId does not match", "interrupt_mismatch")
        }
      }
      const approved = answers[0]?.payload?.approved ?? false
      thread.pendings = undefined
      thread.state = "running"
      thread.messages.push({
        id: "call_1-result",
        role: "tool",
        content: approved ? "written" : `denied: ${answers[0]?.payload?.reason ?? "rejected by user"}`,
        toolCallId: "call_1",
      })
      const msg: FakeMessage = { id: `m-${++seq}`, role: "assistant", content: "" }
      thread.messages.push(msg)
      const events = eventsFor("simple", thread.threadId, MARKER_A, runId)
      // ★ The "cutResume" scenario: the round that follows the answer is cut
      //   before its last frame, and it raises a **new** approval. ★ This is
      //   the case the user reported — the approval after the answer never
      //   showed up, and only a reload brought it back.
      const cutResume = scenario === "cutResume"
      // ★ The cut round never says how it ended: its last frame is the one
      //   the client must not see.
      const sent = cutResume ? events.slice(0, -1) : events
      for (const ev of sent) applyToMessage(msg, ev)

      // ★ The run is a row in the ledger **before** anything is announced: a
      //   surface that attaches on the announcement must find it live.
      const resumed: FakeRun = {
        runId,
        state: cutResume
          ? "waiting_approval"
          : resumedStaysLive
            ? "running"
            : "completed",
        kind: "resume",
        startedAt: new Date().toISOString(),
        events: sent,
        messageId: msg.id,
      }
      thread.runs = [...(thread.runs ?? []), resumed]

      // ★ The approval is gone: it was consumed, and every surface waiting
      //   on it has to hear that its card is stale.
      for (const a of answers) {
        publish(thread.threadId, {
          type: "CUSTOM",
          name: "approval_resolved",
          value: {
            interrupt_id: a.interruptId,
            approved: a.payload?.approved ?? false,
            reason: a.payload?.reason ?? "",
            run_id: runId,
          },
        })
      }
      // ★ And the round that continues the work is announced on the same
      //   channel: the surface that was waiting follows it.
      publish(thread.threadId, {
        type: "CUSTOM",
        name: "run_started",
        value: { run_id: runId, kind: "resume" },
      })

      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ev of sent) c.enqueue(encode(ev))
          if (resumedStaysLive) return
          if (cutResume) {
            // ★ The round raised another approval and was cut before its last
            //   frame. ★ The approval is on the server's side only: the
            //   client has to read it back from the transcript.
            thread!.state = "waiting_approval"
            thread!.pendings = pendingsFrom([
              {
                id: "int-2",
                reason: "tool_call",
                message: "edit_file requires approval",
                toolCallId: "call_2",
                metadata: { toolName: "edit_file", arguments: { file_path: "/tmp/y.txt" } },
              },
            ])
            thread!.usage = USAGE
            c.close()
            return
          }
          thread!.state = "idle"
          thread!.usage = USAGE
          c.close()
        },
      })
      return sse(stream)
    }

    // ★ Attach: the client comes back for a run it already knows. The
    //   request carries the run's id and no question — a question would
    //   mean "start a new run".
    //
    //   ★ Files count as a question: a turn that carries files and no text
    //   is a new turn, not a re-attach.
    if (
      body.runId &&
      !(body.query ?? "").trim() &&
      !body.messages?.length &&
      !body.resume?.length &&
      !body.attachments?.length
    ) {
      const run = (thread.runs ?? []).find((r) => r.runId === body.runId)
      // ★ refusedAttach: the row is still open, but the runtime's turn is
      //   gone. ★ The server refuses on the runtime and the ledger's barrier
      //   comes up later (agentkit/run/bridge.go), so this is what the
      //   client sees in the window between the two — and it has to wait for
      //   the barrier before it reads the transcript.
      if (!run || run.state !== "running" || scenario === "refusedAttach") {
        return fail(404, "the run is no longer live; load the session's history instead", "run_not_live")
      }
      const assistant = thread.messages.find((m) => m.id === run.messageId)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          // The window: what the client missed when it lost the connection.
          for (const ev of run.events) c.enqueue(encode(ev))
          if (cutLive) {
            // ★ The round goes on: the stream stays open until the round
            //   raises its approval, and it closes **without** a last
            //   frame. ★ The approval is on the server's side only — the
            //   client has to read it from the transcript.
            const wait = setInterval(() => {
              if (run.state === "running") return
              clearInterval(wait)
              try {
                c.close()
              } catch {
                // The reader is gone.
              }
            }, 50)
            return
          }
          if (stillRunning) {
            // \u2605 The run goes on. A second surface that attached is
            //
            //   watching the same turn, and the turn does not stop because
            //   somebody looked at it.
            //
            //   The late delta is what proves the attached surface is
            //   still receiving: it was published after the attach.
            setTimeout(() => {
              try {
                c.enqueue(encode(textDelta(run.messageId ?? "m-1", LATE_DELTA)))
              } catch {
                // The reader is gone.
              }
            }, LATE_DELAY_MS)
            return
          }
          // And the rest of the turn.
          for (const ev of run.remaining ?? []) {
            if (assistant) applyToMessage(assistant, ev)
            c.enqueue(encode(ev))
          }
          run.state = "completed"
          run.endedAt = new Date().toISOString()
          thread.state = "idle"
          c.close()
        },
      })
      return sse(stream)
    }

    // ★ The admission gate. A session has at most one live turn, so a
    //   second run is refused — and the running turn is left alone.
    if (scenario === "busySession" && thread.state === "running") {
      return fail(409, "session is busy: a turn is already running on this session", "session_busy")
    }

    thread.state = "running"

    // ★ The session hears that a round began. ★ It is the fact that lets a
    //   surface that did not ask for the round follow it.
    publish(thread.threadId, {
      type: "CUSTOM",
      name: "run_started",
      value: { run_id: runId, kind: "query" },
    })

    const query = (body.query ?? "").trim() || lastUserText(body.messages)
    // ★ A turn with files and no text is still a turn: the question may be
    //   entirely in the attachment.
    const attachments = body.attachments ?? []
    if (!query && attachments.length === 0) {
      return fail(400, "message must not be empty", "empty_message")
    }

    const marker = query.includes(MARKER_B) ? MARKER_B : MARKER_A
    const msgId = `m-${++seq}`
    // ★ The files are recorded on the message, so the history can show
    //   "that image you just sent" long after the turn is over.
    const userMessage: FakeMessage = {
      id: `u-${seq}`,
      role: "user",
      content: query,
      ...(attachments.length > 0
        ? {
            metadata: {
              attachments: attachments.map((a) => ({
                name: a.name,
                path: a.path,
                size: a.size ?? 0,
                mime: mimeOf(a.path),
              })),
            },
          }
        : {}),
    }
    thread.messages.push(userMessage)
    const assistantMsg: FakeMessage = { id: msgId, role: "assistant", content: "" }
    // \u2605 A turn that is still running has not been archived, so its
    //
    //   answer is not in the transcript. The fake keeps the message for
    //   the run's own bookkeeping, but the transcript must not have it: a
    //   second surface that attaches has to see the text **arrive**, not
    //   read it out of the history.
    if (!stillRunning) thread.messages.push(assistantMsg)
    if (thread.title === "New Session") thread.title = query.slice(0, 40)

    // ★ The "dropped" scenario: the connection dies mid-turn, but the run
    //   keeps going — the server archives the turn, not the stream. The
    //   client comes back with the run's id and gets the rest of it.
    if (scenario === "dropped") {
      const head: RunEvent[] = [
        started(thread!.threadId, runId),
        textStart(msgId, "assistant"),
        textDelta(msgId, `${marker} 前半`),
      ]
      const tail: RunEvent[] = [
        textDelta(msgId, `${marker} 后半`),
        textEnd(msgId),
        finished(thread!.threadId, runId),
      ]
      const run: FakeRun = {
        runId,
        state: "running",
        kind: "query",
        startedAt: new Date().toISOString(),
        events: head,
        remaining: tail,
        messageId: assistantMsg.id,
      }
      thread!.runs = [...(thread!.runs ?? []), run]
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ev of head) {
            applyToMessage(assistantMsg, ev)
            c.enqueue(encode(ev))
          }
          // ★ The connection dies here. The run does not.
          c.close()
        },
      })
      return sse(stream)
    }

    // ★ The "cutApproval" scenario: the round's stream is cut before its
    //   last frame, and the round ends with an approval. ★ The approval
    //   never reaches the wire — the real server does the same when a
    //   subscriber falls behind (agentkit/run/publish.go), and it writes no
    //   terminal frame for a cut stream (transport/transport.go).
    //
    //   ★ The client has to find the approval by itself: the ledger says
    //   the round is over, and the transcript holds what it raised.
    if (scenario === "cutApproval") {
      const events = eventsFor("approval", thread!.threadId, marker, runId)
      const cut = events.slice(0, -1)
      const fin = events.at(-1)
      const hits = fin?.outcome?.type === "interrupt" ? (fin.outcome.interrupts ?? []) : []
      for (const ev of cut) applyToMessage(assistantMsg, ev)
      thread!.runs = [
        ...(thread!.runs ?? []),
        {
          runId,
          state: "waiting_approval",
          kind: "query",
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          events: cut,
          messageId: assistantMsg.id,
        },
      ]
      thread!.state = "waiting_approval"
      thread!.pendings = pendingsFrom(hits)
      thread!.usage = USAGE
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ev of cut) c.enqueue(encode(ev))
          // ★ The stream is cut: there is no terminal frame. ★ The client
          //   must not read this as "the round said everything it had to
          //   say" — the approval is still waiting, and only the transcript
          //   knows.
          c.close()
        },
      })
      return sse(stream)
    }

    // ★ The "cutLive" scenario: the round's stream is cut and the round goes
    //   on — it raises its approval a moment later. ★ The approval is never
    //   on the wire: the client has to wait for the round to end and read
    //   the transcript, because the transcript is the only place it is.
    if (scenario === "cutLive") {
      const head: RunEvent[] = [
        started(thread!.threadId, runId),
        textStart(msgId, "assistant"),
        textDelta(msgId, `${marker} working`),
      ]
      for (const ev of head) applyToMessage(assistantMsg, ev)
      thread!.runs = [
        ...(thread!.runs ?? []),
        {
          runId,
          state: "running",
          kind: "query",
          startedAt: new Date().toISOString(),
          events: head,
          messageId: assistantMsg.id,
        },
      ]
      thread!.state = "running"
      // ★ The round raises its approval a moment later, and there is no
      //   stream left to carry it.
      const hit: RawInterrupt = {
        id: "int-1",
        reason: "tool_call",
        message: "write_file requires approval",
        toolCallId: "call_1",
        metadata: { toolName: "write_file", arguments: { file_path: "/tmp/x.txt" } },
      }
      setTimeout(() => {
        const run = (thread!.runs ?? []).find((r) => r.runId === runId)
        if (run) run.state = "waiting_approval"
        thread!.pendings = pendingsFrom([hit])
        thread!.state = "waiting_approval"
      }, 1500)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ev of head) c.enqueue(encode(ev))
          // ★ The stream is cut: the round goes on without it.
          c.close()
        },
      })
      return sse(stream)
    }

    // ★ approvalOnChannel: the round's stream is cut, and the approval
    //   reaches the surface over the **session's channel**. ★ The channel
    //   carries the card's data (agentkit/run/announce.go), so a surface
    //   that never saw the run can still show what it is being asked.
    //
    //   ★ The transcript and the ledger catch up later on purpose: a card
    //   that is on screen before they do can only have come from the
    //   channel.
    if (scenario === "approvalOnChannel") {
      const head: RunEvent[] = [
        started(thread!.threadId, runId),
        textStart(msgId, "assistant"),
        textDelta(msgId, `${marker} working`),
      ]
      for (const ev of head) applyToMessage(assistantMsg, ev)
      thread!.runs = [
        ...(thread!.runs ?? []),
        {
          runId,
          state: "running",
          kind: "query",
          startedAt: new Date().toISOString(),
          events: head,
          messageId: assistantMsg.id,
        },
      ]
      thread!.state = "running"
      const hit: RawInterrupt = {
        id: "int-1",
        reason: "tool_call",
        message: "write_file requires approval",
        toolCallId: "call_1",
        metadata: { toolName: "write_file", arguments: { file_path: "/tmp/x.txt" } },
      }
      // ★ The approval lands: the session hears about it right away.
      setTimeout(() => {
        publish(thread!.threadId, approvalPendingFrame(hit, runId))
      }, 1000)
      // ★ The ledger and the transcript catch up later.
      setTimeout(() => {
        const run = (thread!.runs ?? []).find((r) => r.runId === runId)
        if (run) run.state = "waiting_approval"
        thread!.pendings = pendingsFrom([hit])
        thread!.state = "waiting_approval"
      }, 8000)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ev of head) c.enqueue(encode(ev))
          // ★ The stream is cut: the round goes on without it.
          c.close()
        },
      })
      return sse(stream)
    }

    // ★ refusedAttach: the round's stream is cut, the client comes back for
    //   it, and the server refuses the attach — while the ledger's row is
    //   still open. ★ The row closes a moment later, and that is when the
    //   approval is on disk: the runtime released its turn first, so the
    //   refusal says nothing about the approval (agentkit/run/bridge.go).
    if (scenario === "refusedAttach") {
      const head: RunEvent[] = [
        started(thread!.threadId, runId),
        textStart(msgId, "assistant"),
        textDelta(msgId, `${marker} working`),
      ]
      for (const ev of head) applyToMessage(assistantMsg, ev)
      thread!.runs = [
        ...(thread!.runs ?? []),
        {
          runId,
          state: "running",
          kind: "query",
          startedAt: new Date().toISOString(),
          events: head,
          messageId: assistantMsg.id,
        },
      ]
      thread!.state = "running"
      const hit: RawInterrupt = {
        id: "int-1",
        reason: "tool_call",
        message: "write_file requires approval",
        toolCallId: "call_1",
        metadata: { toolName: "write_file", arguments: { file_path: "/tmp/x.txt" } },
      }
      setTimeout(() => {
        // ★ The barrier goes up: the row closes and the approval lands.
        const run = (thread!.runs ?? []).find((r) => r.runId === runId)
        if (run) {
          run.state = "waiting_approval"
          run.endedAt = new Date().toISOString()
        }
        thread!.pendings = pendingsFrom([hit])
        thread!.state = "waiting_approval"
      }, 900)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ev of head) c.enqueue(encode(ev))
          // ★ The stream is cut: the round goes on without it.
          c.close()
        },
      })
      return sse(stream)
    }

    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        const events = eventsFor(scenario, thread!.threadId, marker, runId)
        const startedAt = new Date().toISOString()
        const complete = () => {
          if (cancelled) return
          // ★ The run is a row in the ledger — the client scans it to learn
          //   whether its run is still going.
          //
          //   A scenario that keeps the session busy leaves the run open:
          //   the session's state and the ledger must agree, or the client
          //   gets two different answers to the same question.
          thread!.runs = [
            ...(thread!.runs ?? []),
            {
              runId,
              state: stillRunning ? "running" : "completed",
              kind: "query",
              startedAt,
              ...(stillRunning ? {} : { endedAt: new Date().toISOString() }),
              events,
              messageId: assistantMsg.id,
            },
          ]
          const fin = events.at(-1)
          const hits = fin?.outcome?.type === "interrupt" ? (fin.outcome.interrupts ?? []) : []
          if (hits.length > 0) {
            thread!.state = "waiting_approval"
            thread!.pendings = pendingsFrom(hits)
          } else if (scenario === "busySession") {
            // ★ The session keeps its live turn: the stream stays open and
            //   the state stays "running", so the next run meets the gate.
            thread!.state = "running"
          } else {
            thread!.state = "idle"
          }
          thread!.usage = USAGE
          if (scenario !== "slowRun" && scenario !== "busySession") c.close()
        }

        if (scenario === "agentWorkflowLive" || scenario === "agentWorkflowTempo") {
          let index = 0
          const tick = () => {
            if (cancelled) return
            if (index >= events.length) {
              complete()
              return
            }
            const ev = events[index++]!
            applyToMessage(assistantMsg, ev)
            c.enqueue(encode(ev))
            setTimeout(tick, scenario === "agentWorkflowTempo" ? 1000 : 220)
          }
          tick()
          return
        }

        for (const ev of events) {
          applyToMessage(assistantMsg, ev)
          c.enqueue(encode(ev))
        }
        complete()
      },
      cancel() {
        cancelled = true
        if (thread && thread.state === "running") thread.state = "idle"
      },
    })
    return sse(stream)
  }

  const server = Bun.serve({
    port,
    // ★ The session's announcement channel is a long-lived request, and
    //   Bun's default idle timeout is ten seconds — which would cut the
    //   channel in the middle of the very wait it exists for. ★ Zero
    //   disables the timeout; the client closes the channel when it goes.
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const path = url.pathname
      requests.push(`${req.method} ${path}`)

      if (path === "/v2/agents") {
        return json(fakeAgents())
      }
      if (path === "/v2/mcps" && req.method === "GET") {
        const agent = url.searchParams.get("agent") ?? "main"
        // ★ "starting" is a state of its own: the server is on its way,
        //   and the panel has to tell it apart from a broken one.
        const servers =
          mcpMode === "empty"
            ? []
            : mcpMode === "starting"
              ? [...FAKE_MCP_SERVERS, FAKE_MCP_STARTING_SERVER]
              : FAKE_MCP_SERVERS
        return json({ agent, servers })
      }
      if (path === "/v2/health") {
        // ★ The cheap signal the client's watcher reads: the configuration's
        //   fingerprint, and nothing else.
        return json({ ok: true, configVersion: fakeAgents().version })
      }

      if (path === "/__fake/reset" && req.method === "POST") {
        threads = seedThreads()
        seedSettings()
        requests.length = 0
        seq = 0
        scenario = "simple"
        agentsMode = "default"
        mcpMode = "default"
        projectsMode = "default"
        seedProjects("default")
        dirPickMode = "picked"
        dirPickPath = "/tmp/picked-project"
        defaultRoot = "main"
        return json({ ok: true })
      }
      if (path === "/__fake/default-root" && req.method === "POST") {
        const agent = url.searchParams.get("agent") ?? ""
        if (!fakeAgentIds().has(agent)) {
          return fail(400, `unknown agent: ${agent}`, "agent_not_found")
        }
        defaultRoot = agent
        return json({ ok: true, defaultRoot })
      }
      if (path === "/__fake/mcp-mode" && req.method === "POST") {
        const mode = url.searchParams.get("mode") ?? "default"
        mcpMode = mode === "empty" ? "empty" : mode === "starting" ? "starting" : "default"
        return json({ ok: true, mode: mcpMode })
      }
      if (path === "/__fake/threads/clear" && req.method === "POST") {
        threads = []
        return json({ ok: true })
      }
      if (path === "/__fake/agents-mode" && req.method === "POST") {
        const mode = url.searchParams.get("mode") ?? "default"
        if (mode !== "default" && mode !== "multi" && mode !== "many" && mode !== "grew") {
          return fail(400, `unknown agents mode: ${mode}`, "invalid_body")
        }
        agentsMode = mode
        return json({ ok: true, mode: agentsMode })
      }
      // ★ The project mode: "default" has no projects at all, "multi" has
      //   two of them and no scope, "single" has one and a scope.
      if (path === "/__fake/projects-mode" && req.method === "POST") {
        const mode = url.searchParams.get("mode") ?? "default"
        if (mode !== "default" && mode !== "multi" && mode !== "single") {
          return fail(400, `unknown projects mode: ${mode}`, "invalid_body")
        }
        projectsMode = mode
        seedProjects(mode)
        return json({ ok: true, mode: projectsMode })
      }
      // ★ The chooser's mode: which of the three answers it gives.
      if (path === "/__fake/dir-pick" && req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as {
          mode?: string
          path?: string
        }
        const mode = body.mode ?? "picked"
        if (mode !== "picked" && mode !== "cancelled" && mode !== "failed") {
          return fail(400, `unknown dir pick mode: ${mode}`, "invalid_body")
        }
        dirPickMode = mode
        if (body.path) dirPickPath = body.path
        return json({ ok: true, mode: dirPickMode, path: dirPickPath })
      }
      if (path === "/__fake/scenario" && req.method === "POST") {
        const name = new URL(req.url).searchParams.get("name") ?? ""
        if (!(name in SCENARIOS)) return fail(400, `unknown scenario: ${name}`, "invalid_body")
        scenario = name as ScenarioName
        return json({ ok: true, scenario })
      }
      if (path === "/__fake/threads" && req.method === "GET") {
        return json({ items: threads.map(meta) })
      }

      if (path === "/v2/commands" && req.method === "GET") {
        return json({ commands: FAKE_COMMANDS })
      }

      if (path === "/v2/skills" && req.method === "GET") {
        return json({ skills: FAKE_SKILLS })
      }

      if (path === "/v2/project/files" && req.method === "GET") {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase()
        const rawLimit = url.searchParams.get("limit")
        const parsed = rawLimit === null ? 50 : Number(rawLimit)
        if (!Number.isFinite(parsed)) return fail(400, "limit must be a number", "invalid_body")
        const limit = Math.max(1, Math.min(200, Math.trunc(parsed)))
        const matches = FAKE_PROJECT_FILES.filter((p) => p.toLowerCase().includes(q))
        return json({
          files: matches.slice(0, limit).map((p) => ({ path: p })),
          truncated: matches.length > limit,
        })
      }

      if (path === "/v2/settings" && req.method === "GET") {
        return json(SETTINGS_MANIFEST)
      }

      // ★ The secret surface: two namespaces, one shape. The group is in the
      //   path, so "delete everything" is scoped by the request itself.
      if (path === "/v2/secrets" && req.method === "GET") {
        return json(secretList())
      }

      const secretOne = /^\/v2\/secrets\/([^/]+)\/([^/]+)$/.exec(path)
      if (secretOne) {
        const group = decodeURIComponent(secretOne[1])
        const name = decodeURIComponent(secretOne[2])
        if (group !== "llm" && group !== "mcp") {
          return fail(404, "the group must be llm or mcp", "invalid_body")
        }
        if (req.method === "PUT") {
          const body = (await readJSON(req))
          const value = typeof body.value === "string" ? body.value.trim() : ""
          if (value === "") return fail(400, "the value is empty", "invalid_body")
          secretStore.set(secretUser(group, name), value)
          // ★ The answer carries no value: the interface shows where a key
          //   is and whether it is in force, never what it is.
          return json({ group, ...secretItem(group, name) })
        }
        if (req.method === "DELETE") {
          const had = secretStore.delete(secretUser(group, name))
          return json({ group, name, deleted: had ? 1 : 0 })
        }
      }

      const secretGroup = /^\/v2\/secrets\/([^/]+)$/.exec(path)
      if (secretGroup && req.method === "DELETE") {
        const group = decodeURIComponent(secretGroup[1])
        if (group !== "llm" && group !== "mcp") {
          return fail(404, "the group must be llm or mcp", "invalid_body")
        }
        let deleted = 0
        for (const name of secretEntities(group)) {
          if (secretStore.delete(secretUser(group, name))) deleted++
        }
        return json({ group, deleted })
      }

      if (path === "/v2/settings/validate" && req.method === "POST") {
        const body = (await readJSON(req))
        const issues = validateProbe(body.path ?? "", body.content ?? "")
        return json({
          ok: !issues.some((i) => i.severity === "error"),
          issues,
          configVersion: "fake-v1",
        })
      }

      if (path === "/v2/settings/item") {
        const body = req.method === "GET" ? queryParams(url) : await readJSON(req)
        if (req.method === "GET") {
          const found = settingsDisk.find((f) => f.path === body.path)
          return json({
            path: body.path,
            content: found?.body ?? "",
            exists: !!found,
            revision: found?.rev ?? "",
            hot: hotFor(body.path),
          })
        }
        if (req.method === "POST" || req.method === "PUT") {
          const refused = pathProbe(body.path ?? "")
          if (refused) return refused
          return writeSetting(body.path, body.content ?? "", body.baseRevision)
        }
        if (req.method === "DELETE") {
          const i = settingsDisk.findIndex((f) => f.path === body.path)
          if (i < 0) return fail(404, "no such file", "config_path_invalid")
          settingsDisk.splice(i, 1)
          return json({ path: body.path, revision: "", configVersion: "fake-v2", applied: true })
        }
      }

      if (path === "/v2/run" && req.method === "POST") return handleRun(req)

      if (path === "/v2/sessions" && req.method === "GET") {
        return json({ items: threads.map(meta) })
      }

      // ★ The project table and the scope of this process. ★ It is a
      //   separate endpoint from the session list, and the client joins the
      //   two by the project id.
      if (path === "/v2/projects" && req.method === "GET") {
        return json(fakeProjects())
      }

      // ★ The write side of the table. ★ The interface creates, renames and
      //   deletes projects, so the fake answers the way the server does —
      //   including the refusal: a project without a root is refused, and a
      //   project that is not in the table is a 404 with its own code.
      if (path === "/v2/projects" && req.method === "POST") {        const body = (await req.json().catch(() => ({}))) as { name?: string; root?: string }
        const root = (body.root ?? "").trim()
        if (!root) return fail(400, "the project root must not be empty", "invalid_body")
        const existing = fakeProjectTable.find((p) => p.root === root)
        if (existing) return json(existing)
        const slug = (root.split(/[\\/]/).filter(Boolean).pop() ?? "project")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
        let id = slug || "project"
        let n = 1
        while (fakeProjectTable.some((p) => p.id === id)) {
          n += 1
          id = `${slug || "project"}-${n}`
        }
        const p: FakeProject = {
          id,
          name: (body.name ?? "").trim() || slug || "project",
          root,
          order: fakeProjectTable.length,
          sessionCount: 0,
        }
        fakeProjectTable.push(p)
        return json(p, 201)
      }

      const projectRoute = path.match(/^\/v2\/projects\/([^/]+)$/)
      if (projectRoute && req.method === "PATCH") {
        const p = fakeProjectTable.find((x) => x.id === projectRoute[1])
        if (!p) return fail(404, `no such project: ${projectRoute[1]}`, "project_not_found")
        const body = (await req.json().catch(() => ({}))) as {
          name?: string
          root?: string
          order?: number
        }
        if (body.name !== undefined) {
          const name = body.name.trim()
          // ★ The server refuses an empty name on a rename: the project
          //   already has one, and an empty name would take it away.
          if (!name) return fail(400, "the project name must not be empty", "invalid_body")
          p.name = name
        }
        if (body.root !== undefined) {
          const root = body.root.trim()
          if (!root) return fail(400, "the project root must not be empty", "invalid_body")
          p.root = root
        }
        if (typeof body.order === "number") p.order = body.order
        return json(p)
      }

      if (projectRoute && req.method === "DELETE") {
        const idx = fakeProjectTable.findIndex((x) => x.id === projectRoute[1])
        if (idx < 0) return fail(404, `no such project: ${projectRoute[1]}`, "project_not_found")
        fakeProjectTable.splice(idx, 1)
        // ★ The sessions are not deleted: they fall back to "no project".
        return json({ id: projectRoute[1] })
      }

      // ★ The folder chooser. ★ The real one opens the operating system's
      //   own dialog on the machine the server runs on, so the fake answers
      //   with a fixed path — and with the three outcomes the client has to
      //   tell apart: a directory, a closed chooser, and a machine that
      //   cannot open one.
      if (path === "/v2/fs/pick-directory" && req.method === "POST") {
        if (dirPickMode === "cancelled") return json({ picked: false, path: "" })
        if (dirPickMode === "failed") {
          return fail(503, "this machine has no folder chooser — type the path instead",
            "directory_picker_unavailable")
        }
        return json({ picked: true, path: dirPickPath })
      }

      if (path === "/v2/sessions" && req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as {
          agentId?: string
          projectId?: string
          authorizationMode?: string
          authorizationConfirmed?: boolean
        }
        const agentId = (body.agentId ?? "").trim()
        if (agentId && !fakeAgentIds().has(agentId)) {
          return fail(400, `agent not found: ${agentId}`, "agent_not_found")
        }
        const projectId = (body.projectId ?? "").trim()
        if (projectId && !fakeProjects().items.some((p) => p.id === projectId)) {
          return fail(404, `no such project: ${projectId}`, "project_not_found")
        }
        // ★ The mode a session is born with. ★ It is checked **before** the
        //   session exists, the way the real server checks it — a request
        //   that cannot be honoured must not leave a session behind.
        const mode = (body.authorizationMode ?? "").trim()
        if (mode && mode !== "default" && mode !== "trusted" && mode !== "full") {
          return fail(400, `unknown authorization mode: ${mode}`, "invalid_body")
        }
        if (mode === "full" && body.authorizationConfirmed !== true) {
          return fail(
            409,
            "full authorization needs an explicit confirmation",
            "confirmation_required",
          )
        }
        const t: FakeThread = {
          threadId: `new-${++seq}`,
          title: "New Session",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          messages: [],
          state: "idle",
          agentId: agentId || defaultRoot,
          projectId,
          files: [],
          ...(mode ? { authorizationMode: mode as FakeThread["authorizationMode"] } : {}),
          ...(mode === "full" ? { authorizationConfirmed: true } : {}),
        }
        threads.push(t)
        return json(meta(t), 201)
      }

      const sw = path.match(/^\/v2\/sessions\/([^/]+)\/agent$/)
      if (sw && req.method === "PATCH") {
        const t = find(sw[1])
        if (!t) return notFound()
        const body = (await req.json().catch(() => ({}))) as { agentId?: string }
        const id = (body.agentId ?? "").trim()
        if (!id) return fail(400, "agentId must not be empty", "invalid_body")
        if (!fakeAgentIds().has(id)) {
          return fail(400, `agent not found: ${id}`, "agent_not_found")
        }
        if (t.state !== "idle" || t.pendings?.length) {
          return fail(409, "session is busy; finish or stop the run first", "agent_busy")
        }
        t.agentId = id
        return json(meta(t))
      }

      // ★ The session's authorization mode. ★ It is the session's own
      //   property, and the server is the one that refuses `full` until the
      //   session confirmed it — the client asks, the server answers.
      const authz = path.match(/^\/v2\/sessions\/([^/]+)\/authorization$/)
      if (authz && req.method === "PATCH") {
        const t = find(authz[1])
        if (!t) return notFound()
        const body = (await req.json().catch(() => ({}))) as { mode?: string; confirm?: boolean }
        const mode = (body.mode ?? "").trim()
        if (mode !== "default" && mode !== "trusted" && mode !== "full") {
          return fail(400, `unknown authorization mode: ${mode}`, "invalid_body")
        }
        // ★ The confirmation belongs to the session: once it is given, the
        //   server does not ask again — a second surface reads the same
        //   fact off the session and stays quiet.
        if (mode === "full" && !t.authorizationConfirmed && body.confirm !== true) {
          return fail(
            409,
            "full authorization needs an explicit confirmation",
            "confirmation_required",
          )
        }
        t.authorizationMode = mode
        if (mode === "full") t.authorizationConfirmed = true
        return json(meta(t))
      }

      // ★ The session's announcement channel. ★ It has no terminal frame:
      //   it ends when the client goes away.
      const evs = path.match(/^\/v2\/sessions\/([^/]+)\/events$/)
      if (evs && req.method === "GET") {
        const t = find(evs[1])
        if (!t) return notFound()
        const id = t.threadId
        // ★ cancel() has no controller in scope, so the reader keeps one.
        let reader: ReadableStreamDefaultController<Uint8Array> | null = null
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            reader = c
            let subs = channels.get(id)
            if (!subs) {
              subs = new Set()
              channels.set(id, subs)
            }
            subs.add(c)
            // ★ The channel says "I am here" right away. ★ A fetch does not
            //   resolve until the first byte arrives, and a client that is
            //   not reading yet has not heard the facts.
            c.enqueue(keepalive())
          },
          cancel() {
            const subs = channels.get(id)
            if (!subs || !reader) return
            subs.delete(reader)
            if (subs.size === 0) channels.delete(id)
          },
        })
        return sse(stream)
      }

      const m = path.match(/^\/v2\/sessions\/([^/]+)(\/messages)?$/)
      if (m) {
        const t = find(m[1])
        if (!t) return notFound()
        if (!m[2]) return json(meta(t))
        return json({
          threadId: t.threadId,
          state: t.state,
          messages: t.messages,
          pendingApprovals: t.pendings,
          usage: t.usage,
        })
      }

      // ★ The run ledger's scan. It is the truth about "is my run still
      //   going" — the stream cannot say that, because the run outlives
      //   the stream.
      const runsRoute = path.match(/^\/v2\/sessions\/([^/]+)\/runs$/)
      if (runsRoute) {
        const t = find(runsRoute[1])
        if (!t) return notFound()
        const items = (t.runs ?? []).map((r) => ({
          runId: r.runId,
          state: r.state,
          kind: r.kind,
          epoch: 1,
          startedAt: r.startedAt,
          ...(r.endedAt ? { endedAt: r.endedAt } : {}),
        }))
        const active = items.find((r) => r.state === "running" || r.state === "starting")
        return json({ items, ...(active ? { activeRunId: active.runId } : {}) })
      }

      // ★ The session's operation log — the timeline of what happened.
      //
      //   ★ The order is **ascending**: the timeline is read from the top
      //     down, like a log. ★ `after` skips the lines a client already
      //     has, and `limit` keeps the last n of what is left — and the
      //     total counts what the filter selected, before the limit cut
      //     the tail off.
      const operationsRoute = path.match(/^\/v2\/sessions\/([^/]+)\/operations$/)
      if (operationsRoute && req.method === "GET") {
        const t = find(operationsRoute[1])
        if (!t) return notFound()
        const afterRaw = url.searchParams.get("after")
        const after = afterRaw === null ? 0 : Number(afterRaw)
        if (!Number.isFinite(after) || after < 0) {
          return fail(400, "after must be a sequence number", "invalid_body")
        }
        const limitRaw = url.searchParams.get("limit")
        const limit = limitRaw === null ? 0 : Number(limitRaw)
        if (!Number.isFinite(limit) || limit < 0) {
          return fail(400, "limit must be a non-negative number", "invalid_body")
        }
        const selected = (t.operations ?? []).filter((o) => o.seq > after)
        const items = limit > 0 ? selected.slice(selected.length - limit) : selected
        return json({ threadId: t.threadId, total: selected.length, items })
      }

      // ★ The bytes of one file, for the preview.
      //
      //	★ The server never interprets the content — it hands the bytes
      //	  back with a content type that keeps a script from running. The
      //	  four shapes are the real server's: a picture, a PDF, text as
      //	  **text/plain**, and everything else as a download.
      const rawRoute = path.match(/^\/v2\/sessions\/([^/]+)\/files\/raw$/)
      if (rawRoute) {
        const t = find(rawRoute[1])
        if (!t) return notFound()
        const target = url.searchParams.get("path") ?? ""
        if (!target.trim()) {
          return fail(400, "path is required", "invalid_file_name")
        }
        const entry = t.files.find((f) => f.path === target)
        if (!entry) {
          return fail(404, "no such file in the session workspace", "invalid_file_name")
        }
        const bytes = t.blobs?.get(target)
        if (!bytes) {
          return fail(404, "no such file in the session workspace", "invalid_file_name")
        }
        const mime = entry.mime
        if (mime === "image/png" || mime === "image/jpeg" || mime === "image/gif" || mime === "image/webp") {
          return new Response(bytes, { headers: { "Content-Type": mime } })
        }
        if (mime === "application/pdf") {
          return new Response(bytes, { headers: { "Content-Type": mime } })
        }
        if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml" || mime === "application/yaml") {
          // ★ Text is always text/plain: an uploaded page must not become
          //   a document the browser renders.
          return new Response(bytes, { headers: { "Content-Type": "text/plain; charset=utf-8" } })
        }
        return new Response(bytes, {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`,
          },
        })
      }

      const p = path.match(/^\/v2\/sessions\/([^/]+)\/(files|abort|compact)$/)
      if (p) {
        const t = find(p[1])
        if (!t) return notFound()
        if (p[2] === "abort") {
          // ★ The abort really stops the turn: the session goes idle and
          //   the pending approval dies with it. Otherwise "stop, then
          //   take over" could not be tested — the session would stay
          //   busy forever.
          const wasRunning = t.state === "running"
          t.state = "idle"
          t.pendings = undefined
          // ★ The abort closes the run in the ledger too. The client's scan
          //   asks the ledger, so a run that stays open there would keep
          //   the session busy after it was stopped.
          for (const r of t.runs ?? []) {
            if (r.state === "running") {
              r.state = "completed"
              r.endedAt = new Date().toISOString()
            }
          }
          return json({ aborted: wasRunning })
        }
        if (p[2] === "compact") {
          // The compaction takes a model call, so it is not instant: the
          // client has something to show while it runs.
          await new Promise((r) => setTimeout(r, 800))
          // The compaction appends the summary to the transcript and reports
          // what it achieved — the same shape the real server answers with.
          const superseded = t.messages.length
          const summary: FakeMessage = {
            id: `c-compact-${superseded}`,
            role: "user",
            content: "SUMMARY-OF-THE-CONVERSATION",
            name: "main",
            metadata: {
              compaction: {
                superseded,
                savedTokens: 62000,
                at: "2026-10-30T00:00:00.000Z",
              },
            },
          }
          t.messages.push(summary)
          return json({
            threadId: t.threadId,
            superseded,
            savedTokens: 62000,
            usedTokens: 1200,
            at: "2026-10-30T00:00:00.000Z",
          })
        }
        if (req.method === "POST") {
          const form = await req.formData().catch(() => null)
          const names = form ? [...form.getAll("files")] : []
          if (!t.blobs) t.blobs = new Map()
          const added: { name: string; path: string; size: number; mime: string }[] = []
          for (const f of names) {
            if (!(f instanceof File)) continue
            // ★ The path is **relative** to the workspace: it is the name
            //   the client sends back with the next question, and it has
            //   to be the name the server itself resolves.
            //
            // ★ And it carries a hash, like the real server's: two
            //   uploads of the same name are two files, and the
            //   transcript's attachment list must not lie about either.
            let salt = 0
            let path = hashedName(f.name, f.size, Date.now())
            // ★ The same name, the same size and the same millisecond
            //   would hash the same way — so the second one steps forward
            //   a millisecond until the name is free.
            while (t!.files.some((other) => other.path === path)) {
              salt += 1
              path = hashedName(f.name, f.size, Date.now() + salt)
            }
            const entry = {
              name: f.name,
              path,
              size: f.size,
              mime: mimeOf(f.name),
            }
            t!.files.push(entry)
            // ★ The bytes are kept, so the preview has something to serve.
            //   They are read **before** the answer goes out — a client
            //   that draws the thumbnail the moment it hears about the
            //   file must not find the file empty.
            t!.blobs.set(path, await f.arrayBuffer())
            added.push(entry)
          }
          if (added.length === 0) return fail(400, "file is required", "file_required")
          return json({ files: added, workspacePath: `/workspace/${t.threadId}` }, 201)
        }
        if (req.method === "DELETE") {
          const target = url.searchParams.get("path") ?? ""
          if (!target.trim()) {
            return fail(400, "path is required", "invalid_file_name")
          }
          const i = t.files.findIndex((f) => f.path === target)
          if (i >= 0) t.files.splice(i, 1)
          t.blobs?.delete(target)
          return json({ deleted: true, path: target })
        }
        return json({ workspacePath: `/workspace/${t.threadId}`, files: t.files })
      }

      const r = path.match(/^\/v2\/sessions\/([^/]+)$/)
      if (r && req.method === "PATCH") {
        const t = find(r[1])
        if (!t) return notFound()
        const body = (await req.json()) as { title?: string }
        if (body.title) t.title = body.title
        return json(meta(t))
      }
      if (r && req.method === "DELETE") {
        const t = find(r[1])
        if (!t) return notFound()
        threads = threads.filter((x) => x.threadId !== t.threadId)
        return new Response(null, { status: 204 })
      }

      return fail(404, "no route", "not_found")
    },
  })

  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
    requests,
    threads: () => threads,
    reset: () => {
      threads = seedThreads()
      requests.length = 0
      seq = 0
      scenario = "simple"
      projectsMode = "default"
      seedProjects("default")
    },
    setScenario: (name: ScenarioName) => {
      scenario = name
    },
  }
}

function encode(ev: RunEvent): Uint8Array {
  const withTs = ev.timestamp === undefined ? { ...ev, timestamp: Date.now() } : ev
  return new TextEncoder().encode(`data:${JSON.stringify(withTs)}\n\n`)
}

// keepalive is the frame that carries no payload.
//
// ★ It is not a fact: it says the channel is open, and nothing more.
function keepalive(): Uint8Array {
  return new TextEncoder().encode("data:\n\n")
}

function sse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  })
}
