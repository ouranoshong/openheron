import { ChevronDownIcon } from "lucide-react"
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"

import { MessageRow } from "@/components/message-list"
import { agentPhaseLabel } from "@/lib/agent-phase"
import { collectAgents } from "@/lib/agents"
import { ROOT_AGENT_NODE_ID, type AgentWorkflow, type AgentWorkflowNode } from "@/lib/orchestration"
import { selectMessages, useStore } from "@/lib/store"
import { turnFlags } from "@/lib/turns"
import type { Message } from "@/lib/types"
import { useT } from "@/lib/use-t"

function nodeForAgent(workflow: AgentWorkflow, agent?: string): AgentWorkflowNode | undefined {
  const rootAgentId = workflow.nodes[ROOT_AGENT_NODE_ID]?.agentId ?? ""
  if (!agent || agent === rootAgentId) return workflow.nodes[ROOT_AGENT_NODE_ID]
  return workflow.nodes[`agent:${agent}`]
}

const TOOL_HINT_KEYS: Record<string, string> = {
  read_file: "file_path",
  write_file: "file_path",
  edit_file: "file_path",
  execute: "command",
  grep: "pattern",
  glob: "pattern",
  ls: "path",
  fetch: "url",
}

function toolSnippet(name: string, argsText: string): string {
  const key = TOOL_HINT_KEYS[name]
  if (key) {
    try {
      const args = JSON.parse(argsText || "{}") as Record<string, unknown>
      const value = args[key]
      if (typeof value === "string") return `${name} · ${value}`
    } catch {
      // Streaming arguments may not be valid JSON yet.
    }
  }
  return name || "tool"
}

function snippetOf(message: Message): string {
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]!
    if (part.kind === "text" && part.text.trim()) return part.text.replace(/\s+/g, " ").trim().slice(0, 90)
  }
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]!
    if (part.kind === "tool") return toolSnippet(part.name, part.argsText)
    if (part.kind === "attachment") return part.name
  }
  return "…"
}

export const WorkflowMessageStream = memo(function WorkflowMessageStream({
  workflow,
  colorsByAgent,
}: {
  workflow: AgentWorkflow
  colorsByAgent: ReadonlyMap<string, string>
}) {
  const t = useT()
  const messages = useStore(selectMessages)
  const activeId = useStore((s) => s.activeId)
  const [open, setOpen] = useState(false)
  const detailRef = useRef<HTMLDivElement>(null)

  const turn = useMemo(() => {
    let start = 0
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === "user") {
        start = i
        break
      }
    }
    return messages.slice(start)
  }, [messages])
  const flags = useMemo(() => turnFlags(turn), [turn])
  const multiAgent = useMemo(() => collectAgents(messages).length > 1, [messages])
  const rootAgentId = workflow.nodes[ROOT_AGENT_NODE_ID]?.agentId ?? ""
  const entries = useMemo(() => {
    const seen = new Set<string>()
    const latest: Message[] = []
    for (let i = turn.length - 1; i >= 0; i--) {
      const message = turn[i]!
      if (message.role === "user") continue
      const key = message.agent || rootAgentId || "root"
      if (seen.has(key)) continue
      seen.add(key)
      latest.unshift(message)
      if (latest.length === 4) break
    }
    return latest
  }, [turn, rootAgentId])

  useEffect(() => {
    if (!open) return
    const element = detailRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [open, turn])

  return (
    <div
      className="workflow-message-stream"
      data-testid="workflow-message-stream"
      data-open={open}
    >
      <button
        type="button"
        className="workflow-message-stream-toggle"
        data-testid="workflow-message-stream-toggle"
        aria-expanded={open}
        aria-controls="workflow-message-stream-detail"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="workflow-message-stream-title"><i aria-hidden="true" />{t("workflow.stream.title")}</span>
        <span className="workflow-message-stream-actions">
          <span className="workflow-message-stream-live">LIVE</span>
          <span className="workflow-message-stream-hint">{t("workflow.stream.expand")}</span>
          <ChevronDownIcon className="workflow-message-stream-chevron" aria-hidden="true" />
        </span>
      </button>

      {open ? (
        <div className="workflow-message-stream-detail" id="workflow-message-stream-detail" data-testid="workflow-message-stream-detail">
          <div className="workflow-message-stream-detail-head">
            <span>{t("workflow.stream.currentTurn")}</span>
            <span>{t("workflow.stream.count", { count: turn.length })}</span>
          </div>
          <div ref={detailRef} className="workflow-message-stream-detail-list">
            {turn.map((message, index) => {
              const node = nodeForAgent(workflow, message.agent)
              return (
                <MessageRow
                  key={message.id}
                  message={message}
                  startsTurn={flags[index]?.startsTurn ?? false}
                  showRole={flags[index]?.showRole ?? false}
                  showAgent={multiAgent}
                  first={index === 0}
                  sessionId={activeId ?? undefined}
                  status={node ? agentPhaseLabel(node.phase, t, node.activeToolName) : undefined}
                  child={!!message.agent && message.agent !== rootAgentId}
                  agentName={message.agent || rootAgentId || undefined}
                  compact
                />
              )
            })}
          </div>
        </div>
      ) : (
        <div className="workflow-message-stream-list">
          {entries.length === 0 ? (
            <p className="workflow-message-stream-empty">{t("workflow.stream.empty")}</p>
          ) : entries.map((message) => {
            const name = message.agent || rootAgentId || t("workflow.root")
            const node = nodeForAgent(workflow, message.agent)
            return (
              <div className="workflow-message-stream-item" key={message.id}>
                <i style={{ "--dot": colorsByAgent.get(name) ?? "var(--info)" } as CSSProperties} aria-hidden="true" />
                <div>
                  <div className="workflow-message-stream-meta">
                    <strong>{name}</strong>
                    <span>{node ? agentPhaseLabel(node.phase, t, node.activeToolName) : ""}</span>
                  </div>
                  <p>{snippetOf(message)}</p>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})
