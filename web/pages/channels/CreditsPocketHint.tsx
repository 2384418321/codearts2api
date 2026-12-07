/**
 * AutoClaw（智谱）渠道的「每日签到积分口径」提示。
 *
 * ## 为什么需要这个提示（用户报障）
 *
 * 面板显示「签到成功」，但用户登录 AutoClaw 官方客户端看却是「未签到」，于是怀疑积分没到账。
 *
 * ## 事实（2026-12-07 真机取证）
 *
 * - AutoClaw 服务端把**每日签到奖励发放进「奖励积分」池**（账本描述「每日签到奖励」，
 *   `wallet_scope=campaign`），**不是**名为「每日积分」的池；
 * - 「每日积分」池在服务端恒为 `display:false`、余额 0（上游按官方客户端口径过滤隐藏池）；
 * - 官方客户端**按池名匹配「每日积分」判定签到状态** ⇒ 即使奖励已到账，客户端仍显示「未签到」。
 *
 * ⇒ **积分确实到账**（实测当日两账号各 +200 每日签到奖励 + 新用户连签分），
 *   面板显示的余额即实际可用积分；客户端的「未签到」是**池名口径差**，不是丢分。
 *
 * ## 本组件做什么
 *
 * 仅在选中 autoclaw / autoclawintl 渠道时，于账号管理区上方显示这段说明，
 * 避免用户反复去客户端核对。**不编造任何数字**，只陈述上述可验证事实。
 */
import { useEffect } from "react"

import styles from "./CreditsPocketHint.module.less"

const TARGET_PROVIDERS = new Set(["autoclaw", "autoclawintl"])
const HOST_ATTR = "data-c2a-pocket-hint"

function selectedProviderId(): string {
  const button = document.querySelector<HTMLButtonElement>(
    '.dim-jh-providerRow[data-provider] button.dim-jh-provider[aria-selected="true"]',
  )
  return button?.closest<HTMLElement>(".dim-jh-providerRow[data-provider]")?.getAttribute("data-provider") || ""
}

/** 账号卡片的容器：上游账号管理区的标题附近。 */
function anchorFor(provider: string): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(`.dim-jh-providerRow[data-provider="${provider}"]`)
  if (!row) return null
  const title = row.querySelector<HTMLElement>(".dim-jh-providerName, .dim-jh-providerTitle, h2, h3")
  return title ?? row
}

export function CreditsPocketHint() {
  useEffect(() => {
    let alive = true

    const apply = () => {
      const provider = selectedProviderId()
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[${HOST_ATTR}]`))) {
        if (el.getAttribute("data-c2a-pocket-provider") !== provider) el.remove()
      }
      if (!TARGET_PROVIDERS.has(provider)) return
      const anchor = anchorFor(provider)
      if (!anchor) return
      if (anchor.querySelector(`[${HOST_ATTR}]`)) return
      const hint = document.createElement("div")
      hint.setAttribute(HOST_ATTR, "1")
      hint.setAttribute("data-c2a-pocket-provider", provider)
      hint.className = styles.hint
      hint.textContent =
        "AutoClaw 的每日签到奖励会发放进「奖励积分」池（按批次到期），而「每日积分」池恒为 0；" +
        "官方客户端按「每日积分」池判定签到状态，因此可能显示「未签到」但积分已到账 —— 以本页余额为准。"
      anchor.insertAdjacentElement("afterend", hint)
    }

    const timer = window.setInterval(apply, 1500)
    apply()
    return () => {
      alive = false
      window.clearInterval(timer)
      if (!alive) return
    }
  }, [])

  return null
}
