// TUI part of the context-bar plugin.
// It replaces the built-in Context section in the right sidebar with a Unicode bar.
// It also shows one bar for each running subagent.
// Exact token counts come from the last assistant message with usage.
// A rough estimate from the streamed content moves the bar during a step.
import { createEffect, createMemo, For, Show } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"

const BAR_WIDTH = 18
const AGENT_LABEL_WIDTH = 10
const PERCENT_WIDTH = 3
const WARN_PERCENT = 70
const DANGER_PERCENT = 90
const CHARS_PER_TOKEN = 4
const BAR_USED = "█"
const BAR_ESTIMATE = "▒"
const BAR_FREE = "░"

type TokenUsage = {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

type ToolState = {
  input?: unknown
}

type Part = {
  type: string
  text?: string
  state?: ToolState
}

type Message = {
  id: string
  type: string
  status?: string
  text?: string
  tokens?: TokenUsage
  model?: { id: string; providerID: string }
  content?: readonly Part[]
  time?: {
    created?: number
    firstToken?: number
    streamed?: number
    completed?: number
  }
}

type Model = {
  id: string
  providerID: string
  limit?: { context?: number }
}

type FeedbackTheme = {
  feedback?: {
    success?: { base?: string }
    warning?: { base?: string }
    error?: { base?: string }
  }
}

type Line = {
  left: string
  right: string
}

type View = {
  line1: Line
  line2: Line
  color: string
}

type SubagentJob = {
  kind: string
  status: string
  childSessionID: string
  agent: string
}

function tokenSum(tokens: TokenUsage): number {
  return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
}

function boundaryEnd(messages: readonly Message[], boundary?: string): number | undefined {
  if (!boundary) return messages.length
  const index = messages.findIndex((message) => message.id === boundary)
  return index === -1 ? undefined : index
}

// Same rule as the built-in Context section: start after the last completed
// compaction and stop at the revert boundary.
function lastAssistantWithUsage(
  messages: readonly Message[],
  boundary?: string,
): Message | undefined {
  const end = boundaryEnd(messages, boundary)
  if (end === undefined) return undefined
  const compactionIndex = messages.findLastIndex(
    (message, index) => message.type === "compaction" && message.status === "completed" && index < end,
  )
  return messages.findLast(
    (message, index) => message.type === "assistant" && message.tokens !== undefined && index > compactionIndex && index < end,
  )
}

function lastAssistant(messages: readonly Message[], boundary?: string): Message | undefined {
  const end = boundaryEnd(messages, boundary)
  if (end === undefined) return undefined
  return messages.findLast((message, index) => message.type === "assistant" && index < end)
}

function valueChars(value: unknown): number {
  if (typeof value === "string") return value.length
  if (value === undefined || value === null) return 0
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return 0
  }
}

// Count content that is not part of the last exact usage yet. Tool output is
// ignored: it becomes input of a later step and is often large.
function estimateChars(
  messages: readonly Message[],
  exactID: string | undefined,
  boundary?: string,
): number {
  const end = boundaryEnd(messages, boundary)
  if (end === undefined) return 0
  const exactIndex = exactID ? messages.findIndex((message) => message.id === exactID) : -1
  if (exactID && exactIndex === -1) return 0
  const start =
    exactIndex >= 0
      ? exactIndex + 1
      : messages.findLastIndex(
          (message, index) => message.type === "compaction" && message.status === "completed" && index < end,
        ) + 1
  let chars = 0
  for (let index = start; index < end; index++) {
    const message = messages[index]
    if (!message) continue
    if (message.type === "user") chars += message.text?.length ?? 0
    if (message.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (part.type === "text" || part.type === "reasoning") chars += part.text?.length ?? 0
      else if (part.type === "tool") chars += valueChars(part.state?.input)
    }
  }
  return chars
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function renderBar(exactTokens: number, estimatedTokens: number, limit: number): string {
  const exactCells = clamp(Math.round((exactTokens / limit) * BAR_WIDTH), 0, BAR_WIDTH)
  const totalCells = clamp(Math.round(((exactTokens + estimatedTokens) / limit) * BAR_WIDTH), 0, BAR_WIDTH)
  const used = Math.min(exactCells, totalCells)
  const estimate = Math.max(0, totalCells - used)
  const free = Math.max(0, BAR_WIDTH - used - estimate)
  return BAR_USED.repeat(used) + BAR_ESTIMATE.repeat(estimate) + BAR_FREE.repeat(free)
}

function formatPercent(percent: number): string {
  return `${String(percent).padStart(PERCENT_WIDTH)}%`
}

function formatTokens(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 10_000) return `${(value / 1_000).toFixed(1)}K`
  if (value < 1_000_000) return `${Math.round(value / 1_000)}K`
  return `${(value / 1_000_000).toFixed(1)}M`
}

const COST_UNITS = ["", "K", "M", "B"] as const

// The "$" prefix plus this value stays within 5 characters.
function formatCost(value: number): string {
  if (value < 0.01) return value.toFixed(3).slice(1) // $.004
  if (value < 9.995) return value.toFixed(2) // $1.24
  if (value < 99.95) return value.toFixed(1) // $12.3
  if (value < 9999.5) return String(Math.round(value)) // $123, $1234
  let scaled = value
  let unit = 0
  while (scaled >= 999.5 && unit < COST_UNITS.length - 1) {
    scaled /= 1000
    unit++
  }
  const text = scaled < 9.95 ? scaled.toFixed(1) : String(Math.round(scaled))
  return text + COST_UNITS[unit] // $10K, $1.2M
}

// Speed of the last completed step. The timer starts at the first token, so
// queueing and time to first token do not lower the value.
function outputTokensPerSecond(message: Message | undefined): number | undefined {
  const output = message?.tokens?.output ?? 0
  const time = message?.time
  if (!time || output <= 0) return undefined
  const start = time.firstToken ?? time.created
  const end = time.completed ?? time.streamed
  if (start === undefined || end === undefined) return undefined
  const seconds = (end - start) / 1_000
  if (seconds <= 0) return undefined
  return output / seconds
}

function formatSpeed(value: number | undefined): string {
  if (value === undefined) return ""
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} tok/s`
}

function thresholdColor(context: Context, percent: number): string {
  const feedback = (context.theme.text as unknown as FeedbackTheme).feedback
  if (percent >= DANGER_PERCENT) return feedback?.error?.base ?? "#f85149"
  if (percent >= WARN_PERCENT) return feedback?.warning?.base ?? "#d29922"
  return feedback?.success?.base ?? "#3fb950"
}

function agentLabel(agent: string): string {
  const name = agent.split("/").at(-1) ?? agent
  const text =
    name.length > AGENT_LABEL_WIDTH ? `${name.slice(0, AGENT_LABEL_WIDTH - 1)}…` : name
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function runningSubagents(jobs: readonly SubagentJob[], sessionID: string): SubagentJob[] {
  return jobs.filter(
    (job) =>
      job.kind === "subagent" &&
      job.status === "running" &&
      job.childSessionID !== sessionID,
  )
}

function SessionBar(props: {
  context: Context
  sessionID: string
  label: string
  showCost: boolean
}) {
  const context = props.context
  const messages = createMemo(
    () => context.data.session.message.list(props.sessionID) as unknown as Message[],
  )
  const session = createMemo(() => context.data.session.get(props.sessionID))
  const boundary = createMemo(() => session()?.revert?.messageID)
  const exact = createMemo(() => lastAssistantWithUsage(messages(), boundary()))
  const models = createMemo(() => {
    const location = session()?.location as Parameters<typeof context.data.location.model.list>[0]
    return (context.data.location.model.list(location) ?? []) as unknown as Model[]
  })
  const model = createMemo(() => {
    const ref = exact()?.model ?? lastAssistant(messages(), boundary())?.model ?? session()?.model
    if (!ref) return undefined
    return models().find((item) => item.providerID === ref.providerID && item.id === ref.id)
  })
  const limit = createMemo(() => {
    const value = model()?.limit?.context
    return value && value > 0 ? value : undefined
  })
  const exactTokens = createMemo(() => {
    const tokens = exact()?.tokens
    return tokens ? tokenSum(tokens) : 0
  })
  const estimatedTokens = createMemo(() =>
    Math.ceil(estimateChars(messages(), exact()?.id, boundary()) / CHARS_PER_TOKEN),
  )
  const speedText = createMemo(() => formatSpeed(outputTokensPerSecond(exact())))

  const view = createMemo<View | undefined>(() => {
    const exactValue = exactTokens()
    const estimateValue = estimatedTokens()
    const total = exactValue + estimateValue
    if (total <= 0) return undefined
    const cost = props.showCost ? context.data.session.cost(props.sessionID) : 0
    const costText = cost > 0 ? `$${formatCost(cost)}` : ""
    const max = limit()
    if (!max) {
      return {
        line1: {
          left: `${props.label} ${formatTokens(total)}`,
          right: "",
        },
        line2: {
          left: cost > 0 ? `${costText} spent` : "",
          right: speedText(),
        },
        color: context.theme.text.base,
      }
    }
    const percent = Math.round((total / max) * 100)
    const usageText = `${formatTokens(exactValue)}${estimateValue > 0 ? `+${formatTokens(estimateValue)}` : ""} | ${formatTokens(max)}`
    return {
      line1: {
        left: `${props.label}`,
        right: `[${renderBar(exactValue, estimateValue, max)}] ${formatPercent(percent)}`,
      },
      line2: {
        left: [usageText, costText].filter(Boolean).join("  "),
        right: speedText(),
      },
      color: thresholdColor(context, percent),
    }
  })

  return (
    <Show when={view()}>
      {(current) => (
        <box flexDirection="column">
          <box flexDirection="row" width="100%" justifyContent="space-between">
            <text
              selectable={false}
              wrapMode="none"
              truncate={true}
              flexShrink={1}
              fg={current().color}
            >
              {current().line1.left}
            </text>
            <text selectable={false} wrapMode="none" truncate={true} fg={current().color}>
              {current().line1.right}
            </text>
          </box>
          <Show when={current().line2.left || current().line2.right}>
            <box flexDirection="row" width="100%" justifyContent="space-between">
              <text
                selectable={false}
                wrapMode="none"
                truncate={true}
                flexShrink={1}
                fg={context.theme.text.muted}
              >
                {current().line2.left}
              </text>
              <text selectable={false} wrapMode="none" truncate={true} fg={context.theme.text.muted}>
                {current().line2.right}
              </text>
            </box>
          </Show>
        </box>
      )}
    </Show>
  )
}

function SubagentBars(props: { context: Context; sessionID: string }) {
  const context = props.context
  const jobs = createMemo(() => {
    const list = (context.data.job?.list?.(props.sessionID) ?? []) as unknown as SubagentJob[]
    return runningSubagents(list, props.sessionID)
  })
  const synced = new Set<string>()

  createEffect(() => {
    for (const job of jobs()) {
      if (synced.has(job.childSessionID)) continue
      synced.add(job.childSessionID)
      void context.data.session.message.sync(job.childSessionID).catch(() => undefined)
    }
  })

  return (
    <Show when={jobs().length > 0}>
      <box flexDirection="column" paddingTop={1}>
        <For each={jobs()}>
          {(job) => (
            <SessionBar
              context={context}
              sessionID={job.childSessionID}
              label={agentLabel(job.agent)}
              showCost={false}
            />
          )}
        </For>
      </box>
    </Show>
  )
}

function ContextBar(props: { context: Context; sessionID: string }) {
  return (
    <box flexDirection="column">
      <SessionBar
        context={props.context}
        sessionID={props.sessionID}
        label="Context"
        showCost={true}
      />
      <SubagentBars context={props.context} sessionID={props.sessionID} />
    </box>
  )
}

export default Plugin.define({
  id: "context-bar.tui",
  async setup(context) {
    const location = context.location ?? context.data.location.default()
    if (location) await context.data.location.model.sync(location)
    return context.ui.slot({
      prepend: "sidebar.content",
      render: (input) => <ContextBar context={context} sessionID={input.sessionID} />,
    })
  },
})
