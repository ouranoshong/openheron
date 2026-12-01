import { PanelLeftIcon } from "lucide-react"
import { useEffect, useState } from "react"

import { ApprovalCard } from "@/components/approval-card"
import { AgentFilter } from "@/components/agent-filter"
import {
  WorkflowSpace,
  WorkflowViewSwitch,
  type WorkflowViewMode,
} from "@/components/agent-workflow"
import { BrandMark } from "@/components/brand-mark"
import { Composer } from "@/components/composer"
import { LocaleToggle } from "@/components/locale-toggle"
import { EmptyHero, MessageList } from "@/components/message-list"
import { Sidebar } from "@/components/sidebar"
import { SidebarDrawer } from "@/components/sidebar-drawer"
import { ThemeToggle } from "@/components/theme-toggle"
import type { MessageKey } from "@/lib/locales"
import { selectActiveWorkflow, selectHasAgentWorkflow, selectIsEmptyView, selectStatus, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"
import { useMediaQuery } from "@/lib/use-media-query"
import { useT } from "@/lib/use-t"

type Dot = { className: string; label: MessageKey }

const SIDEBAR_KEY = "openheron.sidebar.collapsed"
const WORKFLOW_VIEW_KEY = "openheron.workflow.view"

function readWorkflowViewPreference(): WorkflowViewMode {
  try {
    return localStorage.getItem(WORKFLOW_VIEW_KEY) === "animation" ? "animation" : "messages"
  } catch {
    return "messages"
  }
}

// ★ The breakpoint the layout turns on. ★ It is Tailwind's `md`, and it is
//   the same number the stylesheet uses — a second breakpoint would be a
//   second truth, and the two would disagree on the tablet.
const WIDE = "(min-width: 768px)"

const DOT: Record<string, Dot> = {
  idle: { className: "bg-muted-foreground/40", label: "header.status.idle" },
  running: { className: "bg-info animate-pulse", label: "header.status.running" },
  "awaiting-approval": { className: "bg-warning", label: "header.status.awaitingApproval" },
  error: { className: "bg-destructive", label: "header.status.error" },
}

export function Shell() {
  // ★ The sidebar's collapsed state is remembered. A reload that brings the
  //   sidebar back is a small thing that happens every session, and the
  //   state is a preference, not a fact about the conversation.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === "1"
    } catch {
      // A browser that refuses storage still gets a working sidebar.
      return false
    }
  })
  // ★ The workflow's two views are one preference: the conversation and the
  //   space it runs in share the window, and the switch remembers which one
  //   you were reading.
  const [workflowView, setWorkflowView] = useState<WorkflowViewMode>(readWorkflowViewPreference)
  // ★ The drawer is its own state. ★ Collapsing is a preference about a
  //   desktop; the drawer is about a screen — and a small screen has no
  //   use for the first one.
  const [drawerOpen, setDrawerOpen] = useState(false)
  const wide = useMediaQuery(WIDE)
  const hasWorkflow = useStore(selectHasAgentWorkflow)
  const workflow = useStore(selectActiveWorkflow)
  const t = useT()
  const status = useStore(selectStatus)
  const isEmptyView = useStore(selectIsEmptyView)
  const refreshList = useStore((s) => s.refreshList)
  const refreshProjects = useStore((s) => s.refreshProjects)
  const openSession = useStore((s) => s.openSession)
  const watchSession = useStore((s) => s.watchSession)
  const activeId = useStore((s) => s.activeId)

  const toggleSidebar = () => {
    if (!wide) {
      setDrawerOpen((v) => !v)
      return
    }
    setCollapsed((v) => {
      const next = !v
      try {
        localStorage.setItem(SIDEBAR_KEY, next ? "1" : "0")
      } catch {
        // Not being able to remember is not a reason to break the toggle.
      }
      return next
    })
  }

  const chooseWorkflowView = (next: WorkflowViewMode) => {
    setWorkflowView(next)
    try {
      localStorage.setItem(WORKFLOW_VIEW_KEY, next)
    } catch {
      // The switch still works when storage is unavailable.
    }
  }

  // ★ The drawer has no business being open on a wide screen: it would
  //   cover the chat that the docked sidebar now sits beside. ★ The state
  //   is dropped **during render**, not in an effect: an effect would set
  //   it a frame later, and the drawer would be open for that frame.
  //   React re-renders immediately, so the drawer is never drawn open.
  const [wasWide, setWasWide] = useState(wide)
  if (wasWide !== wide) {
    setWasWide(wide)
    if (wide) setDrawerOpen(false)
  }

  // ★ Choosing a conversation closes the drawer. ★ The point of choosing
  //   one is to read it, and the drawer is in the way of reading it. ★ The
  //   comparison is against the **previous** one: opening the drawer on
  //   the conversation that is already open must not close it again.
  const [lastActive, setLastActive] = useState(activeId)
  if (lastActive !== activeId) {
    setLastActive(activeId)
    setDrawerOpen(false)
  }

  useEffect(() => {
    void refreshList()
    // ★ The project table is a second answer, and it is read beside the
    //   session list: the sidebar groups the sessions by it.
    void refreshProjects()
    if (activeId) void openSession(activeId)
  }, [refreshList, refreshProjects, openSession, activeId])

  // ★ The session's announcement channel follows the session on screen.
  //   It is what tells this surface that an approval was answered in
  //   another tab: without it the card stays and every answer it offers
  //   is refused.
  useEffect(() => {
    watchSession(activeId)
  }, [watchSession, activeId])

  const dot = DOT[status] ?? DOT.idle!

  // ★ The button says what it does **here**: on a wide screen it shows or
  //   hides the column, on a narrow one it opens or closes the drawer.
  //   One label for both would be a label that is wrong half the time.
  const sidebarLabel = wide
    ? collapsed
      ? t("header.showSidebar")
      : t("header.hideSidebar")
    : drawerOpen
      ? t("header.closeConversations")
      : t("header.openConversations")

  return (
    // ★ The frame is for the small screens only. On a desktop the window is
    //   the frame, and a grey border around the whole app makes the content
    //   look narrower than it is — which is the opposite of what a wider
    //   column is for.
    // ★ The padding comes from the stylesheet rather than from a utility
    //   class: the safe area has to be part of it, and `env()` cannot live
    //   in a class attribute.
    <div className="app-frame bg-muted/30 flex h-dvh flex-col overflow-hidden">
      <div className="app-surface flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg md:rounded-none md:flex-row">
        {/* ★ One sidebar, never two. ★ A wide screen keeps it in the flow
            beside the chat; a narrow one keeps it in a drawer over the
            chat. ★ Rendering both would give the page two session trees —
            two of everything that reads and writes them. */}
        {wide ? (
          !collapsed && <Sidebar />
        ) : (
          <SidebarDrawer open={drawerOpen} onOpenChange={setDrawerOpen} />
        )}

        {/* ★ `min-h-0` is load-bearing, and it is the same rule the sidebar
            follows: ★ a flex item's automatic minimum size is its content, so
            a column without it grows to whatever is inside it. ★ The chat
            column holds the transcript, and a transcript is as tall as the
            conversation — ★ so the column grew to the height of the whole
            conversation, the input box was pushed thousands of pixels below
            the window, and the outer `overflow-hidden` cut it away. ★ The
            column's height is the frame's height; the transcript scrolls
            inside it. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="chat-header relative flex h-12 shrink-0 items-center gap-2 px-4">
            <button
              type="button"
              onClick={toggleSidebar}
              className="hover:bg-accent hover:text-accent-foreground touch-target grid size-8 shrink-0 place-items-center rounded-md"
              aria-label={sidebarLabel}
              aria-expanded={wide ? !collapsed : drawerOpen}
            >
              <PanelLeftIcon className="size-4" />
            </button>
            <BrandMark className="size-5" />
            <span className="min-w-0 truncate text-sm font-medium">openheron</span>
            <span
              data-testid="status-dot"
              className={cn("size-1.5 shrink-0 rounded-full", dot.className)}
              title={t(dot.label)}
              aria-label={t(dot.label)}
              role="status"
            />
            {/* ★ The workflow's switch sits in the **middle** of the row, like
                the demo it came from: it chooses what the whole window shows,
                so it belongs to the window, not to either end of the row.
                ★ The agent filter moved down into the conversation it
                filters — a floating row above the messages. */}
            {hasWorkflow && (
              <div className="workflow-view-switch-wrap absolute left-1/2 -translate-x-1/2">
                <WorkflowViewSwitch view={workflowView} onChange={chooseWorkflowView} />
              </div>
            )}
            {/* ★ The two switches are a **preference of this machine**, and
                they sit at the far end of the row, next to each other. ★ The
                language used to stand between the agent filter and the theme
                switch, stranded in the middle of the row: it was a chrome
                button sitting where the conversation's title belongs. */}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <LocaleToggle />
              <ThemeToggle />
            </div>
          </header>

          {isEmptyView ? (
            <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 pb-[8vh]">
                {/* ★ The welcome page asks **one question**, so it is narrower
                    than the conversation's column — a question is not an
                    answer. ★ The whole block — the mark, the line of copy and
                    the input box — shares one width: narrowing only the box
                    would leave the line under it (the agent, the model, the
                    entries) sticking out on both sides of it.

                    ★ The width is `--welcome-column`, not the measure: the
                    line of facts under the box drops its names below 48rem
                    (the project and the authorization mode become icons), and
                    the first screen is where those two have to be readable. */}
                <div className="w-full max-w-[var(--welcome-column)]">
                  <EmptyHero />
                  <Composer inset={false} />
                </div>
              </div>
            </main>
          ) : (
            <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {hasWorkflow && workflowView === "animation" && workflow ? (
                  <WorkflowSpace workflow={workflow} />
                ) : (
                  <>
                    <AgentFilter className="agent-filter-float" />
                    <MessageList />
                  </>
                )}
              </div>
              <div className="shrink-0 pt-5">
                {status === "awaiting-approval" ? <ApprovalCard /> : <Composer />}
              </div>
            </main>
          )}
        </div>
      </div>
    </div>
  )
}
