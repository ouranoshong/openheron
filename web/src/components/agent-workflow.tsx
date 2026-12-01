import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"

import { BrandMark } from "@/components/brand-mark"
import { WorkflowMessageStream } from "@/components/workflow-message-stream"
import { advanceOrbitAngle, agentPhaseLabel, isTerminal, orbitTempo } from "@/lib/agent-phase"
import {
  ROOT_AGENT_NODE_ID,
  type AgentPhase,
  type AgentWorkflow,
} from "@/lib/orchestration"
import { useT } from "@/lib/use-t"

export type WorkflowViewMode = "messages" | "animation"

export const WorkflowViewSwitch = memo(function WorkflowViewSwitch({
  view,
  onChange,
}: {
  view: WorkflowViewMode
  onChange(next: WorkflowViewMode): void
}) {
  const t = useT()
  return (
    <div className="workflow-view-switch" role="tablist" aria-label={t("workflow.title")}>
      <button
        type="button"
        role="tab"
        data-testid="agent-workflow-view-messages"
        aria-selected={view === "messages"}
        onClick={() => onChange("messages")}
      >
        {t("workflow.view.messages")}
      </button>
      <button
        type="button"
        role="tab"
        data-testid="agent-workflow-view-animation"
        aria-selected={view === "animation"}
        onClick={() => onChange("animation")}
      >
        {t("workflow.view.animation")}
      </button>
    </div>
  )
})

interface Point {
  x: number
  y: number
}

interface OrbitBody {
  id: string
  parentId: string
  depth: number
  scale: number
  color: string
  brandStops: readonly string[]
  phase0: number
  spinReverse: boolean
  haloDelay: string
}

// One revolution takes ORBIT_PERIOD / scale: the heavier the body, the slower
// it revolves, and the same scale drives the spin and the halo breath.
const ORBIT_PERIOD = 26000
const DEPTH_SCALE = [1, 0.6, 0.48, 0.38]
// The root keeps the favicon's own palette; every child gets a different
// three-color gradient, and its halo follows the middle stop.
const BRAND_PALETTES = [
  ["#e6ff5c", "#dcfd35", "#8fe3ff"],
  ["#67e8f9", "#38bdf8", "#818cf8"],
  ["#c4b5fd", "#a78bfa", "#f0abfc"],
  ["#86efac", "#34d399", "#22d3ee"],
  ["#fde68a", "#fbbf24", "#fb923c"],
  ["#fda4af", "#fb7185", "#f43f5e"],
  ["#93c5fd", "#60a5fa", "#6366f1"],
  ["#99f6e4", "#2dd4bf", "#10b981"],
  ["#fdba74", "#fb7185", "#e879f9"],
  ["#fef08a", "#facc15", "#a3e635"],
  ["#d8b4fe", "#8b5cf6", "#3b82f6"],
  ["#fecdd3", "#fb7185", "#f59e0b"],
] as const

function agentColorSeed(name: string): number {
  let hash = 2166136261
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function orbitRadius(depth: number, compact: boolean): { rx: number; ry: number; tilt: number } {
  // Both radii are fractions of width, not height: the track stays a shallow
  // horizontal ellipse even when the stage is tall and narrow.
  const table = compact
    ? [{ rx: 0.34, ry: 0.14 }, { rx: 0.19, ry: 0.08 }, { rx: 0.1, ry: 0.045 }]
    : [{ rx: 0.26, ry: 0.11 }, { rx: 0.14, ry: 0.06 }, { rx: 0.08, ry: 0.035 }]
  const entry = table[Math.min(depth - 1, table.length - 1)] ?? table[0]!
  return { ...entry, tilt: depth % 2 === 1 ? -0.08 : 0.05 }
}

function buildBodies(workflow: AgentWorkflow): OrbitBody[] {
  const children = new Map<string, string[]>()
  for (const id of workflow.order) {
    if (id === ROOT_AGENT_NODE_ID) continue
    const parent = workflow.nodes[id]?.parentId ?? ROOT_AGENT_NODE_ID
    const siblings = children.get(parent) ?? []
    siblings.push(id)
    children.set(parent, siblings)
  }

  const bodies: OrbitBody[] = []
  const usedPalettes = new Set<number>()
  const visit = (id: string, depth: number) => {
    const siblings = children.get(id) ?? []
    const ownChildren = depth === 0 ? 0 : siblings.length
    const scale = Math.min(1, (DEPTH_SCALE[Math.min(depth, DEPTH_SCALE.length - 1)] ?? 0.38) + (ownChildren > 0 ? 0.14 : 0))
    const siblingIndex = depth === 0
      ? 0
      : (children.get(workflow.nodes[id]?.parentId ?? ROOT_AGENT_NODE_ID) ?? []).indexOf(id)
    const siblingCount = Math.max(1, (children.get(workflow.nodes[id]?.parentId ?? ROOT_AGENT_NODE_ID) ?? []).length)
    const seed = agentColorSeed(workflow.nodes[id]?.agentId ?? id)
    let paletteIndex = depth === 0 ? 0 : 1 + seed % (BRAND_PALETTES.length - 1)
    let attempts = 0
    while (usedPalettes.has(paletteIndex) && usedPalettes.size < BRAND_PALETTES.length && attempts < BRAND_PALETTES.length) {
      paletteIndex = 1 + (paletteIndex % (BRAND_PALETTES.length - 1))
      attempts++
    }
    usedPalettes.add(paletteIndex)
    const palette = BRAND_PALETTES[paletteIndex]!
    bodies.push({
      id,
      parentId: workflow.nodes[id]?.parentId ?? ROOT_AGENT_NODE_ID,
      depth,
      scale,
      color: palette[1],
      brandStops: palette,
      phase0: depth === 0 ? 0 : (siblingIndex / siblingCount) * Math.PI * 2 + depth * 1.7,
      spinReverse: bodies.length % 2 === 1,
      haloDelay: `-${(bodies.length * 0.7).toFixed(2)}s`,
    })
    for (const child of siblings) visit(child, depth + 1)
  }
  visit(ROOT_AGENT_NODE_ID, 0)
  return bodies
}

function badgeGlyph(phase: AgentPhase): string | null {
  if (phase === "completed") return "✓"
  if (phase === "failed") return "!"
  if (phase === "waiting_approval") return "…"
  if (phase === "aborted") return "■"
  return null
}

const STARS = Array.from({ length: 90 }, (_, i) => {
  const seed = Math.sin(i * 127.1) * 43758.5453
  const frac = seed - Math.floor(seed)
  const seed2 = Math.sin(i * 269.5) * 18756.321
  const frac2 = seed2 - Math.floor(seed2)
  return { x: frac, y: frac2, r: 0.6 + (i % 4) * 0.35, phase: i * 0.7 }
})

function edgePath(from: Point, to: Point, index: number): number[] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.max(1, Math.hypot(dx, dy))
  const ux = dx / distance
  const uy = dy / distance
  const pad = 40
  const startX = from.x + ux * pad
  const startY = from.y + uy * pad
  const endX = to.x - ux * pad
  const endY = to.y - uy * pad
  const sign = Math.sign((to.x - from.x) * 0.7 + (to.y - from.y) * 0.3) || 1
  const bend = Math.min(70, distance * 0.16) * sign * (index % 2 === 0 ? 1 : -1)
  const c1x = startX + ux * distance * 0.32 - uy * bend
  const c1y = startY + uy * distance * 0.32 + ux * bend
  const c2x = endX - ux * distance * 0.32 - uy * bend
  const c2y = endY - uy * distance * 0.32 + ux * bend
  return [startX, startY, c1x, c1y, c2x, c2y, endX, endY]
}

function cubicPoint(points: number[], t: number): Point {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = points
  const k = 1 - t
  return {
    x: k ** 3 * x0 + 3 * k ** 2 * t * x1 + 3 * k * t ** 2 * x2 + t ** 3 * x3,
    y: k ** 3 * y0 + 3 * k ** 2 * t * y1 + 3 * k * t ** 2 * y2 + t ** 3 * y3,
  }
}

export const WorkflowSpace = memo(function WorkflowSpace({ workflow }: { workflow: AgentWorkflow }) {
  const t = useT()
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const orbRefs = useRef(new Map<string, HTMLDivElement>())
  const anglesRef = useRef(new Map<string, number>())
  const packetProgressRef = useRef(new Map<string, number>())
  const [reducedMotion, setReducedMotion] = useState(() =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  )

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)")
    const update = () => setReducedMotion(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])

  const bodies = useMemo(() => buildBodies(workflow), [workflow])
  const colorsByAgent = useMemo(() => new Map(bodies.map((body) => [
    workflow.nodes[body.id]?.agentId || body.id,
    body.color,
  ])), [bodies, workflow])
  const live = bodies.some((body) => !isTerminal(workflow.nodes[body.id]!.phase))
  const root = workflow.nodes[ROOT_AGENT_NODE_ID]!

  useEffect(() => {
    const stage = stageRef.current
    const canvas = canvasRef.current
    if (!stage || !canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    let width = 0
    let height = 0
    let frame = 0
    let lastTime = 0
    const bodyById = new Map(bodies.map((body) => [body.id, body]))
    for (const body of bodies) {
      if (!anglesRef.current.has(body.id)) anglesRef.current.set(body.id, body.phase0)
    }
    const resize = () => {
      const rect = stage.getBoundingClientRect()
      width = rect.width
      height = rect.height
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      stage.dataset.compact = width < 680 ? "true" : "false"
    }
    resize()
    const observer = new ResizeObserver(() => {
      resize()
      draw(performance.now())
    })
    observer.observe(stage)

    const styles = getComputedStyle(canvas)
    const info = styles.getPropertyValue("--info").trim()
    const success = styles.getPropertyValue("--success").trim()
    const danger = styles.getPropertyValue("--destructive").trim()
    const line = styles.getPropertyValue("--border").trim()
    const fg = styles.getPropertyValue("--foreground").trim()

    const positions = (delta: number): Record<string, Point> => {
      const compact = width < 680
      const pos: Record<string, Point> = {
        [ROOT_AGENT_NODE_ID]: { x: width * 0.5, y: height * (compact ? 0.42 : 0.5) },
      }
      for (const body of bodies) {
        if (body.depth === 0) continue
        const parent = pos[body.parentId] ?? pos[ROOT_AGENT_NODE_ID]!
        const radius = orbitRadius(body.depth, compact)
        const tempo = orbitTempo(workflow.nodes[body.id]!.phase, body.depth)
        // Integrate angular velocity instead of multiplying absolute time:
        // a phase change then speeds the body up without teleporting it.
        const angle = advanceOrbitAngle(
          anglesRef.current.get(body.id) ?? body.phase0,
          delta,
          body.scale,
          tempo,
          ORBIT_PERIOD,
        )
        anglesRef.current.set(body.id, angle)
        const orb = orbRefs.current.get(body.id)
        if (orb) orb.dataset.orbitAngle = String(angle)
        const x = Math.cos(angle) * width * radius.rx
        const y = Math.sin(angle) * width * radius.ry
        const cos = Math.cos(radius.tilt)
        const sin = Math.sin(radius.tilt)
        // ctx.ellipse rotates its parametric point by the same tilt; omitting
        // this rotation makes the body travel beside the visible orbit.
        pos[body.id] = {
          x: parent.x + x * cos - y * sin,
          y: parent.y + x * sin + y * cos,
        }
      }
      return pos
    }

    const draw = (time: number) => {
      // Resize, theme and state redraws can arrive while the live loop is
      // pending. Cancel it first so two loops never integrate the same time.
      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
      if (!width || !height) return
      const delta = lastTime ? Math.min(100, Math.max(0, time - lastTime)) : 0
      lastTime = time
      ctx.clearRect(0, 0, width, height)
      const compact = width < 680
      const pos = positions(reducedMotion ? 0 : delta)

      for (const body of bodies) {
        const orb = orbRefs.current.get(body.id)
        const point = pos[body.id]
        if (orb && point) {
          orb.style.left = `${point.x}px`
          orb.style.top = `${point.y}px`
          orb.dataset.orbitTempo = String(orbitTempo(workflow.nodes[body.id]!.phase, body.depth))
          if (body.depth > 0) {
            const radius = orbitRadius(body.depth, compact)
            orb.dataset.orbitRx = String(radius.rx)
            orb.dataset.orbitRy = String(radius.ry)
            orb.dataset.orbitTilt = String(radius.tilt)
            orb.dataset.orbitColor = bodyById.get(body.parentId)?.color ?? body.color
          }
        }
      }

      for (const star of STARS) {
        const alpha = 0.16 + (Math.sin(time / 900 + star.phase) + 1) * 0.2
        ctx.save()
        ctx.globalAlpha = alpha
        ctx.fillStyle = fg
        ctx.beginPath()
        ctx.arc(star.x * width, star.y * height, star.r, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      const center = pos[ROOT_AGENT_NODE_ID]!
      const dust = Math.min(width, height) * 0.42
      for (let i = 0; i < 72; i++) {
        const ratio = i / 72
        const angle = ratio * Math.PI * 4.2 + time / 26000
        const radius = ratio * dust
        ctx.save()
        ctx.globalAlpha = 0.035 + ratio * 0.11
        ctx.fillStyle = i % 3 === 0 ? info : fg
        ctx.beginPath()
        ctx.arc(center.x + Math.cos(angle) * radius, center.y + Math.sin(angle) * radius * 0.62, 0.7 + ratio * 0.8, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      ctx.save()
      ctx.lineCap = "round"
      for (const body of bodies) {
        if (body.depth === 0) continue
        const parent = pos[body.parentId] ?? center
        const radius = orbitRadius(body.depth, compact)
        // The route belongs to the parent whose gravity the satellite
        // follows, so it carries the parent's palette color.
        ctx.strokeStyle = bodyById.get(body.parentId)?.color ?? body.color
        // A soft solid underlay makes the route readable at a glance; the
        // dashed line above it keeps the satellite-track character.
        ctx.globalAlpha = 0.09
        ctx.lineWidth = 4
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.ellipse(parent.x, parent.y, width * radius.rx, width * radius.ry, radius.tilt, 0, Math.PI * 2)
        ctx.stroke()
        ctx.globalAlpha = 0.42
        ctx.lineWidth = 1.2
        ctx.setLineDash([4, 7])
        ctx.beginPath()
        ctx.ellipse(parent.x, parent.y, width * radius.rx, width * radius.ry, radius.tilt, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.restore()

      const glow = ctx.createRadialGradient(center.x, center.y, 8, center.x, center.y, Math.min(width, height) * 0.32)
      glow.addColorStop(0, info)
      glow.addColorStop(0.35, "transparent")
      ctx.save()
      ctx.globalAlpha = 0.08
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, width, height)
      ctx.restore()

      bodies.forEach((body, index) => {
        if (body.depth === 0) return
        const from = pos[body.parentId] ?? center
        const to = pos[body.id]
        if (!to) return
        const phase = workflow.nodes[body.id]!.phase
        const points = edgePath(from, to, index)
        const trace = () => {
          ctx.beginPath()
          ctx.moveTo(points[0]!, points[1]!)
          ctx.bezierCurveTo(points[2]!, points[3]!, points[4]!, points[5]!, points[6]!, points[7]!)
        }

        ctx.save()
        trace()
        ctx.strokeStyle = line
        ctx.lineWidth = 1.6
        ctx.stroke()
        ctx.restore()

        const active = live && phase !== "queued" && phase !== "waiting_approval" && !isTerminal(phase)
        if (active) {
          const tempo = orbitTempo(phase, body.depth)
          const progress = ((packetProgressRef.current.get(body.id) ?? index * 0.22) +
            (reducedMotion ? 0 : delta) / 1500 * tempo) % 1
          packetProgressRef.current.set(body.id, progress)
          ctx.save()
          trace()
          ctx.strokeStyle = info
          ctx.lineWidth = 2
          ctx.setLineDash([4, 8])
          ctx.lineDashOffset = -progress * 120
          ctx.globalAlpha = 0.75
          ctx.stroke()
          ctx.restore()

          for (let trail = 2; trail >= 0; trail--) {
            const point = cubicPoint(points, Math.max(0, progress - trail * 0.04))
            ctx.save()
            ctx.beginPath()
            ctx.arc(point.x, point.y, trail === 0 ? 4 : 2.4, 0, Math.PI * 2)
            ctx.fillStyle = info
            ctx.globalAlpha = trail === 0 ? 0.95 : 0.32
            ctx.shadowColor = info
            ctx.shadowBlur = trail === 0 ? 10 : 0
            ctx.fill()
            ctx.restore()
          }
        } else if (phase === "completed" || phase === "failed") {
          ctx.save()
          trace()
          ctx.strokeStyle = phase === "failed" ? danger : success
          ctx.lineWidth = 1.6
          ctx.globalAlpha = 0.55
          ctx.stroke()
          ctx.restore()
        }
      })

      if (live && !reducedMotion) frame = requestAnimationFrame(draw)
    }

    draw(performance.now())
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [bodies, live, reducedMotion, workflow])

  return (
    <div
      ref={stageRef}
      className="workflow-space"
      data-testid="agent-workflow-space"
      data-live={live ? "true" : "false"}
      data-orbit-period={ORBIT_PERIOD}
      data-relationship={workflow.relationship}
      title={workflow.relationship === "partial" ? t("workflow.partialHint") : undefined}
      aria-label={t("workflow.title")}
      role="tabpanel"
    >
      <canvas ref={canvasRef} className="workflow-space-canvas" data-testid="agent-workflow-canvas" aria-hidden="true" />
      <div className="workflow-space-orbs" role="list">
        {bodies.map((body) => {
          const node = workflow.nodes[body.id]!
          const name = node.agentId || t(body.depth === 0 ? "workflow.root" : "workflow.child")
          const label = agentPhaseLabel(node.phase, t, node.activeToolName)
          const glyph = badgeGlyph(node.phase)
          return (
            <div
              key={body.id}
              ref={(el) => {
                if (el) orbRefs.current.set(body.id, el)
                else orbRefs.current.delete(body.id)
              }}
              className="workflow-orb"
              data-testid="agent-workflow-node"
              data-agent-id={node.agentId}
              data-parent-id={body.parentId}
              data-phase={node.phase}
              data-depth={body.depth}
              data-spin={body.spinReverse ? "reverse" : "normal"}
              role="listitem"
              aria-label={`${name}: ${label}`}
              style={{
                "--node-scale": body.scale,
                "--orb-color": body.color,
                "--part-delay": body.haloDelay,
                "--brand-stop-1": body.brandStops[0],
                "--brand-stop-2": body.brandStops[1],
                "--brand-stop-3": body.brandStops[2],
              } as CSSProperties}
            >
              <span className="workflow-orb-avatar">
                <i className="workflow-orb-halo" style={{ animationDelay: body.haloDelay }} aria-hidden="true" />
                <span className="workflow-orb-mark">
                  <BrandMark className="workflow-orb-glyph" />
                </span>
                {glyph && <span className="workflow-orb-badge" aria-hidden="true">{glyph}</span>}
              </span>
              <span className="workflow-orb-labels">
                <span className="workflow-orb-name">{name}</span>
                <span className="workflow-orb-status">
                  <i aria-hidden="true" />
                  <span>{label}</span>
                </span>
              </span>
            </div>
          )
        })}
      </div>
      <p className="sr-only" aria-live="polite">
        {t("workflow.status", { agent: root.agentId || t("workflow.root"), status: agentPhaseLabel(root.phase, t) })}
      </p>
      <WorkflowMessageStream workflow={workflow} colorsByAgent={colorsByAgent} />
    </div>
  )
})
