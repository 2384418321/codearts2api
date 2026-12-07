/**
 * 进程入口：装配宿主 → 起 HTTP → 优雅退出。
 *
 * ## 启动是两个独立的监听
 *
 * - 本站点（`PORT`）：管理界面 `/admin` 与 Jet Hub RPC；
 * - 插件网关（`DSH_OPENAI_GATEWAY_PORT`）：OpenAI 兼容接口。
 *
 * 网关由插件在 `apply()` 里**自行**根据开关启动，本站点**不**干预它 ——
 * 启停只经 `gateway.setEnabled` 这条 RPC。因此这里只确保本站点起来了，
 * 网关的状态由 `/healthz` 与 `/admin` 反映。
 *
 * ## 退出必须走 close()
 *
 * 插件的 `apply()` 用 `ctx.effect` 注册了若干清理器（续期定时器、
 * zcode 的 captcha 子进程、opencode 的代理连接池、网关的 HTTP server）。
 * 直接 `process.exit()` 会留下孤儿 chromium（数百 MB）与挂住的 socket，
 * 故 SIGINT/SIGTERM 都必须走 `host.close()`。
 */

import { fileURLToPath } from "node:url"
import { dirname } from "node:path"

import { createHost } from "./host/host.ts"
import { createHttpServer } from "./server.ts"
import { createCallerGate } from "./modules/caller-gate/caller-gate.service.ts"
import { createUpdateService } from "./modules/update/update-service.ts"
import { createExpiryGuard } from "./modules/expiry-guard/expiry-guard.service.ts"
import { createDailyClaim } from "./modules/daily-claim/daily-claim.service.ts"
import { createUpstreamKeyReader } from "./modules/gateway/gateway-key.service.ts"
import { APP_VERSION } from "./generated/version.ts"
import { resolvePort, resolveHost, resolveProxyGateway, resolveAdminAuth } from "./config/env.ts"
import { hardenStdStreams } from "./core/logger.ts"

// 最先执行：给 stdout/stderr 挂 error 监听器，磁盘写满（ENOSPC）/管道断（EPIPE）
// 时日志写失败不再以「Unhandled 'error' event」让整个服务崩溃循环。见 core/logger.ts。
hardenStdStreams()

const host = await createHost()
const port = resolvePort()
const bind = resolveHost()
const proxyGateway = resolveProxyGateway()

// >>> caller-gate
// data/caller-keys.json 不存在时闸门自动关闭，行为与改造前一致。

const readUpstreamKey = createUpstreamKeyReader({ home: host.home })

const callerGate = createCallerGate({
  home: host.home,
  logger: console,
  upstreamKey: readUpstreamKey,
})
// <<< caller-gate
const adminAuth = resolveAdminAuth()
const appRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const updateService = createUpdateService({
  appRoot,
  home: host.home,
  currentVersion: APP_VERSION,
  hookPath:
    process.env.CODEARTS2API_UPDATE_HOOK === undefined
      ? "/usr/local/libexec/codearts2api-update-apply"
      : process.env.CODEARTS2API_UPDATE_HOOK,
  sudo: process.env.CODEARTS2API_UPDATE_SUDO !== "0",
  healthUrl: `http://127.0.0.1:${port}/healthz`,
})

// 凭证到期守护：过期且不可续期的账号自动停用（避免选到死号），临期账号提醒重登。
const expiryGuard = createExpiryGuard({ host, logger: console })

// 零点抢领：部分渠道的每日额度「先到先得」，而上游自动签到只有全局两个时段（11:00/21:00），
// 会被人工/其它部署抢先领走。这里在本地零点后几分钟内为白名单渠道各领一次。
const dailyClaim = createDailyClaim({ host, home: host.home, logger: console })

const server = await createHttpServer(host, {
  logger: console,
  proxyGateway,
  adminAuth,
  callerGate,
  updateService,
  expiryGuard,
  dailyClaim,
})
expiryGuard.start()
dailyClaim.start()
await new Promise((resolve, reject) => {
  server.once("error", reject)
  server.once("listening", resolve)
  server.listen(port, bind)
})

const shown = bind === "0.0.0.0" ? "127.0.0.1" : bind
console.log(`[codearts2api] 管理界面 http://${shown}:${port}/admin`)
console.log(`[codearts2api] version: ${APP_VERSION}`)
console.log(`[codearts2api] state home: ${host.home}`)
console.log(`[codearts2api] 已注册路由: ${[...host.routes.keys()].join(", ") || "（无）"}`)
if (proxyGateway) console.log(`[codearts2api] /v1/* 已反代到本机插件网关（PROXY_GATEWAY=0 可关闭）`)
else console.log(`[codearts2api] PROXY_GATEWAY=0：本端口不提供 /v1/*，请直连插件网关（默认 127.0.0.1:8326）`)
if (!adminAuth) {
  console.warn(
    "[codearts2api] ⚠️ CODEARTS2API_ADMIN_AUTH=0：管理端鉴权已关闭，/admin 与 /api/jet-hub 无任何保护。" +
      "只应在本机调试时这样用。",
  )
}

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[codearts2api] 收到 ${signal}，正在关闭…`)
  expiryGuard.stop()
  dailyClaim.stop()
  // 兜底强制退出：插件清理里可能有等待网络的部分（如 captcha 子进程回收），
  // 不能让它无限期吊住进程。仍在飞行的请求由 closeAllConnections 收掉。
  const force = setTimeout(() => {
    console.warn("[codearts2api] 关闭超时，强制退出")
    server.closeAllConnections?.()
    process.exit(0)
  }, 10_000)
  force.unref?.()

  await new Promise<void>((resolve) => server.close(() => resolve()))
  try {
    await host.close()
  } catch (error) {
    console.error(`[codearts2api] 插件清理失败：${String(error)}`)
  }
  clearTimeout(force)
  process.exit(0)
}

process.once("SIGINT", () => void shutdown("SIGINT"))
process.once("SIGTERM", () => void shutdown("SIGTERM"))
