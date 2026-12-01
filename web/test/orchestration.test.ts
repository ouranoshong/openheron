import { describe, expect, test } from "bun:test"

import { reduceEvent, reduceEvents, type AgEvent } from "../src/lib/events"
import { abortAgentWorkflow, ROOT_AGENT_NODE_ID, type AgentWorkflow } from "../src/lib/orchestration"
import { advanceOrbitAngle, orbitTempo, phaseTempo } from "../src/lib/agent-phase"
import { seedFromHistory } from "../src/lib/store/history"
import { emptyConversation, type ConversationState } from "../src/lib/types"

function workflow(state: ConversationState): AgentWorkflow {
  expect(state.workflow).toBeDefined()
  return state.workflow!
}

function node(state: ConversationState, id: string) {
  const value = workflow(state).nodes[id]
  expect(value).toBeDefined()
  return value!
}

const started: AgEvent = { type: "RUN_STARTED", threadId: "t1", runId: "r1" }
const finished: AgEvent = { type: "RUN_FINISHED", threadId: "t1", runId: "r1", outcome: { type: "success" } }

function taskStart(callId: string, messageId = "m-main"): AgEvent {
  return { type: "TOOL_CALL_START", toolCallId: callId, toolCallName: "task", parentMessageId: messageId }
}

function taskArgs(callId: string, agentId: string): AgEvent {
  return {
    type: "TOOL_CALL_ARGS",
    toolCallId: callId,
    delta: JSON.stringify({ subagent_type: agentId, description: "do the work" }),
  }
}

describe("agent workflow · 委派生命周期", () => {
  test("根 agent 委派 task，子 agent 执行工具后返回结果", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-task"),
      taskArgs("call-task", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
      {
        type: "TOOL_CALL_START",
        toolCallId: "call-read",
        toolCallName: "read_file",
        parentMessageId: "m-task",
        subagentRunId: "task",
      },
    ], "main")

    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("waiting_child")
    expect(node(state, "agent:task").phase).toBe("tool_running")
    expect(node(state, "agent:task").activeToolName).toBe("read_file")
    expect(node(state, "agent:task").parentId).toBe(ROOT_AGENT_NODE_ID)

    const returned = reduceEvents(state, [
      { type: "TOOL_CALL_RESULT", toolCallId: "call-read", content: "ok", subagentRunId: "task" },
      { type: "TOOL_CALL_RESULT", toolCallId: "call-task", content: "done" },
    ], "main")
    expect(node(returned, "agent:task").phase).toBe("completed")
    expect(node(returned, ROOT_AGENT_NODE_ID).phase).toBe("thinking")

    const done = reduceEvent(returned, finished, "main")
    expect(node(done, ROOT_AGENT_NODE_ID).phase).toBe("completed")
    expect(node(done, "agent:task").phase).toBe("completed")
  })

  test("并行子 agent 各自结束，不会提前收起根节点", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-a"),
      taskArgs("call-a", "coder"),
      taskStart("call-b"),
      taskArgs("call-b", "reviewer"),
      { type: "TEXT_MESSAGE_START", messageId: "m-a", role: "assistant", name: "coder" },
      { type: "TEXT_MESSAGE_START", messageId: "m-b", role: "assistant", name: "reviewer" },
    ], "main")

    expect(workflow(state).order).toEqual([ROOT_AGENT_NODE_ID, "agent:coder", "agent:reviewer"])
    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("waiting_child")

    const oneDone = reduceEvent(state, {
      type: "TOOL_CALL_RESULT",
      toolCallId: "call-a",
      content: "code ready",
    }, "main")
    expect(node(oneDone, "agent:coder").phase).toBe("completed")
    expect(node(oneDone, "agent:reviewer").phase).toBe("thinking")
    expect(node(oneDone, ROOT_AGENT_NODE_ID).phase).toBe("waiting_child")

    const allDone = reduceEvent(oneDone, {
      type: "TOOL_CALL_RESULT",
      toolCallId: "call-b",
      content: "review ready",
    }, "main")
    expect(node(allDone, ROOT_AGENT_NODE_ID).phase).toBe("thinking")
  })

  test("嵌套委派保留 owner 作为父节点", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-lead"),
      taskArgs("call-lead", "lead"),
      { type: "TEXT_MESSAGE_START", messageId: "m-lead", role: "assistant", name: "lead" },
      taskStart("call-code", "m-lead"),
      taskArgs("call-code", "coder"),
      { type: "TEXT_MESSAGE_START", messageId: "m-code", role: "assistant", name: "coder" },
    ], "main")

    expect(node(state, "agent:lead").parentId).toBe(ROOT_AGENT_NODE_ID)
    expect(node(state, "agent:coder").parentId).toBe("agent:lead")
    expect(node(state, "agent:lead").phase).toBe("waiting_child")
    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("waiting_child")
  })
})

describe("agent workflow · 公转速度", () => {
  test("主节点静止，活跃子节点 0.9×，其余子节点停止", () => {
    const active = ["thinking", "delegating", "waiting_child", "tool_running"] as const
    const inactive = ["queued", "waiting_approval", "completed", "failed", "aborted"] as const
    for (const phase of active) {
      expect(orbitTempo(phase, 0)).toBe(0)
      expect(orbitTempo(phase, 1)).toBe(0.9)
      expect(phaseTempo(phase)).toBe(1.03)
    }
    for (const phase of inactive) {
      expect(orbitTempo(phase, 0)).toBe(0)
      expect(orbitTempo(phase, 1)).toBe(0)
      expect(phaseTempo(phase)).toBe(1)
    }
    expect(advanceOrbitAngle(0, 1000, 1, 0.9, 26000)).toBeCloseTo((0.9 * 2 * Math.PI) / 26, 10)
    expect(advanceOrbitAngle(1, 1000, 1, 0, 26000)).toBe(1)
  })
})

describe("agent workflow · 审批、失败与停止", () => {
  test("子 agent 的审批落在子节点，恢复后继续等待 task 返回", () => {
    const waiting = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-task"),
      taskArgs("call-task", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
      {
        type: "TOOL_CALL_START",
        toolCallId: "call-write",
        toolCallName: "write_file",
        parentMessageId: "m-task",
        subagentRunId: "task",
      },
      {
        type: "RUN_FINISHED",
        runId: "r1",
        outcome: {
          type: "interrupt",
          interrupts: [{
            id: "int-1",
            reason: "tool_call",
            toolCallId: "call-write",
            toolName: "write_file",
            subagentRunId: "task",
          }],
        },
      },
    ], "main")

    expect(node(waiting, "agent:task").phase).toBe("waiting_approval")
    expect(node(waiting, ROOT_AGENT_NODE_ID).phase).toBe("waiting_child")

    const resumed = reduceEvent(waiting, { type: "RUN_STARTED", runId: "r2" }, "main")
    expect(node(resumed, "agent:task").phase).toBe("thinking")
    expect(node(resumed, ROOT_AGENT_NODE_ID).phase).toBe("waiting_child")
  })

  test("普通工具失败只标记工具，不把子 agent 判成失败", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      {
        type: "TOOL_CALL_START",
        toolCallId: "call-run",
        toolCallName: "execute",
        parentMessageId: "m-main",
      },
      { type: "TOOL_CALL_RESULT", toolCallId: "call-run", content: "[tool error] boom" },
      { type: "CUSTOM", name: "tool_failed", value: { tool_call_id: "call-run", error: "boom" } },
    ], "main")

    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("thinking")
    expect(node(state, ROOT_AGENT_NODE_ID).toolFailed).toBe(true)
  })

  test("子 agent 工具缺少 parentMessageId 时，失败仍归到子 agent", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-task"),
      taskArgs("call-task", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
      {
        type: "TOOL_CALL_START",
        toolCallId: "call-child-run",
        toolCallName: "execute",
        subagentRunId: "task",
      },
      { type: "TOOL_CALL_RESULT", toolCallId: "call-child-run", content: "[tool error] boom", subagentRunId: "task" },
      { type: "CUSTOM", name: "tool_failed", value: { tool_call_id: "call-child-run", error: "boom" } },
    ], "main")

    expect(node(state, "agent:task").toolFailed).toBe(true)
    expect(node(state, ROOT_AGENT_NODE_ID).toolFailed).toBeUndefined()
  })

  test("task 本身失败时子 agent 结束为 failed", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-task"),
      taskArgs("call-task", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
      { type: "CUSTOM", name: "tool_failed", value: { tool_call_id: "call-task", error: "delegation failed" } },
    ], "main")

    expect(node(state, "agent:task").phase).toBe("failed")
    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("thinking")
  })

  test("整轮错误不会抹掉已经完成的子 agent", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-task"),
      taskArgs("call-task", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
      { type: "TOOL_CALL_RESULT", toolCallId: "call-task", content: "done" },
      { type: "TOOL_CALL_START", toolCallId: "call-last", toolCallName: "read_file", parentMessageId: "m-main" },
      { type: "RUN_ERROR", code: "upstream_error", message: "provider unavailable" },
    ], "main")

    expect(node(state, "agent:task").phase).toBe("completed")
    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("failed")
  })

  test("用户停止后所有活跃节点都是 aborted", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-task"),
      taskArgs("call-task", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
    ], "main")

    const stopped = abortAgentWorkflow(workflow(state))!
    expect(stopped.nodes[ROOT_AGENT_NODE_ID]!.phase).toBe("aborted")
    expect(stopped.nodes["agent:task"]!.phase).toBe("aborted")
    expect(stopped.delegations).toEqual({})

    const stoppedState: ConversationState = { ...state, workflow: stopped }
    const late = reduceEvent(stoppedState, taskStart("call-late"), "main")
    expect(node(late, ROOT_AGENT_NODE_ID).phase).toBe("aborted")
    expect(node(late, "agent:task").phase).toBe("aborted")
  })
})

describe("agent workflow · 不猜测与稳定性", () => {
  test("同名并行实例合并为一个 partial 节点，两个委派都结束才完成", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
      taskStart("call-a"),
      taskArgs("call-a", "task"),
      taskStart("call-b"),
      taskArgs("call-b", "task"),
      { type: "TEXT_MESSAGE_START", messageId: "m-task", role: "assistant", name: "task" },
      { type: "TOOL_CALL_RESULT", toolCallId: "call-a", content: "first done" },
    ], "main")

    expect(workflow(state).relationship).toBe("partial")
    expect(workflow(state).order.filter((id) => id === "agent:task")).toHaveLength(1)
    expect(node(state, "agent:task").phase).toBe("thinking")

    const done = reduceEvent(state, { type: "TOOL_CALL_RESULT", toolCallId: "call-b", content: "second done" }, "main")
    expect(node(done, "agent:task").phase).toBe("completed")
  })

  test("缺少 task 参数时只展示 agent 泳道，不编造更深的层级", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-child", role: "assistant", name: "task" },
    ], "main")

    expect(workflow(state).relationship).toBe("partial")
    expect(node(state, "agent:task").parentId).toBe(ROOT_AGENT_NODE_ID)
  })

  test("文本增量不改变 workflow 引用", () => {
    const state = reduceEvents(emptyConversation(), [
      started,
      { type: "TEXT_MESSAGE_START", messageId: "m-main", role: "assistant", name: "main" },
    ], "main")
    const before = workflow(state)
    const after = reduceEvent(state, { type: "TEXT_MESSAGE_CONTENT", messageId: "m-main", delta: "hi" }, "main")
    expect(after.workflow).toBe(before)
  })

  test("历史水合重建已完成的委派节点", () => {
    const state = seedFromHistory([
      {
        id: "m-main",
        role: "assistant",
        content: "",
        name: "main",
        toolCalls: [{
          id: "call-task",
          type: "function",
          function: { name: "task", arguments: JSON.stringify({ subagent_type: "task" }) },
        }],
      },
      { id: "m-task", role: "assistant", content: "done", name: "task" },
    ], undefined, undefined, "idle", "main")

    expect(node(state, ROOT_AGENT_NODE_ID).phase).toBe("completed")
    expect(node(state, "agent:task").phase).toBe("completed")
    expect(node(state, "agent:task").parentId).toBe(ROOT_AGENT_NODE_ID)
  })

  test("历史缺少配置的 root agent 时，把唯一顶层 agent 提升为根", () => {
    const state = seedFromHistory([
      {
        id: "m-pm",
        role: "assistant",
        content: "",
        name: "product-manager",
        toolCalls: [
          {
            id: "call-fe",
            type: "function",
            function: { name: "task", arguments: JSON.stringify({ subagent_type: "frontend-engineer" }) },
          },
          {
            id: "call-be",
            type: "function",
            function: { name: "task", arguments: JSON.stringify({ subagent_type: "backend-engineer" }) },
          },
        ],
      },
      { id: "m-fe", role: "assistant", content: "done", name: "frontend-engineer" },
      { id: "m-be", role: "assistant", content: "done", name: "backend-engineer" },
    ], undefined, undefined, "idle", "main")

    expect(node(state, ROOT_AGENT_NODE_ID).agentId).toBe("product-manager")
    expect(workflow(state).nodes["agent:product-manager"]).toBeUndefined()
    expect(workflow(state).order).not.toContain("agent:product-manager")
    expect(node(state, "agent:frontend-engineer").parentId).toBe(ROOT_AGENT_NODE_ID)
    expect(node(state, "agent:backend-engineer").parentId).toBe(ROOT_AGENT_NODE_ID)
  })
})
