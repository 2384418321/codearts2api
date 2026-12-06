import assert from "node:assert/strict"
import { test } from "vite-plus/test"

import { JET_HUB_PATH } from "../src/core/upstream.ts"
import { createExpiryGuard } from "../src/modules/expiry-guard/expiry-guard.service.ts"

const NOW = 1_800_000_000_000

function fakeHost(accounts: any[], updates: any[]) {
  const routes = new Map<string, any>()
  routes.set(JET_HUB_PATH, {
    fetch: async (req: any) => {
      const body = JSON.parse(await req.text())
      const method = body?.payload?.method
      const payload = body?.payload?.payload
      if (method === "account.list") {
        return new Response(
          JSON.stringify({ result: { ok: true, value: { accounts: accounts.filter((a) => a.provider === payload.provider) } } }),
          { status: 200 },
        )
      }
      if (method === "account.update") {
        updates.push(payload)
        const acc = accounts.find((a) => a.id === payload.accountId)
        if (acc) Object.assign(acc, payload.patch)
        return new Response(JSON.stringify({ result: { ok: true, value: {} } }), { status: 200 })
      }
      return new Response(JSON.stringify({ result: { ok: false } }), { status: 200 })
    },
  })
  return {
    routes,
    ctx: { get: () => ({ listProviders: () => [{ id: "loomy" }, { id: "codearts" }] }) },
  }
}

test("过期且不可续期的启用账号被自动停用；临期账号进入提醒清单", async () => {
  const accounts = [
    { id: "a-expired", provider: "loomy", nickname: "过期号", enabled: true, refreshable: false, expiresAt: NOW - 1000 },
    { id: "a-soon", provider: "loomy", nickname: "临期号", enabled: true, refreshable: false, expiresAt: NOW + 3600_000 },
    { id: "a-ok", provider: "loomy", nickname: "正常号", enabled: true, refreshable: false, expiresAt: NOW + 90 * 86400_000 },
  ]
  const updates: any[] = []
  const guard = createExpiryGuard({ host: fakeHost(accounts, updates), now: () => NOW, remindWithinMs: 2 * 86400_000 })
  const entries = await guard.scan()
  assert.deepEqual(updates, [{ accountId: "a-expired", patch: { enabled: false } }])
  assert.equal(accounts[0].enabled, false)
  const states = entries.map((e) => [e.accountId, e.state])
  assert.ok(states.some(([id, s]) => id === "a-expired" && s === "expired"))
  assert.ok(states.some(([id, s]) => id === "a-soon" && s === "expiring"))
  assert.ok(!states.some(([id]) => id === "a-ok"))
})

test("可续期账号即使过期也不被本守护停用（交给上游续期调度器）", async () => {
  const accounts = [
    { id: "r-expired", provider: "codearts", nickname: "可续期", enabled: true, refreshable: true, expiresAt: NOW - 1000 },
  ]
  const updates: any[] = []
  const guard = createExpiryGuard({ host: fakeHost(accounts, updates), now: () => NOW })
  const entries = await guard.scan()
  assert.deepEqual(updates, [])
  assert.equal(accounts[0].enabled, true)
  assert.equal(entries.length, 0)
})

test("已停用的过期账号不重复下发 update", async () => {
  const accounts = [
    { id: "a-off", provider: "loomy", nickname: "已停用", enabled: false, refreshable: false, expiresAt: NOW - 1000 },
  ]
  const updates: any[] = []
  const guard = createExpiryGuard({ host: fakeHost(accounts, updates), now: () => NOW })
  await guard.scan()
  assert.deepEqual(updates, [])
})
