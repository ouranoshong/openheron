import type { AgEvent, RunFinishedEvent, ToolCallStartEvent } from "./events"
import type { ConversationState, Interrupt, Message } from "./types"

export const ROOT_AGENT_NODE_ID = "root"

export type AgentPhase =
  | "queued"
  | "thinking"
  | "delegating"
  | "waiting_child"
  | "tool_running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "aborted"

export interface AgentWorkflowNode {
  id: string
  agentId: string
  parentId?: string
  phase: AgentPhase
  activeToolCallId?: string
  activeToolName?: string
  delegationCallId?: string
  toolFailed?: boolean
}

export interface AgentDelegation {
  toolCallId: string
  ownerId: string
  argsText: string
  childNodeId?: string
}

export interface AgentWorkflow {
  rootNodeId: string
  nodes: Record<string, AgentWorkflowNode>
  order: string[]
  delegations: Record<string, AgentDelegation>
  toolOwners: Record<string, string>
  // The current wire identifies sub-agents by name, not by invocation.
  relationship: "partial"
  runId?: string
}

export function createAgentWorkflow(rootAgentId = "", runId?: string): AgentWorkflow {
  return {
    rootNodeId: ROOT_AGENT_NODE_ID,
    nodes: {
      [ROOT_AGENT_NODE_ID]: {
        id: ROOT_AGENT_NODE_ID,
        agentId: rootAgentId,
        phase: "queued",
      },
    },
    order: [ROOT_AGENT_NODE_ID],
    delegations: {},
    toolOwners: {},
    relationship: "partial",
    runId,
  }
}

function isTerminal(phase: AgentPhase): boolean {
  return phase === "completed" || phase === "failed" || phase === "aborted"
}

function copy(workflow: AgentWorkflow): AgentWorkflow {
  return {
    ...workflow,
    nodes: { ...workflow.nodes },
    order: [...workflow.order],
    delegations: { ...workflow.delegations },
    toolOwners: { ...workflow.toolOwners },
  }
}

function setNode(
  workflow: AgentWorkflow,
  id: string,
  patch: Partial<AgentWorkflowNode>,
): void {
  const current = workflow.nodes[id]
  if (!current) return
  const next = { ...current, ...patch }
  if (Object.entries(patch).every(([key, value]) => current[key as keyof AgentWorkflowNode] === value)) return
  workflow.nodes[id] = next
}

function ensureAgent(
  workflow: AgentWorkflow,
  agentId: string,
  rootAgentId: string | undefined,
  parentId = ROOT_AGENT_NODE_ID,
): string {
  const root = workflow.nodes[ROOT_AGENT_NODE_ID]!
  if ((rootAgentId && agentId === rootAgentId) || root.agentId === agentId) {
    if (!root.agentId) setNode(workflow, ROOT_AGENT_NODE_ID, { agentId })
    return ROOT_AGENT_NODE_ID
  }

  const id = `agent:${agentId}`
  const current = workflow.nodes[id]
  if (!current) {
    workflow.nodes[id] = {
      id,
      agentId,
      parentId,
      phase: "queued",
    }
    workflow.order.push(id)
  } else if (!current.parentId) {
    setNode(workflow, id, { parentId })
  }
  return id
}

function openDelegation(workflow: AgentWorkflow, childAgentId?: string): AgentDelegation | undefined {
  let match: AgentDelegation | undefined
  for (const delegation of Object.values(workflow.delegations)) {
    if (childAgentId && delegation.childNodeId !== `agent:${childAgentId}`) continue
    match = delegation
  }
  return match
}

function hasOpenDelegation(workflow: AgentWorkflow, ownerId: string): boolean {
  return Object.values(workflow.delegations).some((d) => d.ownerId === ownerId)
}

function settleOwner(workflow: AgentWorkflow, ownerId: string): void {
  const owner = workflow.nodes[ownerId]
  if (!owner || isTerminal(owner.phase) || owner.phase === "waiting_approval") return
  setNode(workflow, ownerId, {
    phase: hasOpenDelegation(workflow, ownerId) ? "waiting_child" : "thinking",
    activeToolCallId: undefined,
    activeToolName: undefined,
    delegationCallId: undefined,
  })
}

function markThinking(workflow: AgentWorkflow, id: string): void {
  const node = workflow.nodes[id]
  if (!node || isTerminal(node.phase) || node.phase === "tool_running" || node.phase === "delegating") return
  setNode(workflow, id, { phase: "thinking" })
}

function subagentOf(event: object): string {
  const value = (event as { subagentRunId?: unknown }).subagentRunId
  return typeof value === "string" ? value.trim() : ""
}

function messageOf(conversation: ConversationState, messageId?: string): Message | undefined {
  if (!messageId) return undefined
  return conversation.messages.find((m) => m.id === messageId)
}

function ownerOfTool(
  workflow: AgentWorkflow,
  event: object,
  conversation: ConversationState,
  rootAgentId?: string,
): string {
  const subagent = subagentOf(event)
  if (subagent) return ensureAgent(workflow, subagent, rootAgentId)
  const parent = messageOf(conversation, (event as { parentMessageId?: string }).parentMessageId)
  if (parent?.agent) return ensureAgent(workflow, parent.agent, rootAgentId)
  return ROOT_AGENT_NODE_ID
}

function ownerOfToolResult(
  workflow: AgentWorkflow,
  conversation: ConversationState,
  toolCallId: string,
  rootAgentId?: string,
): string {
  for (const message of conversation.messages) {
    if (!message.parts.some((p) => p.kind === "tool" && p.id === toolCallId)) continue
    if (message.agent) return ensureAgent(workflow, message.agent, rootAgentId)
    break
  }
  return ROOT_AGENT_NODE_ID
}

function subagentType(raw: string): string {
  try {
    const value = JSON.parse(raw) as { subagent_type?: unknown }
    return typeof value.subagent_type === "string" ? value.subagent_type.trim() : ""
  } catch {
    return ""
  }
}

function linkDelegation(
  workflow: AgentWorkflow,
  delegation: AgentDelegation,
  childAgentId: string,
  rootAgentId?: string,
): void {
  if (!childAgentId || delegation.childNodeId) return
  const childId = ensureAgent(workflow, childAgentId, rootAgentId, delegation.ownerId)
  workflow.delegations[delegation.toolCallId] = { ...delegation, childNodeId: childId }
  setNode(workflow, delegation.ownerId, { phase: "waiting_child" })
}

function finishDelegation(workflow: AgentWorkflow, toolCallId: string, failed: boolean): void {
  const delegation = workflow.delegations[toolCallId]
  if (!delegation) return
  delete workflow.delegations[toolCallId]
  if (delegation.childNodeId) {
    const child = workflow.nodes[delegation.childNodeId]
    const anotherRun = Object.values(workflow.delegations).some(
      (d) => d.toolCallId !== delegation.toolCallId && d.childNodeId === delegation.childNodeId,
    )
    if (child && !isTerminal(child.phase) && !anotherRun) {
      setNode(workflow, delegation.childNodeId, {
        phase: failed ? "failed" : "completed",
        activeToolCallId: undefined,
        activeToolName: undefined,
      })
    }
  }
  settleOwner(workflow, delegation.ownerId)
}

function onTextStart(
  workflow: AgentWorkflow,
  event: Extract<AgEvent, { type: "TEXT_MESSAGE_START" }>,
  rootAgentId?: string,
): void {
  if (event.role === "user") return
  const name = event.name?.trim() ?? ""
  if (!name) {
    markThinking(workflow, ROOT_AGENT_NODE_ID)
    return
  }
  if (!rootAgentId && !workflow.nodes[ROOT_AGENT_NODE_ID]!.agentId) {
    setNode(workflow, ROOT_AGENT_NODE_ID, { agentId: name })
  }
  const delegation = openDelegation(workflow, name)
  const id = ensureAgent(workflow, name, rootAgentId, delegation?.ownerId ?? ROOT_AGENT_NODE_ID)
  if (delegation) linkDelegation(workflow, delegation, name, rootAgentId)
  markThinking(workflow, id)
}

function onToolStart(
  workflow: AgentWorkflow,
  event: ToolCallStartEvent,
  conversation: ConversationState,
  rootAgentId?: string,
): void {
  if (workflow.delegations[event.toolCallId]) return
  const ownerId = ownerOfTool(workflow, event, conversation, rootAgentId)
  const existing = conversation.messages.some((m) =>
    m.parts.some((p) => p.kind === "tool" && p.id === event.toolCallId),
  )
  if (existing) {
    if (event.toolCallName !== "task") workflow.toolOwners[event.toolCallId] = ownerId
    return
  }
  if (event.toolCallName === "task") {
    workflow.delegations[event.toolCallId] = {
      toolCallId: event.toolCallId,
      ownerId,
      argsText: "",
    }
    setNode(workflow, ownerId, { phase: "delegating", delegationCallId: event.toolCallId })
    return
  }
  workflow.toolOwners[event.toolCallId] = ownerId
  setNode(workflow, ownerId, {
    phase: "tool_running",
    activeToolCallId: event.toolCallId,
    activeToolName: event.toolCallName,
    toolFailed: false,
  })
}

function onToolArgs(workflow: AgentWorkflow, event: Extract<AgEvent, { type: "TOOL_CALL_ARGS" }>, rootAgentId?: string): void {
  const delegation = workflow.delegations[event.toolCallId]
  if (!delegation || delegation.childNodeId) return
  const argsText = delegation.argsText + (event.delta ?? "")
  const childAgentId = subagentType(argsText)
  workflow.delegations[event.toolCallId] = { ...delegation, argsText }
  if (childAgentId) linkDelegation(workflow, workflow.delegations[event.toolCallId]!, childAgentId, rootAgentId)
}

function onToolResult(
  workflow: AgentWorkflow,
  event: Extract<AgEvent, { type: "TOOL_CALL_RESULT" }>,
  conversation: ConversationState,
  rootAgentId?: string,
): void {
  if (workflow.delegations[event.toolCallId]) {
    finishDelegation(workflow, event.toolCallId, false)
    return
  }
  const ownerId = workflow.toolOwners[event.toolCallId] ??
    ownerOfToolResult(workflow, conversation, event.toolCallId, rootAgentId)
  settleOwner(workflow, ownerId)
}

function onToolFailed(
  workflow: AgentWorkflow,
  event: Extract<AgEvent, { type: "CUSTOM" }>,
  conversation: ConversationState,
  rootAgentId?: string,
): void {
  const value = event.value as { tool_call_id?: unknown } | undefined
  const toolCallId = typeof value?.tool_call_id === "string" ? value.tool_call_id : ""
  if (!toolCallId) return
  if (workflow.delegations[toolCallId]) {
    finishDelegation(workflow, toolCallId, true)
    return
  }
  const ownerId = workflow.toolOwners[toolCallId] ??
    ownerOfToolResult(workflow, conversation, toolCallId, rootAgentId)
  const owner = workflow.nodes[ownerId]
  if (!owner) return
  setNode(workflow, ownerId, {
    toolFailed: true,
    ...(owner.phase === "tool_running" ? { phase: "thinking", activeToolCallId: undefined, activeToolName: undefined } : {}),
  })
}

function markApproval(workflow: AgentWorkflow, interrupt: Interrupt, rootAgentId?: string): void {
  const requestedBy = interrupt.requestedByAgent?.trim()
  const id = requestedBy ? ensureAgent(workflow, requestedBy, rootAgentId) : ROOT_AGENT_NODE_ID
  setNode(workflow, id, {
    phase: "waiting_approval",
    activeToolCallId: interrupt.toolCallId,
    activeToolName: interrupt.toolName,
  })
  if (id !== ROOT_AGENT_NODE_ID) setNode(workflow, ROOT_AGENT_NODE_ID, { phase: "waiting_child" })
}

function finishAll(workflow: AgentWorkflow, phase: "completed" | "failed" | "aborted"): void {
  for (const id of workflow.order) {
    const node = workflow.nodes[id]
    if (!node || isTerminal(node.phase)) continue
    setNode(workflow, id, {
      phase,
      activeToolCallId: undefined,
      activeToolName: undefined,
      delegationCallId: undefined,
    })
  }
  workflow.delegations = {}
}

function onRunStarted(
  workflow: AgentWorkflow,
  event: Extract<AgEvent, { type: "RUN_STARTED" }>,
  conversation: ConversationState,
  rootAgentId?: string,
): AgentWorkflow {
  if (conversation.status === "awaiting-approval") {
    const next = copy(workflow)
    next.runId = event.runId ?? workflow.runId
    for (const id of next.order) {
      if (next.nodes[id]?.phase === "waiting_approval") setNode(next, id, { phase: "thinking" })
    }
    settleOwner(next, ROOT_AGENT_NODE_ID)
    return next
  }
  return createAgentWorkflow(rootAgentId ?? workflow.nodes[ROOT_AGENT_NODE_ID]?.agentId, event.runId)
}

function onRunFinished(
  workflow: AgentWorkflow,
  event: RunFinishedEvent,
  rootAgentId?: string,
): void {
  const interrupts = event.outcome?.type === "interrupt" ? (event.outcome.interrupts ?? []) : []
  if (interrupts.length > 0) {
    for (const raw of interrupts) {
      markApproval(workflow, {
        id: raw.id,
        reason: raw.reason,
        message: raw.message,
        toolCallId: raw.toolCallId,
        toolName: raw.toolName ?? raw.metadata?.toolName,
        arguments: raw.arguments ?? raw.metadata?.arguments,
        requestedByAgent: raw.subagentRunId,
      }, rootAgentId)
    }
    return
  }
  finishAll(workflow, "completed")
}

function shouldTrack(event: AgEvent): boolean {
  return event.type === "RUN_STARTED" ||
    event.type === "RUN_FINISHED" ||
    event.type === "RUN_ERROR" ||
    event.type === "TEXT_MESSAGE_START" ||
    event.type === "TOOL_CALL_START" ||
    event.type === "TOOL_CALL_ARGS" ||
    event.type === "TOOL_CALL_RESULT" ||
    (event.type === "CUSTOM" && event.name === "tool_failed")
}

export function reduceAgentWorkflow(
  current: AgentWorkflow | undefined,
  event: AgEvent,
  conversation: ConversationState,
  rootAgentId?: string,
): AgentWorkflow | undefined {
  if (!current && !shouldTrack(event)) return undefined
  if (current?.nodes[ROOT_AGENT_NODE_ID]?.phase === "aborted" && event.type !== "RUN_STARTED") return current
  const workflow = current ?? createAgentWorkflow(rootAgentId)
  const next = copy(workflow)

  switch (event.type) {
    case "RUN_STARTED":
      return onRunStarted(workflow, event, conversation, rootAgentId)
    case "RUN_FINISHED":
      onRunFinished(next, event, rootAgentId)
      return next
    case "RUN_ERROR":
      finishAll(next, "failed")
      return next
    case "TEXT_MESSAGE_START":
      onTextStart(next, event, rootAgentId)
      return next
    case "TEXT_MESSAGE_CONTENT": {
      const message = messageOf(conversation, event.messageId)
      if (message?.role === "user") return current
      const subagent = subagentOf(event)
      const agent = subagent || message?.agent
      const id = agent ? ensureAgent(next, agent, rootAgentId) : ROOT_AGENT_NODE_ID
      const phase = workflow.nodes[id]?.phase
      if (phase === "thinking" || (phase && (isTerminal(phase) || phase === "tool_running" || phase === "delegating"))) {
        return current
      }
      markThinking(next, id)
      return next
    }
    case "REASONING_START":
    case "REASONING_MESSAGE_START": {
      const agent = messageOf(conversation, event.messageId)?.agent
      const id = agent ? ensureAgent(next, agent, rootAgentId) : ROOT_AGENT_NODE_ID
      const phase = workflow.nodes[id]?.phase
      if (phase === "thinking" || (phase && (isTerminal(phase) || phase === "tool_running" || phase === "delegating"))) {
        return current
      }
      markThinking(next, id)
      return next
    }
    case "TOOL_CALL_START":
      onToolStart(next, event, conversation, rootAgentId)
      return next
    case "TOOL_CALL_ARGS":
      onToolArgs(next, event, rootAgentId)
      return next
    case "TOOL_CALL_RESULT":
      onToolResult(next, event, conversation, rootAgentId)
      return next
    case "CUSTOM":
      if (event.name !== "tool_failed") return current
      {
        const value = event.value as { tool_call_id?: unknown } | undefined
        if (typeof value?.tool_call_id !== "string" || !value.tool_call_id) return current
      }
      onToolFailed(next, event, conversation, rootAgentId)
      return next
    default:
      return current
  }
}

export function abortAgentWorkflow(workflow?: AgentWorkflow): AgentWorkflow | undefined {
  if (!workflow) return undefined
  const next = copy(workflow)
  finishAll(next, "aborted")
  return next
}

function promoteSoleTopLevelAgent(workflow: AgentWorkflow): void {
  const topLevel = workflow.order.filter((id) =>
    id !== ROOT_AGENT_NODE_ID && workflow.nodes[id]?.parentId === ROOT_AGENT_NODE_ID,
  )
  if (topLevel.length !== 1) return
  const childId = topLevel[0]!
  const child = workflow.nodes[childId]
  const root = workflow.nodes[ROOT_AGENT_NODE_ID]
  if (!child || !root) return

  workflow.nodes[ROOT_AGENT_NODE_ID] = {
    ...root,
    agentId: child.agentId,
    phase: child.phase,
    activeToolCallId: child.activeToolCallId,
    activeToolName: child.activeToolName,
    delegationCallId: child.delegationCallId,
    toolFailed: child.toolFailed,
  }
  delete workflow.nodes[childId]
  workflow.order = workflow.order.filter((id) => id !== childId)
  for (const node of Object.values(workflow.nodes)) {
    if (node.parentId === childId) workflow.nodes[node.id] = { ...node, parentId: ROOT_AGENT_NODE_ID }
  }
  for (const delegation of Object.values(workflow.delegations)) {
    if (delegation.ownerId === childId) delegation.ownerId = ROOT_AGENT_NODE_ID
    if (delegation.childNodeId === childId) delegation.childNodeId = ROOT_AGENT_NODE_ID
  }
  for (const [toolCallId, ownerId] of Object.entries(workflow.toolOwners)) {
    if (ownerId === childId) workflow.toolOwners[toolCallId] = ROOT_AGENT_NODE_ID
  }
}

export function seedAgentWorkflow(
  messages: readonly Message[],
  rootAgentId = "",
  pending: readonly Interrupt[] = [],
  state?: ConversationState["status"],
): AgentWorkflow | undefined {
  if (!messages.some((m) => m.role === "assistant") && pending.length === 0) return undefined
  const workflow = createAgentWorkflow(rootAgentId)
  for (const message of messages) {
    if (message.role !== "assistant") continue
    if (message.agent) ensureAgent(workflow, message.agent, rootAgentId)
    for (const part of message.parts) {
      if (part.kind !== "tool" || part.name !== "task") continue
      const ownerId = message.agent ? ensureAgent(workflow, message.agent, rootAgentId) : ROOT_AGENT_NODE_ID
      workflow.toolOwners[part.id] = ownerId
      const delegation: AgentDelegation = { toolCallId: part.id, ownerId, argsText: part.argsText }
      const childAgentId = subagentType(part.argsText)
      if (childAgentId) linkDelegation(workflow, delegation, childAgentId, rootAgentId)
      finishDelegation(workflow, part.id, part.isError === true)
    }
  }
  const rootWasPresent = !!rootAgentId && (
    messages.some((message) => message.agent === rootAgentId) ||
    pending.some((interrupt) => interrupt.requestedByAgent === rootAgentId)
  )
  if (!rootWasPresent) {
    promoteSoleTopLevelAgent(workflow)
    if (workflow.nodes[ROOT_AGENT_NODE_ID]!.agentId === rootAgentId) {
      setNode(workflow, ROOT_AGENT_NODE_ID, { agentId: "" })
    }
  }
  finishAll(workflow, "completed")
  if (state === "running") setNode(workflow, ROOT_AGENT_NODE_ID, { phase: "thinking" })
  for (const interrupt of pending) markApproval(workflow, interrupt, rootAgentId)
  return workflow
}
