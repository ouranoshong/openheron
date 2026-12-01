import type { Translate } from "./i18n"
import type { AgentPhase } from "./orchestration"

export function isTerminal(phase: AgentPhase): boolean {
  return phase === "completed" || phase === "failed" || phase === "aborted"
}

export function phaseTempo(phase: AgentPhase): number {
  if (phase === "tool_running" || phase === "thinking" || phase === "delegating" || phase === "waiting_child") return 1.03
  return 1
}

export function orbitTempo(phase: AgentPhase, depth: number): number {
  if (depth === 0) return 0
  if (phase === "tool_running" || phase === "thinking" || phase === "delegating" || phase === "waiting_child") return 0.9
  return 0
}

export function advanceOrbitAngle(
  angle: number,
  deltaMs: number,
  scale: number,
  tempo: number,
  periodMs: number,
): number {
  return angle + (deltaMs / periodMs) * (2 * Math.PI) / scale * tempo
}

export function agentPhaseLabel(phase: AgentPhase, t: Translate, tool?: string): string {
  switch (phase) {
    case "queued": return t("workflow.queued")
    case "thinking": return t("workflow.thinking")
    case "delegating": return t("workflow.delegating")
    case "waiting_child": return t("workflow.waitingChild")
    case "tool_running": return tool ? t("workflow.toolRunning", { tool }) : t("messages.working")
    case "waiting_approval": return t("workflow.waitingApproval")
    case "completed": return t("workflow.completed")
    case "failed": return t("workflow.failed")
    case "aborted": return t("workflow.aborted")
  }
}
