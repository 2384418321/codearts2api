import assert from "node:assert/strict"
import { test } from "vite-plus/test"

import { decorateGatewayModels, modelRateLabelOf, stripModelRate } from "../src/modules/gateway/model-rate.ts"
import { filterGatewayModels, readModelVisibility } from "../src/modules/gateway/model-visibility.ts"
import { applyRequestBodyCompat } from "../src/modules/gateway/request-compat.ts"
import { JET_HUB_PATH } from "../src/core/upstream.ts"

test("从模型展示名提取末尾费率", () => {
  assert.equal(modelRateLabelOf("Qwen4-Max · x0.08"), "x0.08")
  assert.equal(modelRateLabelOf("Qwen4-Max · 需订阅 · x0.71"), "x0.71")
  assert.equal(modelRateLabelOf("DeepSeek-V4-Flash · x0.20→x0.10"), "x0.20→x0.10")
  assert.equal(modelRateLabelOf("GLM-5.3 · 免费"), "免费")
  assert.equal(modelRateLabelOf("Auto ×2"), "x2")
  assert.equal(modelRateLabelOf("plain-model"), undefined)
})

test("stripModelRate 去掉展示费率，保留真实 id", () => {
  assert.equal(stripModelRate("trae/qwen4-max · x0.08"), "trae/qwen4-max")
  assert.equal(stripModelRate("qodercn/qmodel · 免费"), "qodercn/qmodel")
  assert.equal(stripModelRate("trae/qwen4-max"), "trae/qwen4-max")
  assert.equal(stripModelRate("trae/model · preview"), "trae/model · preview")
})

test("decorateGatewayModels 追加展示费率并保留 canonical_id，幂等", () => {
  const payload = {
    object: "list",
    data: [
      { id: "trae/qwen4-max", object: "model", name: "Qwen4-Max · x0.08" },
      { id: "plain/model", object: "model", name: "Plain" },
    ],
  }
  const once = decorateGatewayModels(payload)
  assert.equal(once.data[0].id, "trae/qwen4-max · x0.08")
  assert.equal(once.data[0].canonical_id, "trae/qwen4-max")
  assert.equal(once.data[0].rate, "x0.08")
  // 无费率的条目保持不变
  assert.equal(once.data[1].id, "plain/model")
  assert.equal(once.data[1].canonical_id, undefined)
  // 幂等：再次 decorate 不重复追加
  const twice = decorateGatewayModels(once)
  assert.equal(twice.data[0].id, "trae/qwen4-max · x0.08")
})

test("applyRequestBodyCompat：developer→system 且带费率 model 还原；无改动返回 null", () => {
  const changed = applyRequestBodyCompat({
    model: "trae/qwen4-max · x0.08",
    messages: [
      { role: "developer", content: "rules" },
      { role: "user", content: "hi" },
    ],
  }) as any
  assert.equal(changed.model, "trae/qwen4-max")
  assert.equal(changed.messages[0].role, "system")
  assert.equal(changed.messages[1].role, "user")

  assert.equal(applyRequestBodyCompat({ model: "trae/x", messages: [{ role: "user", content: "hi" }] }), null)
  assert.equal(applyRequestBodyCompat(null), null)
})

test("filterGatewayModels：仅隐藏确认无启用账号的渠道，未知/聚合保守保留", () => {
  const payload = {
    object: "list",
    data: [{ id: "codearts/glm" }, { id: "buddy/x" }, { id: "future/model" }, { id: "aggregate/auto" }],
  }
  const visibility = new Map<string, boolean>([
    ["codearts", false],
    ["buddy", true],
  ])
  const out = filterGatewayModels(payload, visibility).data.map((m: any) => m.id)
  assert.ok(!out.includes("codearts/glm"), "无启用账号渠道应隐藏")
  assert.ok(out.includes("buddy/x"), "有启用账号渠道保留")
  assert.ok(out.includes("future/model"), "未知渠道保守保留")
  assert.ok(out.includes("aggregate/auto"), "有可用直连渠道时保留聚合")
  // null 可见性 → 不过滤
  assert.equal(filterGatewayModels(payload, null), payload)
})

test("readModelVisibility：用 account.list 本地计算（未知/失败→可见）", async () => {
  const routes = new Map<string, any>()
  const accountsByProvider: Record<string, any[]> = {
    codearts: [{ id: "c1", enabled: true }],
    buddy: [{ id: "b1", enabled: false }],
  }
  routes.set(JET_HUB_PATH, {
    fetch: async (req: any) => {
      const body = JSON.parse(await req.text())
      const provider = body?.payload?.payload?.provider
      const accounts = accountsByProvider[provider]
      if (!accounts) {
        return new Response(JSON.stringify({ result: { ok: false, error: { code: "bad-request" } } }), { status: 200 })
      }
      return new Response(JSON.stringify({ result: { ok: true, value: { accounts } } }), { status: 200 })
    },
  })
  const host = { routes, ctx: { get: () => ({ listProviders: () => [{ id: "codearts" }, { id: "buddy" }] }) } }
  const v = await readModelVisibility(host, ["codearts", "buddy", "unknown"])
  assert.equal(v?.get("codearts"), true)
  assert.equal(v?.get("buddy"), false)
  assert.equal(v?.get("unknown"), true)
})
