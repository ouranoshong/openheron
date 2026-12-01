import { expect, test } from "@playwright/test"

import { MARKER_A, openApp, openThread, resetBackend, sendMessage, setScenario } from "./fixtures"

const SPACE = '[data-testid="agent-workflow-space"]'
const NODE = (agent: string) => `${SPACE} [data-agent-id="${agent}"]`
const AVATAR = (agent: string) => `${NODE(agent)} .workflow-orb-avatar`
const INPUT = '[data-testid="composer-textarea"]'
const SHOW_SPACE = async (page: import("@playwright/test").Page) => {
  await page.locator('[data-testid="agent-workflow-view-animation"]').click()
}

test.beforeEach(async () => {
  await resetBackend()
})

test.describe("Agent workflow", () => {
  test("完整委派结束后动画区保留主/子 agent 摘要", async ({ page }) => {
    await setScenario("agentWorkflow")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    await expect(page.locator(SPACE)).toBeVisible()
    await expect(page.locator('[data-testid="agent-workflow-canvas"]')).toBeVisible()
    await expect(page.locator(SPACE)).toHaveAttribute("data-live", "false")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "completed")
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-phase", "completed")
    await expect(page.locator(NODE("reviewer"))).toHaveAttribute("data-phase", "completed")
    await expect(page.locator('[data-testid="message-list"]')).toHaveCount(0)
    await page.locator('[data-testid="agent-workflow-view-messages"]').click()
    await expect(page.getByText("MARKER-WORKFLOW-DONE")).toBeVisible()
  })

  test("历史消息直接重建动画区状态", async ({ page }) => {
    await openApp(page)
    await openThread(page, "Multi agent conversation")

    await SHOW_SPACE(page)
    await expect(page.locator(SPACE)).toBeVisible()
    await expect(page.locator(SPACE)).toHaveAttribute("data-live", "false")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "completed")
    await expect(page.locator(NODE("coder"))).toHaveAttribute("data-phase", "completed")
  })

  test("历史没有 main 时把唯一顶层 agent 渲染为根", async ({ page }) => {
    await openApp(page)
    await openThread(page, "No root conversation")

    await SHOW_SPACE(page)
    await expect(page.locator(NODE("main"))).toHaveCount(0)
    await expect(page.locator(NODE("product-manager"))).toHaveAttribute("data-depth", "0")
    await expect(page.locator(NODE("frontend-engineer"))).toHaveAttribute("data-depth", "1")
    await expect(page.locator(NODE("backend-engineer"))).toHaveAttribute("data-depth", "1")
    await expect(page.locator(NODE("frontend-engineer"))).toHaveAttribute("data-phase", "failed")
    await expect(page.locator(NODE("backend-engineer"))).toHaveAttribute("data-phase", "failed")
  })

  test("沟通消息与动画演示可以切换并记住选择", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await expect(page.locator('[data-testid="message-list"]')).toBeVisible()
    await expect(page.locator(SPACE)).toHaveCount(0)

    await SHOW_SPACE(page)
    await expect(page.locator(SPACE)).toBeVisible()
    await expect(page.locator('[data-testid="message-list"]')).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem("openheron.workflow.view"))).toBe("animation")

    await page.locator('[data-testid="agent-workflow-view-messages"]').click()
    await expect(page.locator('[data-testid="message-list"]')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem("openheron.workflow.view"))).toBe("messages")
  })

  test("沟通消息视图的 agent 筛选悬浮在消息上方", async ({ page }) => {
    await openApp(page)
    await openThread(page, "Multi agent conversation")

    const filter = page.locator('[data-testid="agent-filter"]')
    await expect(filter).toBeVisible()
    const filterBox = await filter.boundingBox()
    const listBox = await page.locator('[data-testid="message-list"]').boundingBox()
    expect(filterBox!.y).toBeLessThan(listBox!.y + 40)
    const listCenter = listBox!.x + listBox!.width / 2
    const filterCenter = filterBox!.x + filterBox!.width / 2
    expect(Math.abs(filterCenter - listCenter)).toBeLessThan(4)

    const before = await page.locator('[data-testid="message-list"] article').count()
    await page.locator('[data-testid="agent-filter-coder"]').click()
    const after = await page.locator('[data-testid="message-list"] article').count()
    expect(after).toBeLessThan(before)
    expect(after).toBeGreaterThan(0)
  })

  test("输入框在两个视图下都保持可见", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await expect(page.locator(INPUT)).toBeVisible()
    await SHOW_SPACE(page)
    await expect(page.locator(INPUT)).toBeVisible()
    const stream = page.locator('[data-testid="workflow-message-stream"]')
    await expect(stream).toBeVisible()
    await expect(stream).toContainText("task")
    const toggle = page.locator('[data-testid="workflow-message-stream-toggle"]')
    await toggle.click()
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
    const detail = page.locator('[data-testid="workflow-message-stream-detail"]')
    await expect(detail).toContainText(`${MARKER_A} inspect and review`)
    await expect(detail).toContainText("read_file")
    await toggle.click()
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    const composerBox = await page.locator(INPUT).boundingBox()
    expect(composerBox!.y).toBeGreaterThan(0)
  })

  test("输入框上方保留留白且不再显示运行中提示", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await page.locator(INPUT).fill(`${MARKER_A} inspect and review`)
    await page.locator(INPUT).press("Enter")
    await expect(page.locator(INPUT)).toBeVisible()
    await expect(page.locator(".workflow-running-pill")).toHaveCount(0)
    const gap = await page.locator(INPUT).evaluate((el) => {
      const composer = el.closest('[class~="@container"]') as HTMLElement
      const wrapper = composer.parentElement!
      const panel = wrapper.previousElementSibling!
      return composer.getBoundingClientRect().top - panel.getBoundingClientRect().bottom
    })
    expect(gap).toBeGreaterThanOrEqual(16)
  })

  test("实时阶段展示思考、工具执行和等待子 agent", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "thinking")
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-phase", "tool_running")
    await expect(page.locator(NODE("reviewer"))).toHaveAttribute("data-phase", "thinking")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "waiting_child")
    await expect(page.locator(SPACE)).toHaveAttribute("data-live", "true")
    const taskTempo = await page.locator(NODE("task")).evaluate((el) => getComputedStyle(el).getPropertyValue("--tempo").trim())
    const reviewerTempo = await page.locator(NODE("reviewer")).evaluate((el) => getComputedStyle(el).getPropertyValue("--tempo").trim())
    expect(taskTempo).toBe("0.9709")
    expect(reviewerTempo).toBe("0.9709")
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-orbit-tempo", "0.9")
    await expect(page.locator(NODE("reviewer"))).toHaveAttribute("data-orbit-tempo", "0.9")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-orbit-tempo", "0")
  })

  test("重复重绘不会叠加公转循环", async ({ page }) => {
    await setScenario("agentWorkflowTempo")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    const task = page.locator(NODE("task"))
    await expect(task).toHaveAttribute("data-phase", "tool_running", { timeout: 12000 })
    const sample = async (ms: number) => {
      const before = await task.evaluate((el) => ({ angle: Number(el.dataset.orbitAngle), time: performance.now() }))
      await page.waitForTimeout(ms)
      const after = await task.evaluate((el) => ({ angle: Number(el.dataset.orbitAngle), time: performance.now() }))
      return (after.angle - before.angle) / (after.time - before.time)
    }
    const baseline = await sample(400)
    for (let i = 0; i < 6; i++) {
      await page.setViewportSize({ width: i % 2 === 0 ? 1400 : 1200, height: 900 })
    }
    for (let i = 0; i < 3; i++) await page.locator('[data-testid="theme-toggle"]').click()
    const streamToggle = page.locator('[data-testid="workflow-message-stream-toggle"]')
    await streamToggle.click()
    await streamToggle.click()
    const after = await sample(400)
    expect(baseline).toBeGreaterThan(0)
    expect(after / baseline).toBeGreaterThan(0.7)
    expect(after / baseline).toBeLessThan(1.3)
  })

  test("子 agent 围绕父 agent 公转，主 agent 居中不动", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    const mainBefore = await page.locator(NODE("main")).boundingBox()
    const taskBefore = await page.locator(NODE("task")).boundingBox()
    await page.waitForTimeout(700)
    const mainAfter = await page.locator(NODE("main")).boundingBox()
    const taskAfter = await page.locator(NODE("task")).boundingBox()
    // Compare centers: the orb's own width follows its status label, so the
    // translated box's left edge shifts even while the body stands still.
    const mainCenter = (box: typeof mainBefore) => box!.x + box!.width / 2
    expect(Math.abs(mainCenter(mainAfter) - mainCenter(mainBefore))).toBeLessThan(2)
    const moved = Math.hypot(taskAfter!.x - taskBefore!.x, taskAfter!.y - taskBefore!.y)
    expect(moved).toBeGreaterThan(2)
    const deviation = await page.evaluate(() => {
      const stage = document.querySelector('[data-testid="agent-workflow-space"]') as HTMLElement
      const main = stage.querySelector('[data-agent-id="main"] .workflow-orb-avatar') as HTMLElement
      const task = stage.querySelector('[data-agent-id="task"] .workflow-orb-avatar') as HTMLElement
      const stageRect = stage.getBoundingClientRect()
      const center = (el: HTMLElement) => {
        const rect = el.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }
      const parent = center(main)
      const child = center(task)
      const taskOrb = task.closest(".workflow-orb") as HTMLElement
      const rx = Number(taskOrb.dataset.orbitRx)
      const ry = Number(taskOrb.dataset.orbitRy)
      const tilt = Number(taskOrb.dataset.orbitTilt)
      const dx = child.x - parent.x
      const dy = child.y - parent.y
      const x = dx * Math.cos(tilt) + dy * Math.sin(tilt)
      const y = -dx * Math.sin(tilt) + dy * Math.cos(tilt)
      return Math.abs((x / (stageRect.width * rx)) ** 2 + (y / (stageRect.width * ry)) ** 2 - 1)
    })
    expect(deviation).toBeLessThan(0.02)
  })

  test("节点大小随层级递减", async ({ page }) => {
    await setScenario("agentWorkflowNested")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} coordinate and review`)
    await SHOW_SPACE(page)
    await expect(page.locator(NODE("coder"))).toHaveAttribute("data-depth", "2")
    const main = await page.locator(AVATAR("main")).boundingBox()
    const lead = await page.locator(AVATAR("lead")).boundingBox()
    const coder = await page.locator(AVATAR("coder")).boundingBox()
    expect(main!.width).toBeGreaterThan(lead!.width)
    expect(lead!.width).toBeGreaterThan(coder!.width)
    const palettes = await page.locator(".workflow-orb").evaluateAll((orbs) =>
      orbs.map((orb) => [1, 2, 3].map((i) =>
        getComputedStyle(orb).getPropertyValue(`--brand-stop-${i}`).trim(),
      ).join("|")),
    )
    expect(new Set(palettes).size).toBe(palettes.length)
    const orbitColors = await page.evaluate(() => {
      const read = (agent: string) => {
        const el = document.querySelector(`[data-testid="agent-workflow-space"] [data-agent-id="${agent}"]`) as HTMLElement
        return {
          own: getComputedStyle(el).getPropertyValue("--orb-color").trim(),
          orbit: el.dataset.orbitColor,
        }
      }
      return { main: read("main"), lead: read("lead"), coder: read("coder") }
    })
    expect(orbitColors.lead.orbit).toBe(orbitColors.main.own)
    expect(orbitColors.coder.orbit).toBe(orbitColors.lead.own)
    const partAnimations = await page.locator(".workflow-orb").first().evaluate((orb) =>
      [".mark-beak", ".mark-neck", ".mark-stem", ".mark-bar", ".mark-eye", ".mark-trace", ".mark-dot"].map((selector) =>
        getComputedStyle(orb.querySelector(selector)!).animationName,
      ),
    )
    expect(partAnimations.every((name) => name !== "none")).toBe(true)
    expect(new Set(partAnimations).size).toBe(partAnimations.length)
    const neck = page.locator(".workflow-orb").first().locator(".mark-neck").first()
    const neckBefore = await neck.evaluate((el) => getComputedStyle(el).transform)
    await page.waitForTimeout(250)
    const neckAfter = await neck.evaluate((el) => getComputedStyle(el).transform)
    expect(neckAfter).not.toBe(neckBefore)
  })

  test("子 agent 的审批落在对应节点", async ({ page }) => {
    await setScenario("approval")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} write a file`)
    await SHOW_SPACE(page)
    await expect(page.locator('[data-testid="approval-card"]')).toBeVisible()
    const slot = await page.locator("main > div.shrink-0").boundingBox()
    const card = await page.locator('[data-testid="approval-card"]').boundingBox()
    expect(card!.y - slot!.y).toBeGreaterThanOrEqual(16)
    await expect(page.locator(NODE("worker"))).toHaveAttribute("data-phase", "waiting_approval")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "waiting_child")
    const worker = page.locator(NODE("worker"))
    await expect(worker).toHaveAttribute("data-orbit-tempo", "0")
    const pausedAngle = await worker.getAttribute("data-orbit-angle")
    await page.waitForTimeout(300)
    expect(await worker.getAttribute("data-orbit-angle")).toBe(pausedAngle)
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-orbit-tempo", "0")
  })

  test("子 agent 失败不会把根节点也标成失败", async ({ page }) => {
    await setScenario("agentWorkflowFailed")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} run a command`)
    await SHOW_SPACE(page)
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-phase", "failed")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "completed")
    await expect(page.locator(SPACE)).toHaveAttribute("data-live", "false")
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-orbit-tempo", "0")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-orbit-tempo", "0")
  })

  test("停止后活跃节点显示 aborted", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    await expect(page.locator(NODE("task"))).toBeVisible()
    await page.locator('[aria-label="Stop generating"]').click()
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-phase", "aborted")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-phase", "aborted")
    await expect(page.locator(SPACE)).toHaveAttribute("data-live", "false")
    await expect(page.locator(NODE("task"))).toHaveAttribute("data-orbit-tempo", "0")
    await expect(page.locator(NODE("main"))).toHaveAttribute("data-orbit-tempo", "0")
  })

  test("窄屏下动画区与输入框都可用", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 })
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    await expect(page.locator(SPACE)).toBeVisible()
    await expect(page.locator(SPACE)).toHaveAttribute("data-compact", "true")
    await expect(page.locator(INPUT)).toBeVisible()
    const switcher = await page.locator(".workflow-view-switch-wrap").boundingBox()
    const sidebarToggle = await page.locator(".chat-header > button").first().boundingBox()
    expect(switcher!.y).toBeGreaterThanOrEqual(sidebarToggle!.y + sidebarToggle!.height)
    expect(switcher!.x).toBeGreaterThanOrEqual(0)
    expect(switcher!.x + switcher!.width).toBeLessThanOrEqual(320)
  })
})

test.describe("Agent workflow · reduced motion", () => {
  test.use({ reducedMotion: "reduce" })

  test("减少动态效果时轨道静止，状态仍可读", async ({ page }) => {
    await setScenario("agentWorkflowLive")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await sendMessage(page, `${MARKER_A} inspect and review`)
    await SHOW_SPACE(page)
    const mark = page.locator(`${NODE("main")} .workflow-orb-mark`)
    await expect(mark).toBeVisible()
    const duration = await mark.evaluate((el) => getComputedStyle(el).animationDuration)
    expect(parseFloat(duration)).toBeLessThan(0.01)
    const eyeDuration = await page.locator(`${NODE("main")} .mark-eye`).evaluate((el) => getComputedStyle(el).animationDuration)
    expect(parseFloat(eyeDuration)).toBeLessThan(0.01)
    const before = await page.locator(NODE("task")).boundingBox()
    await page.waitForTimeout(600)
    const after = await page.locator(NODE("task")).boundingBox()
    const center = (box: typeof before) => box!.x + box!.width / 2
    expect(Math.abs(center(after) - center(before))).toBeLessThan(2)
    await expect(page.locator(NODE("main"))).toContainText(/Thinking|Delegating|Waiting for child/)
  })
})

test.describe("Agent workflow · 中文", () => {
  test("视图开关与节点状态使用中文", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("openheron.locale", "zh"))
    await setScenario("agentWorkflow")
    await openApp(page)
    await openThread(page, "Alpha conversation")

    await page.locator(INPUT).fill(`${MARKER_A} inspect and review`)
    await page.locator(INPUT).press("Enter")
    await expect(page.locator('[data-testid="agent-workflow-view-animation"]')).toContainText("动画演示")
    await SHOW_SPACE(page)
    await expect(page.locator(NODE("task"))).toContainText("已完成")
  })
})
