import { RequestError } from "@agentclientprotocol/sdk"
import { AgentRuntime } from "@nelvo/runtime"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { AcpAgent } from "../src/agent.ts"
import { AcpHost, type AcpClient } from "../src/host.ts"
import { AcpSession } from "../src/session.ts"

const client = {
  async notify() {},
  async request(): Promise<never> {
    throw new Error("Unexpected request")
  },
}

test("AcpAgent 只注册成功创建的会话，重复关闭只释放一次", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-agent-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(join(cwd, "config"))
  const create = t.mock.method(AcpSession, "create")
  const dispose = t.mock.method(AcpSession.prototype, "dispose")
  await assert.rejects(agent.newSession({ cwd: ".", mcpServers: [] }, client))
  const first = await agent.newSession({ cwd, mcpServers: [] }, client)
  const second = await agent.newSession({ cwd, mcpServers: [] }, client)
  assert.strictEqual(create.mock.calls[1]?.arguments[2], client)
  assert.notEqual(first.sessionId, second.sessionId)
  await Promise.all([agent.dispose(), agent.dispose()])
  assert.equal(dispose.mock.callCount(), 2)
  await assert.rejects(agent.newSession({ cwd, mcpServers: [] }, client))
})

test("关闭 AcpAgent 时等待正在创建的会话释放，且不返回失效 ID", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-closing-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(join(cwd, "config"))
  const dispose = t.mock.method(AcpSession.prototype, "dispose")
  const creating = assert.rejects(agent.newSession({ cwd, mcpServers: [] }, client))
  await agent.dispose()
  assert.equal(dispose.mock.callCount(), 1)
  await creating
})

test("会话创建失败由原请求报告，不导致并发关闭失败", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-closing-error-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(cwd)
  const creating = assert.rejects(agent.newSession({ cwd: join(cwd, "missing"), mcpServers: [] }, client))
  await agent.dispose()
  await creating
})

test("关闭会话立即移除 ID，Agent 与关闭请求都等待 Runtime 释放", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-close-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(cwd)
  const { sessionId } = await agent.newSession({ cwd, mcpServers: [] }, client)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const original = AgentRuntime.prototype.dispose
  const dispose = t.mock.method(AgentRuntime.prototype, "dispose", async function (this: AgentRuntime) {
    await gate
    await original.call(this)
  })
  let closed = false
  let disposed = false
  const closing = agent.closeSession({ sessionId }).then((result) => {
    closed = true
    return result
  })
  try {
    const error = RequestError.sessionNotFound(sessionId)
    await assert.rejects(agent.prompt({ sessionId, prompt: [] }), { code: error.code })
    const shutdown = agent.dispose().then(() => {
      disposed = true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(closed, false)
    assert.equal(disposed, false)
    release()
    await shutdown
    assert.deepEqual(await closing, {})
    assert.equal(dispose.mock.callCount(), 1)
  } finally {
    release()
    await Promise.all([closing, agent.dispose()])
  }
})

test("session/new 按 Provider 分组并保留同名模型、显示名称和完整模型 ID", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-model-options-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, "config.toml"), '[model]\nprovider = "openai"\nid = "org/shared"')
  await writeFile(join(cwd, "models.toml"), `
[providers.openai]
models = [{ id = "org/shared", name = "Shared" }]
[providers.local]
api = "openai-completions"
baseUrl = "https://local.example.invalid/v1"
models = [{ id = "org/shared" }, { id = "other" }]
`)
  const agent = new AcpAgent(cwd)
  t.after(() => agent.dispose())
  const getOption = async (auth: string) => {
    await writeFile(join(cwd, "auth.toml"), auth)
    const result = await agent.newSession({ cwd, mcpServers: [] }, client)
    return result.configOptions?.find((item) => item.id === "model")
  }
  assert.equal(await getOption(""), undefined)
  const localAuth = '[local]\napiKey = "second"'
  const local = {
    group: "local", name: "local",
    options: [
      { value: "local/org/shared", name: "org/shared" },
      { value: "local/other", name: "other" },
    ],
  }
  for (const authenticated of [false, true]) {
    const option = await getOption(authenticated ? localAuth + '\n[openai]\napiKey = "first"' : localAuth)
    assert.ok(option?.type === "select")
    assert.equal(option.category, "model")
    assert.equal(option.currentValue, "openai/org/shared")
    assert.equal(option.options.length, 2)
    assert.deepEqual(option.options.find((group) => "group" in group && group.group === "local"), local)
    const openai = option.options.find((group) => "group" in group && group.group === "openai")
    assert.deepEqual(openai, {
      group: "openai", name: "openai",
      options: [{ value: "openai/org/shared", name: authenticated ? "Shared" : "org/shared (No API Key)" }],
    })
  }
})

test("模型切换区分同名模型和含斜杠的 Provider，联动档位且隔离会话", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-switch-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const config = '[model]\nprovider = "openai"\nid = "org/shared"\nthinkingLevel = "high"'
  await writeFile(join(cwd, "config.toml"), config)
  await writeFile(join(cwd, "auth.toml"), '[openai]\napiKey="a"\n[local]\napiKey="b"\n["local/org"]\napiKey="c"')
  await writeFile(join(cwd, "models.toml"), `
[providers.openai]
models = [{ id = "org/shared", thinkingLevels = ["low", "high"] }]
[providers.local]
api = "openai-completions"
baseUrl = "https://local.example.invalid/v1"
models = [{ id = "org/shared", thinkingLevels = ["low"] }]
[providers."local/org"]
api = "openai-completions"
baseUrl = "https://other.example.invalid/v1"
models = [{ id = "shared", thinkingLevels = [] }]
[providers.locked]
api = "openai-completions"
baseUrl = "https://locked.example.invalid/v1"
models = [{ id = "shared" }]
`)
  const notify = t.mock.fn(client.notify)
  const create = async () => {
    const session = await AcpSession.create(cwd, cwd, { ...client, notify })
    t.after(() => session.dispose())
    return session
  }
  const session = await create()
  const other = await create()
  const original = other.buildConfigOptions()
  const set = (value: string, configId = "model") =>
    session.setConfigOption({ sessionId: session.id, configId, value })
  const switched = await set("local/org/shared")
  assert.equal(switched.configOptions.find((it) => it.id === "model")?.currentValue, "local/org/shared")
  const level = switched.configOptions.find((it) => it.id === "thinking_level")
  assert.ok(level?.type === "select")
  assert.equal(level.currentValue, "default")
  assert.deepEqual(level.options, [{ value: "default", name: "Default" }, { value: "low", name: "Low" }])
  for (const value of ["locked/shared", "missing", "local/unknown"]) {
    await assert.rejects(set(value), { code: -32602 })
    assert.deepEqual(session.buildConfigOptions(), switched.configOptions)
  }
  await assert.rejects(set("high", "thinking_level"), { code: -32602 })
  await set("low", "thinking_level")
  const restored = await set("openai/org/shared")
  assert.equal(restored.configOptions.find((it) => it.id === "thinking_level")?.currentValue, "low")
  const disabled = await set("local%2Forg/shared")
  assert.deepEqual(disabled.configOptions.map((it) => [it.id, it.currentValue]), [["model", "local%2Forg/shared"]])
  assert.deepEqual(other.buildConfigOptions(), original)
  assert.equal(await readFile(join(cwd, "config.toml"), "utf8"), config)
  assert.equal(notify.mock.callCount(), 0)
})

for (const levels of [["low", "high"], []]) {
  test(`推理档位的展示与校验遵循模型声明 ${JSON.stringify(levels)}`, async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "nelvo-levels-"))
    t.after(() => rm(cwd, { recursive: true, force: true }))
    await writeFile(join(cwd, "config.toml"), '[model]\nprovider = "openai"\nid = "test"')
    await writeFile(
      join(cwd, "models.toml"),
      `[providers.openai]\nmodels = [{ id = "test", thinkingLevels = ${JSON.stringify(levels)} }]`,
    )
    const session = await AcpSession.create(cwd, cwd, client)
    t.after(() => session.dispose())
    const configId = "thinking_level"
    const set = (value: string) => session.setConfigOption({ sessionId: session.id, configId, value })
    const option = () => session.buildConfigOptions().find((item) => item.id === configId)
    if (!levels.length) {
      assert.equal(option(), undefined)
      for (const value of ["default", "low"]) await assert.rejects(set(value), { code: -32602 })
      return
    }
    const initial = option()
    assert.ok(initial?.type === "select")
    assert.deepEqual(initial.options, [
      { value: "default", name: "Default" },
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ])
    await set("high")
    await assert.rejects(set("medium"), { code: -32602 })
    assert.equal(option()?.currentValue, "high")
    await set("default")
    assert.equal(option()?.currentValue, "default")
  })
}

test("推理强度仅修改当前会话，非法输入保留原值，配置文件保持不变", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-options-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const file = join(cwd, "config.toml")
  const config = '[model]\nid = "custom-model"\nprovider = "deepseek"\nthinkingLevel = "low"\n'
  await writeFile(file, config)
  const first = await AcpSession.create(cwd, cwd, client)
  t.after(() => first.dispose())
  const second = await AcpSession.create(cwd, cwd, client)
  t.after(() => second.dispose())
  const original = second.buildConfigOptions()
  const params = { sessionId: first.id, configId: "thinking_level" }
  const updated = await first.setConfigOption({ ...params, value: "high" })
  const expected = original.map((item) => item.id === params.configId ? { ...item, currentValue: "high" } : item)
  assert.deepEqual(updated.configOptions, expected)
  for (const invalid of [
    { ...params, value: "ultra" },
    { ...params, type: "boolean" as const, value: true },
    { ...params, configId: "unknown", value: "medium" },
  ]) {
    await assert.rejects(first.setConfigOption(invalid), { code: -32602 })
    assert.deepEqual(first.buildConfigOptions(), expected)
  }
  assert.deepEqual(second.buildConfigOptions(), original)
  assert.equal(await readFile(file, "utf8"), config)
})

test("相同工作目录的会话独立创建和释放", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-session-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configDir = join(root, "config")
  const cwd = join(root, "workspace")
  await mkdir(cwd)
  const createRuntime = t.mock.method(AgentRuntime, "create")
  const first = await AcpSession.create(cwd, configDir, client)
  const second = await AcpSession.create(cwd, configDir, client)
  try {
    const host = createRuntime.mock.calls[0]?.arguments[3]
    assert.ok(host instanceof AcpHost)
    assert.equal(host.sessionId, first.id)
    assert.ok(first.id)
    assert.notEqual(first.id, second.id)
    await first.dispose()
    await assert.rejects(first.prompt([{ type: "text", text: "已关闭" }]), /disposed/i)
    assert.match(await readFile(join(configDir, "config.toml"), "utf8"), /\[model\]/)
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
  }
})

async function createTextSession(t: TestContext, parts: string[], client: AcpClient) {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-session-prompt-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, "auth.toml"), '[deepseek]\napiKey = "test"')
  await writeFile(join(cwd, "config.toml"), '[model]\nid = "custom-model"\nprovider = "deepseek"\n')
  const session = await AcpSession.create(cwd, cwd, client)
  t.after(() => session.dispose())
  t.mock.method(globalThis, "fetch", async () => {
    const chunks = parts.map((content, index) => {
      const finish_reason = index === parts.length - 1 ? "stop" : null
      return JSON.stringify({ id: "reply", choices: [{ index: 0, finish_reason, delta: { content } }] })
    })
    return new Response(`data: ${chunks.join("\n\ndata: ")}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  return session
}

test("会话自动转发多轮文本增量，每条只发送一次", async (t) => {
  const calls: unknown[] = []
  const session = await createTextSession(t, ["甲", "乙"], {
    ...client,
    async notify(method: string, params: unknown) {
      calls.push([method, params])
    },
  })
  await session.prompt([{ type: "text", text: "第一轮" }])
  await session.prompt([{ type: "text", text: "第二轮" }])
  assert.deepEqual(
    calls,
    ["甲", "乙", "甲", "乙"].map((text) => [
      "session/update",
      { sessionId: session.id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
    ]),
  )
})

test("通知失败只终止当前 Run，同一会话可以重试并正常释放", async (t) => {
  const cause = new Error("连接已断开")
  let calls = 0
  const session = await createTextSession(t, ["甲"], {
    ...client,
    async notify() {
      if (++calls === 1) throw cause
    },
  })
  const prompt = [{ type: "text" as const, text: "开始" }]
  await assert.rejects(session.prompt(prompt), { message: "Failed to send session updates.", cause })
  assert.deepEqual(await session.prompt(prompt), { stopReason: "end_turn" })
  assert.equal(calls, 2)
})

test("通知收尾期间拒绝并发请求，prompt 和释放都等待通知完成", { timeout: 5000 }, async (t) => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  let started!: () => void
  const sending = new Promise<void>((resolve) => {
    started = resolve
  })
  const session = await createTextSession(t, ["甲"], {
    ...client,
    notify() {
      started()
      return pending
    },
  })
  const prompt = [{ type: "text" as const, text: "开始" }]
  let completed = false
  let disposed = false
  try {
    const result = session.prompt(prompt).then(() => {
      completed = true
    })
    await sending
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(completed, false)
    await assert.rejects(session.prompt(prompt), /already running/i)
    const closing = session.dispose().then(() => {
      disposed = true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(disposed, false)
    release()
    await Promise.all([result, closing])
  } finally {
    release()
  }
})

test("两个 Host 共享 Client 时分别绑定自己的会话 ID", async () => {
  const calls: unknown[] = []
  const shared = {
    ...client,
    async notify(method: string, params: unknown) {
      calls.push([method, params])
    },
  }
  const first = new AcpHost(shared, "first")
  const second = new AcpHost(shared, "second")
  const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } } as const
  await first.notify(update)
  await second.notify(update)
  assert.deepEqual(calls, [
    ["session/update", { sessionId: "first", update }],
    ["session/update", { sessionId: "second", update }],
  ])
})

test("无效工作目录在创建配置文件前被拒绝", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-session-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configDir = join(root, "config")
  const file = join(root, "file.txt")
  await writeFile(file, "")
  for (const cwd of [".", join(root, "missing"), file]) {
    await assert.rejects(AcpSession.create(cwd, configDir, client))
  }
  await assert.rejects(readFile(join(configDir, "config.toml")), { code: "ENOENT" })
})
