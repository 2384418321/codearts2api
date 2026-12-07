import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "vite-plus/test"

import { JET_HUB_PATH } from "../src/core/upstream.ts"
import { createDailyClaim } from "../src/modules/daily-claim/daily-claim.service.ts"

function fakeHost(calls: string[]) {
  const routes = new Map<string, any>()
  routes.set(JET_HUB_PATH, {
    fetch: async (req: any) => {
      const body = JSON.parse(await req.text())
      const provider = body?.payload?.payload?.provider
      calls.push(provider)
      return new Response(
        JSON.stringify({
          result: {
            ok: true,
            value: {
              summary: {
                claimed: 1,
                alreadyClaimed: 0,
                failed: 0,
                inactive: 0,
                totalCredit: 200,
                totalByUnit: { credit: 200, token: 0 },
              },
            },
          },
        }),
        { status: 200 },
      )
    },
  })
  return { routes, ctx: { get: () => ({ listProviders: () => [{ id: "autoclaw" }] }) } }
}

/** 本地时区的某天某时刻（毫秒）。 */
function at(date: string, hm: string): number {
  const [y, m, d] = date.split("-").map(Number)
  const [hh, mm] = hm.split(":").map(Number)
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime()
}

test("daily-claim：窗口内为白名单渠道各领一次，且当天只领一次", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "c2a-daily-claim-"))
  t.onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const calls: string[] = []
  const host = fakeHost(calls)

  // 00:05：窗口内（at=00:01，宽 20 分钟）⇒ 应领取
  let nowMs = at("2026-12-08", "00:05")
  const claim = createDailyClaim({ host, home, now: () => nowMs, providers: ["autoclaw"] })
  await claim.tick()
  assert.deepEqual(calls, ["autoclaw"])
  assert.equal(claim.state().claimed.autoclaw?.credit, 200)

  // 同一天再跑：幂等，不再重复领取
  calls.length = 0
  nowMs = at("2026-12-08", "00:10")
  await claim.tick()
  assert.deepEqual(calls, [])

  // 窗口之外（23:00）：不领
  calls.length = 0
  nowMs = at("2026-12-08", "23:00")
  await claim.tick()
  assert.deepEqual(calls, [])
})

test("daily-claim：跨日后重新领取，且只请求白名单渠道", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "c2a-daily-claim-"))
  t.onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const calls: string[] = []
  const host = fakeHost(calls)

  let nowMs = at("2026-12-08", "00:05")
  const claim = createDailyClaim({ host, home, now: () => nowMs, providers: ["autoclaw"] })
  await claim.tick()
  assert.deepEqual(calls, ["autoclaw"])

  // 第二天同一窗口：应再领一次
  calls.length = 0
  nowMs = at("2026-12-09", "00:05")
  await claim.tick()
  assert.deepEqual(calls, ["autoclaw"])

  // 非白名单渠道永远不会被请求（上游自动签到的其它渠道时段不受影响）
  calls.length = 0
  nowMs = at("2026-12-10", "00:05")
  await claim.tick()
  assert.ok(
    calls.every((provider) => provider === "autoclaw"),
    `只应请求白名单渠道，实际：${calls.join(",")}`,
  )
})
