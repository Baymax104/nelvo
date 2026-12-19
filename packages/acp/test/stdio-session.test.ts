import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

test("stdio 拒绝无效工作目录，携带 MCP 配置创建独立会话并验证通知顺序与取消", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-stdio-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const mockModel = `
    let count = 0
    globalThis.fetch = async (_, { signal, body: payload, headers }) => {
      if (new Headers(headers).get("authorization") !== "Bearer test") throw new Error("Unexpected credential")
      const request = JSON.parse(payload)
      if (count === 0 ? request.reasoning_effort !== "medium" : Object.hasOwn(request, "reasoning_effort")) {
        throw new Error("Unexpected reasoning_effort: " + request.reasoning_effort)
      }
      const wait = ++count === 2 || count === 5
      const body = new ReadableStream({
        start(controller) {
          const send = text => controller.enqueue(new TextEncoder().encode("data: " + text + "\\n\\n"))
          if (count === 4) {
            const args = JSON.stringify({ path: "cancelled.txt", content: "test" })
            const call = { index: 0, id: "write-1", type: "function", function: { name: "write", arguments: args } }
            send(JSON.stringify({ id: "reply", choices: [{ index: 0, finish_reason: "tool_calls", delta: { tool_calls: [call] } }] }))
          } else {
            for (const content of wait ? ["等待"] : ["甲", "乙"]) {
              send(JSON.stringify({ id: "reply", choices: [{ index: 0, finish_reason: content === "乙" ? "stop" : null, delta: { content } }] }))
            }
          }
          if (wait) {
            signal.addEventListener("abort", () => controller.error(signal.reason), {once:true})
          } else {
            send("[DONE]")
            controller.close()
          }
        }
      })
      return new Response(body,{headers:{"content-type":"text/event-stream"}})
    }
  `
  const preload = "data:text/javascript;base64," + Buffer.from(mockModel).toString("base64")
  const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url))
  const child = spawn(process.execPath, ["--experimental-strip-types", "--import", preload, entry], {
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
    assert.match(await readFile(join(cwd, ".nelvo", "config.toml"), "utf8"), /\[model\]/)
    await writeFile(join(cwd, ".nelvo", "auth.toml"), '[deepseek]\napiKey = "test"')
    await writeFile(
      join(cwd, ".nelvo", "config.toml"),
      '[model]\nid = "custom-model"\nprovider = "deepseek"\nthinkingLevel = "high"\n',
    )
    const second = await request("session/new", {
      cwd,
      mcpServers: [{ name: "local", command: "nelvo-test-mcp", args: [], env: [] }],
    })
    assert.equal(second.error, undefined)
    assert.ok(first.result?.sessionId)
    assert.ok(second.result?.sessionId)
    assert.notEqual(first.result.sessionId, second.result.sessionId)
    for (const [response, level] of [[first, "default"], [second, "high"]] as const) {
      const option = response.result.configOptions.find((item: { id: string }) => item.id === "thinking_level")
      assert.equal(option.type, "select")
      assert.equal(option.category, "thought_level")
      assert.equal(option.currentValue, level)
      assert.deepEqual(
        option.options.map((item: { value: string }) => item.value),
        ["default", "low", "medium", "high", "xhigh", "max"],
      )
    }
    const sessionId = second.result.sessionId
    const prompt = [{ type: "text", text: "开始" }]
    const unknown = await request("session/prompt", { sessionId: "missing", prompt })
    assert.ok(unknown.error)
    const idle = { sessionId: first.result.sessionId }
    assert.deepEqual((await request("session/close", idle)).result, {})
    const method = "session/set_config_option"
    const configId = "thinking_level"
    const closedConfig = await request(method, { ...idle, configId, value: "low" })
    assert.equal(closedConfig.error?.code, unknown.error.code)
    assert.equal((await request("session/close", idle)).error?.code, unknown.error.code)
    assert.equal((await request("session/prompt", { ...idle, prompt })).error?.code, unknown.error.code)
    for (const invalid of [[], [{ type: "text", text: "  " }], [...prompt, { type: "image", mimeType: "image/png", data: "YQ==" }]]) {
      const response = await request("session/prompt", { sessionId, prompt: invalid })
      assert.equal(response.error?.code, -32602)
    }
    for (const [cancel, value] of [[false, "medium"], [true, "default"], [false, undefined]] as const) {
      if (value) {
        const updated = await request(method, { sessionId, configId, value })
        const option = updated.result.configOptions.find((item: { id: string }) => item.id === configId)
        assert.equal(option.currentValue, value)
      }
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "session/prompt", params: { sessionId, prompt } }) + "\n",
      )
      for (const text of cancel ? ["等待"] : ["甲", "乙"]) {
        const line = await lines.next()
        assert.ok(!line.done, stderr)
        const notification = JSON.parse(line.value)
        assert.equal(notification.method, "session/update", line.value)
        assert.equal(notification.params.sessionId, sessionId)
        assert.equal(notification.params.update.content.text, text)
      }
      if (cancel)
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) + "\n")
      const line = await lines.next()
      assert.ok(!line.done, stderr)
      const response = JSON.parse(line.value)
      assert.equal(response.id, id)
      assert.equal(response.result?.stopReason, cancel ? "cancelled" : "end_turn", line.value)
    }
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "session/prompt", params: { sessionId, prompt } }) + "\n",
    )
    async function receive() {
      const line = await lines.next()
      assert.ok(!line.done, stderr || "等待权限期间连接提前关闭")
      return JSON.parse(line.value)
    }
    const start = await receive()
    assert.equal(start.params?.update?.sessionUpdate, "tool_call", JSON.stringify(start))
    const permission = await receive()
    assert.equal(permission.method, "session/request_permission", JSON.stringify(permission))
    assert.equal(permission.params.sessionId, sessionId)
    assert.equal(permission.params.toolCall.toolCallId, start.params.update.toolCallId)
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) + "\n")
    const cancellation = await receive()
    assert.equal(cancellation.method, "$/cancel_request")
    assert.equal(cancellation.params.requestId, permission.id)
    const end = await receive()
    assert.equal(end.params?.update?.status, "failed", JSON.stringify(end))
    const response = await receive()
    assert.equal(response.id, id)
    assert.equal(response.result?.stopReason, "cancelled")
    await assert.rejects(readFile(join(cwd, "cancelled.txt")), { code: "ENOENT" })

    const promptId = ++id
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: promptId, method: "session/prompt", params: { sessionId, prompt } }) + "\n",
    )
    assert.equal((await receive()).params.update.content.text, "等待")
    const closeId = ++id
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: closeId, method: "session/close", params: { sessionId } }) + "\n")
    const replies = [await receive(), await receive()]
    assert.equal(replies.find((reply) => reply.id === promptId)?.result?.stopReason, "cancelled")
    assert.deepEqual(replies.find((reply) => reply.id === closeId)?.result, {})
  } finally {
    child.stdin.end()
    const [code] = await closed
    assert.equal(code, 0, stderr)
  }
})
