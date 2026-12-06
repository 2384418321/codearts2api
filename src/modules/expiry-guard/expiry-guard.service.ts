/**
 * 凭证到期守护（代理层，不修改上游）。
 *
 * 背景：部分渠道（如 Loomy）**没有续期端点**，凭据到期只能重新登录；而上游选号
 * `candidateAccounts` 只过滤 enabled/封禁/限流，**不过滤「凭据已过期」**，导致过期账号
 * 仍被选中、请求必然失败。本模块用**标准 RPC** 做两件事：
 *
 * 1. **到期自动停用**：`expiresAt < now` 且 `refreshable === false` 的启用账号 →
 *    `account.update({ enabled:false })`。停用后上游候选自然跳过，避免无效请求；
 *    用户重新登录后账号恢复启用。
 * 2. **到期前提醒**：`expiresAt` 落在未来 `remindWithinMs` 内且不可续期的账号 → 记录并
 *    经管理端点暴露，供面板提示「即将过期，请重新登录」。
 *
 * 可续期（refreshable=true）账号交给上游续期调度器，本模块不干预其启用状态。
 */
import { JET_HUB_PATH, rpcEnvelope } from "../../core/upstream.ts"

export interface ExpiryGuardOptions {
  host: any
  logger?: any
  /** 扫描间隔，默认 5 分钟。 */
  intervalMs?: number
  /** 到期前提醒窗口，默认 2 天。 */
  remindWithinMs?: number
  now?: () => number
}

export interface ExpiryEntry {
  accountId: string
  provider: string
  nickname: string
  expiresAt: number
  refreshable: boolean
  state: "expired" | "expiring"
}

async function rpc(host: any, method: string, payload: any): Promise<any> {
  const route = host?.routes?.get?.(JET_HUB_PATH)
  if (route === undefined) return null
  try {
    const web = await route.fetch(
      new Request(`http://127.0.0.1${JET_HUB_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(rpcEnvelope(method, payload, "expiry-guard")),
      }),
    )
    const parsed = await web.json()
    return parsed?.result ?? null
  } catch {
    return null
  }
}

export function createExpiryGuard(options: ExpiryGuardOptions) {
  const { host, logger } = options
  const intervalMs = options.intervalMs ?? 5 * 60_000
  const remindWithinMs = options.remindWithinMs ?? 2 * 24 * 3600_000
  const now = options.now ?? (() => Date.now())
  let entries: ExpiryEntry[] = []
  let timer: any = null
  let running = false

  async function scan(): Promise<ExpiryEntry[]> {
    const llm = host?.ctx?.get?.("llm")
    const listed = llm?.listProviders?.()
    const providers = Array.isArray(listed) ? listed.map((e: any) => e.id) : []
    const found: ExpiryEntry[] = []
    const t = now()
    for (const provider of providers) {
      const res = await rpc(host, "account.list", { provider })
      const accounts = Array.isArray(res?.value?.accounts) ? res.value.accounts : []
      for (const account of accounts) {
        if (!account || typeof account !== "object") continue
        const expiresAt = Number(account.expiresAt)
        if (!Number.isFinite(expiresAt) || expiresAt <= 0) continue
        const refreshable = account.refreshable === true
        if (refreshable) continue // 可续期交给上游调度器
        if (expiresAt < t) {
          found.push({
            accountId: String(account.id),
            provider,
            nickname: String(account.nickname ?? account.id),
            expiresAt,
            refreshable,
            state: "expired",
          })
          if (account.enabled !== false) {
            const updated = await rpc(host, "account.update", {
              accountId: account.id,
              patch: { enabled: false },
            })
            if (updated?.ok) {
              logger?.warn?.(
                `[expiry-guard] ${provider}/${account.nickname ?? account.id} 凭据已过期且不可续期，已自动停用；请重新登录恢复。`,
              )
            }
          }
        } else if (expiresAt - t <= remindWithinMs) {
          found.push({
            accountId: String(account.id),
            provider,
            nickname: String(account.nickname ?? account.id),
            expiresAt,
            refreshable,
            state: "expiring",
          })
        }
      }
    }
    entries = found
    return found
  }

  return {
    /** 立即扫描一次（测试/手动触发）。 */
    scan,
    /** 当前到期/临期清单（供管理端点）。 */
    list: () => entries,
    start() {
      if (timer !== null) return
      const tick = async () => {
        if (running) return
        running = true
        try {
          await scan()
        } catch (error) {
          logger?.warn?.(`[expiry-guard] 扫描失败：${String(error)}`)
        } finally {
          running = false
        }
      }
      void tick()
      timer = setInterval(() => void tick(), intervalMs)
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
