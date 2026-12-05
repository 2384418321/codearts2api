import assert from "node:assert/strict"
import { test } from "vite-plus/test"

import { JET_HUB_PATH } from "../src/core/upstream.ts"
import { readModelVisibility } from "../src/modules/gateway/gateway.service.ts"

function fakeHost(counter: { n: number }) {
  const routes = new Map<string, any>()
  routes.set(JET_HUB_PATH, {
    fetch: async () => {
      counter.n++
      return new Response(
        JSON.stringify({
          result: {
            value: {
              visibility: [
                { provider: "a", visible: true },
                { provider: "b", visible: false },
              ],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    },
  })
  return { routes }
}

test("readModelVisibility 在 TTL 内复用缓存，避免每次 /v1/models 都发上游 RPC", async () => {
  const counter = { n: 0 }
  const host = fakeHost(counter)
  const a = await readModelVisibility(host, ["a", "b"])
  // providers 顺序不同应命中同一缓存键（排序后比较），不重复打 RPC。
  const b = await readModelVisibility(host, ["b", "a"])
  assert.equal(counter.n, 1)
  assert.equal(a?.get("a"), true)
  assert.equal(b?.get("b"), false)
})

test("readModelVisibility 路由缺失返回 null（失败结果不进缓存）", async () => {
  const host = { routes: new Map() }
  assert.equal(await readModelVisibility(host, ["only-fail"]), null)
})
