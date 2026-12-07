/**
 * 零点抢领（代理层，代理「上游每日额度先到先得」这一事实）。
 *
 * ## 为什么需要它
 *
 * 上游 `dsh-providers-hub` 的自动签到是**全局固定两个时段**（默认 09:00 / 21:00，
 * 本部署改成 11:00 / 21:00），**不能按渠道分时段**。而部分渠道（AutoClaw 等）的每日额度
 * 是**先到先得**：谁先调「签到」端点，谁拿到当天的额度；后来者只会得到
 * `already-claimed`。⇒ 若我们 11:00 才去，而用户已在官方客户端、或另一套部署
 * （如 Agent2API）零点后先领过，**当天额度就永久错过**。
 *
 * Agent2API 的做法是「每渠道自己的时段 + 补领轮」；本仓库是薄胶水、不改上游，
 * 因此在**代理层**补一条极窄的抢领：只对指定渠道，在**本地时区零点后几分钟内**
 * 立刻调用上游 `credits.claimAll`，其余渠道仍走上游自己的时段。
 *
 * ## 为什么是 00:0x 而不是 00:00
 *
 * - 上游多数渠道的「当日额度」在**本地时区 00:00** 刷新 ⇒ 00:0x 之后才是新的一天；
 * - 立刻（00:01 起）调用才能抢在人工/其它部署之前；
 * - 保留一个**较宽的窗口**（默认 20 分钟）+ 当日幂等标记，避免重复领取与长期占用。
 *
 * ## 幂等与安全
 *
 * - 领取本身幂等：上游对已领的账号返回 `alreadyClaimed`，重复调用无副作用；
 * - 本模块另用 `<home>/daily-claim.json` 记录「今天已为该渠道抢领过」，跨重启不重复；
 * - 只对**白名单渠道**调用（默认 `autoclaw` / `autoclawintl`），不触碰其它渠道；
 * - 领取失败只记录告警，**绝不**让服务崩溃或影响其它功能。
 */
import { join } from "node:path"

import { readJson, writeJsonAtomic } from "../../core/fs-store.ts"
import { JET_HUB_PATH } from "../../core/upstream.ts"

export interface DailyClaimOptions {
  host: any
  /** 状态目录（一般是 `<home>`）。 */
  home: string
  logger?: any
  /** 抢领的渠道白名单。 */
  providers?: string[]
  /** 每日抢领的本地时刻 `HH:MM`（默认 00:01）。 */
  at?: string
  /** 抢领窗口长度（分钟，默认 20）。 */
  windowMinutes?: number
  /** 轮询间隔（毫秒，默认 60s）。 */
  intervalMs?: number
  now?: () => number
}

interface DailyClaimState {
  date: string
  claimed: Record<string, { at: number; claimed: number; already: number; credit: number; message?: string }>
}

const DEFAULT_PROVIDERS = ["autoclaw", "autoclawintl"]
const FILE_NAME = "daily-claim.json"

/** 本地（服务器时区）日期 `YYYY-MM-DD` 与 `HH:MM`。 */
function localParts(nowMs: number): { date: string; hm: string } {
  const d = new Date(nowMs)
  const pad = (n: number) => String(n).padStart(2, "0")
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    hm: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  }
}

/** `HH:MM` → 当天该时刻的分钟数；非法返回 -1。 */
function minutesOf(hm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hm)
  if (!m) return -1
  return Number(m[1]) * 60 + Number(m[2])
}

export function createDailyClaim(options: DailyClaimOptions) {
  const { host, logger } = options
  const providers = options.providers ?? DEFAULT_PROVIDERS
  const at = options.at ?? "00:01"
  const windowMinutes = options.windowMinutes ?? 20
  const intervalMs = options.intervalMs ?? 60_000
  const now = options.now ?? (() => Date.now())
  const atMinutes = minutesOf(at)
  const file = join(options.home, FILE_NAME)
  let timer: any = null
  let running = false
  let state: DailyClaimState = { date: "", claimed: {} }

  async function loadState(): Promise<DailyClaimState> {
    const persisted = await readJson(file).catch(() => null)
    if (persisted && typeof persisted === "object" && typeof persisted.date === "string") {
      return persisted as DailyClaimState
    }
    return { date: "", claimed: {} }
  }

  async function saveState(): Promise<void> {
    try {
      await writeJsonAtomic(file, state)
    } catch (error) {
      logger?.warn?.(`[daily-claim] 状态写入失败：${String(error)}`)
    }
  }

  async function callClaimAll(provider: string): Promise<any> {
    const route = host?.routes?.get?.(JET_HUB_PATH)
    if (route === undefined) return null
    const web = await route.fetch(
      new Request(`http://127.0.0.1${JET_HUB_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          rpcId: `daily-claim-${provider}`,
          method: "jet-hub",
          payload: { method: "credits.claimAll", payload: { provider } },
        }),
      }),
    )
    const parsed = await web.json()
    return parsed?.result ?? null
  }

  /** 是否在今天的抢领窗口内（且尚未为该渠道抢过）。 */
  function due(provider: string, nowMs: number): boolean {
    if (atMinutes < 0) return false
    const { date, hm } = localParts(nowMs)
    if (state.date !== date) {
      // 跨日：清空当日标记（但不落盘，等真正领完再写）。
      state = { date, claimed: {} }
    }
    if (state.claimed[provider] !== undefined) return false
    const current = minutesOf(hm)
    return current >= atMinutes && current < atMinutes + windowMinutes
  }

  async function tick(): Promise<void> {
    if (running) return
    running = true
    try {
      state = await loadState()
      const nowMs = now()
      for (const provider of providers) {
        if (!due(provider, nowMs)) continue
        try {
          const result = await callClaimAll(provider)
          const summary = result?.value?.summary
          state.claimed[provider] = {
            at: nowMs,
            claimed: Number(summary?.claimed ?? 0),
            already: Number(summary?.alreadyClaimed ?? 0),
            credit: Number(summary?.totalCredit ?? 0),
            message: typeof result?.error?.message === "string" ? result.error.message : undefined,
          }
          await saveState()
          const entry = state.claimed[provider]
          logger?.info?.(
            `[daily-claim] ${provider} 零点抢领完成：领取 ${entry.claimed} 个（+${entry.credit} 分）、` +
              `已领 ${entry.already} 个${entry.message ? `，提示：${entry.message}` : ""}`,
          )
        } catch (error) {
          logger?.warn?.(`[daily-claim] ${provider} 零点抢领失败：${String(error)}`)
        }
      }
    } finally {
      running = false
    }
  }

  return {
    /** 立即跑一轮（测试/手动触发）。 */
    tick,
    /** 当前状态（供管理端点查看）。 */
    state: () => state,
    start() {
      if (timer !== null) return
      const loop = () => {
        void tick()
      }
      loop()
      timer = setInterval(loop, intervalMs)
      timer.unref?.()
    },
    stop() {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    },
  }
}
