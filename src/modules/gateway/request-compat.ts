/** 代理层请求体兼容：`developer` 角色归一 + 展示用费率 id 还原为真实 id。 */
import { stripModelRate } from "./model-rate.ts"

/** 需要读写请求体的路径（与 caller-gate 的 MODEL_PATHS 对齐）。 */
export const BODY_COMPAT_PATHS = new Set(["/v1/chat/completions", "/v1/completions", "/v1/responses"])

/**
 * 对已解析的请求体做兼容改写，返回**新对象**（无改动时返回 null，调用方沿用原 body）：
 *
 * 1. `messages[].role === "developer"` → 改写为 `"system"`：
 *    上游只按 `system` 做内容级风控与路由，`developer` 会被当作未知角色或直接漏过风控。
 *    在代理层归一，等价于上游把 developer 当 system 处理，且不修改上游 lib。
 * 2. `model` 带展示费率后缀（如 `trae/qwen4-max · x0.08`）→ 还原成真实路由 id。
 */
export function applyRequestBodyCompat(parsed: any): any | null {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null
  let changed = false
  const next: any = { ...parsed }

  if (typeof next.model === "string") {
    const stripped = stripModelRate(next.model)
    if (stripped !== next.model) {
      next.model = stripped
      changed = true
    }
  }

  if (Array.isArray(next.messages)) {
    let messagesChanged = false
    const messages = next.messages.map((message: any) => {
      if (message && typeof message === "object" && message.role === "developer") {
        messagesChanged = true
        return { ...message, role: "system" }
      }
      return message
    })
    if (messagesChanged) {
      next.messages = messages
      changed = true
    }
  }

  return changed ? next : null
}
