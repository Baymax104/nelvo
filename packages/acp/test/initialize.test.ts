import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import pkg from "../package.json" with { type: "json" }

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url))

for (const version of [PROTOCOL_VERSION, PROTOCOL_VERSION + 1]) {
  test(`stdio 初始化：客户端请求 v${version}，返回 v${PROTOCOL_VERSION}`, async () => {
    const child = spawn(process.execPath, ["--experimental-strip-types", entry], {
      timeout: 5000,
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk
    })
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk
      // 收到完整响应后再关闭输入，验证常驻连接也能及时响应。
      if (stdout.includes("\n") && !child.stdin.writableEnded) child.stdin.end()
    })
    const closed = once(child, "close")
    const request = {
      jsonrpc: "2.0",
      id: 17,
      method: "initialize",
      params: { protocolVersion: version, clientCapabilities: {} },
    }
    child.stdin.write(JSON.stringify(request) + "\n")
    const [code] = await closed
    assert.equal(code, 0, stderr || "初始化超时或子进程异常退出")
    assert.match(stdout, /^[^\r\n]+\r?\n$/)
    const response = JSON.parse(stdout)
    assert.equal(response.jsonrpc, "2.0")
    assert.equal(response.id, request.id)
    assert.equal(response.error, undefined)
    assert.equal(response.result.protocolVersion, PROTOCOL_VERSION)
    assert.equal(response.result.agentInfo.name, "nelvo")
    assert.equal(response.result.agentInfo.version, pkg.version)
    assert.deepEqual(response.result.agentCapabilities, { sessionCapabilities: { close: {} } })
    assert.deepEqual(response.result.authMethods, [])
  })
}
