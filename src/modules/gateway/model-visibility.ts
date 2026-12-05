/** 渠道可见性（代理层实现）：某渠道当前是否有「启用且有登录凭据」的账号。 */
import { JET_HUB_PATH, rpcEnvelope } from "../../core/upstream.ts"

/**
 * 计算一批渠道的可见性，返回 `provider -> visible` 的 Map。
 *
 * 这是把原先依赖上游补丁 `gateway.modelVisibility` 的能力迁到本仓库代理层：
 * 用上游**标准** `account.list` RPC 判断每个渠道是否有启用账号，不修改上游 lib。
 *
 * 语义（与原补丁一致，保守优先）：
 * - 未知渠道（不在已注册列表）：visible=true（不误删）；
 * - `account.list` 读取失败 / RPC 报错：visible=true（保守保留）；
 * - 已知渠道：有 ≥1 个 `enabled !== false` 的账号即 visible。
 *
 * 读不到注册表 / 整体失败时返回 null，调用方据此「不过滤」。
 */
export async function readModelVisibility(host: any, providers: string[]): Promise<Map<string, boolean> | null> {
  const ids = [...new Set(providers.filter((id) => typeof id === "string" && id !== ""))]
  if (ids.length === 0) return null
  const route = host?.routes?.get?.(JET_HUB_PATH)
  if (route === undefined) return null

  let known: Set<string> | null = null
  try {
    const llm = host?.ctx?.get?.("llm")
    const listed = llm?.listProviders?.()
    if (Array.isArray(listed)) known = new Set(listed.map((entry: any) => entry.id))
  } catch {
    known = null
  }

  const result = new Map<string, boolean>()
  await Promise.all(
    ids.map(async (provider) => {
      if (known !== null && !known.has(provider)) {
        result.set(provider, true)
        return
      }
      try {
        const web = await route.fetch(
          new Request(`http://127.0.0.1${JET_HUB_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(rpcEnvelope("account.list", { provider }, "model-visibility")),
          }),
        )
        const parsed = await web.json()
        const ok = parsed?.result?.ok !== false
        const accounts = parsed?.result?.value?.accounts
        if (!ok || !Array.isArray(accounts)) {
          result.set(provider, true)
          return
        }
        result.set(
          provider,
          accounts.some((account: any) => account && account.enabled !== false),
        )
      } catch {
        result.set(provider, true)
      }
    }),
  )
  return result
}

/** 只隐藏「确认没有启用账号」的渠道；未知渠道与聚合路由不受影响。 */
export function filterGatewayModels(payload: any, visibility: Map<string, boolean> | null) {
  if (visibility === null || visibility.size === 0 || !Array.isArray(payload?.data)) return payload
  const AGGREGATE = new Set(["aggregate", "jet-hub-auto"])
  const providerOf = (model: any) => {
    const id = model?.id
    if (typeof id !== "string") return undefined
    // 展示 id 可能带费率后缀，取 `provider/...` 的 provider 段即可（不依赖 model-rate）。
    const slash = id.indexOf("/")
    return slash < 0 ? id : id.slice(0, slash)
  }
  const directVisible = payload.data.some((model: any) => {
    const provider = providerOf(model)
    return provider !== undefined && !AGGREGATE.has(provider) && visibility.get(provider) !== false
  })
  return {
    ...payload,
    data: payload.data.filter((model: any) => {
      const provider = providerOf(model)
      if (provider === undefined || provider === "") return true
      if (AGGREGATE.has(provider)) return directVisible
      return visibility.get(provider) !== false
    }),
  }
}
