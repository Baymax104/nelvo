import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

test("stdio 拒绝无效工作目录，允许携带 MCP 配置创建独立会话", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-stdio-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url))
  const child = spawn(process.execPath, ["--experimental-strip-types", entry], {
    env: { ...process.env, HOME: cwd, USERPROFILE: cwd },
    timeout: 10000,
    windowsHide: true,
  })
  const closed = once(child, "close")
  let stderr = ""
  child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr += text
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method: string, params: object) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n")
    const line = await lines.next()
    assert.ok(!line.done, stderr || "连接提前关闭")
    const response = JSON.parse(line.value)
    assert.equal(response.id, id)
    return response
  }
  try {
    const init = await request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    assert.equal(init.error, undefined)
    for (const params of [
      { cwd: ".", mcpServers: [] },
      { cwd: join(cwd, "missing"), mcpServers: [] },
    ]) {
      const response = await request("session/new", params)
      assert.equal(response.error?.code, -32602, JSON.stringify(response))
    }
    const first = await request("session/new", { cwd, mcpServers: [] })
    const second = await request("session/new", {
      cwd,
      mcpServers: [{ name: "local", command: "nelvo-test-mcp", args: [], env: [] }],
    })
    assert.equal(second.error, undefined)
    assert.ok(first.result?.sessionId)
    assert.ok(second.result?.sessionId)
    assert.notEqual(first.result.sessionId, second.result.sessionId)
    assert.match(await readFile(join(cwd, ".nelvo", "config.toml"), "utf8"), /\[model\]/)
  } finally {
    child.stdin.end()
    const [code] = await closed
    assert.equal(code, 0, stderr)
  }
})
