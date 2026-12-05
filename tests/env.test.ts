import assert from "node:assert/strict"
import { test } from "vite-plus/test"

import { DEFAULT_PORT, resolveAdminAuth, resolveHost, resolvePort, resolveProxyGateway } from "../src/config/env.ts"

// 启动期配置解析的契约：合法值正确解析，非法值**显式抛错**（不静默换值）。

test("resolvePort 缺省/空→默认，合法整数正确解析", () => {
  assert.equal(resolvePort({}), DEFAULT_PORT)
  assert.equal(resolvePort({ PORT: "" }), DEFAULT_PORT)
  assert.equal(resolvePort({ PORT: "18080" }), 18080)
  assert.equal(resolvePort({ PORT: "1" }), 1)
  assert.equal(resolvePort({ PORT: "65535" }), 65535)
  assert.equal(resolvePort({ PORT: " 8080 " }), 8080) // 前后空格应被容忍
})

test("resolvePort 非法值显式抛错（越界/非整数/带前缀零/夹杂非数字）", () => {
  for (const bad of ["0", "65536", "-1", "8080abc", "3.5", "08", "abc"]) {
    assert.throws(() => resolvePort({ PORT: bad }), /PORT 必须是/, `应拒绝 PORT=${bad}`)
  }
})

test("resolveHost 默认全网卡，自定值原样返回，空白回退默认", () => {
  assert.equal(resolveHost({}), "0.0.0.0")
  assert.equal(resolveHost({ HOST: "   " }), "0.0.0.0")
  assert.equal(resolveHost({ HOST: "127.0.0.1" }), "127.0.0.1")
})

test("resolveProxyGateway 默认开，关闭词(大小写不敏感)为关", () => {
  assert.equal(resolveProxyGateway({}), true)
  assert.equal(resolveProxyGateway({ PROXY_GATEWAY: "" }), true)
  for (const off of ["0", "false", "OFF", "no", " No "]) {
    assert.equal(resolveProxyGateway({ PROXY_GATEWAY: off }), false, off)
  }
  for (const on of ["1", "true", "yes", "anything"]) {
    assert.equal(resolveProxyGateway({ PROXY_GATEWAY: on }), true, on)
  }
})

test("resolveAdminAuth 默认开，关闭词(大小写不敏感)为关", () => {
  assert.equal(resolveAdminAuth({}), true)
  for (const off of ["0", "false", "off", "NO"]) {
    assert.equal(resolveAdminAuth({ CODEARTS2API_ADMIN_AUTH: off }), false, off)
  }
  assert.equal(resolveAdminAuth({ CODEARTS2API_ADMIN_AUTH: "1" }), true)
})
