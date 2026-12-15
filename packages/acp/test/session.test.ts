import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { AcpAgent } from "../src/agent.ts"
import { AcpSession } from "../src/session.ts"

test("AcpAgent 只注册成功创建的会话，重复关闭只释放一次", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-agent-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(join(cwd, "config"))
  const dispose = t.mock.method(AcpSession.prototype, "dispose")
  await assert.rejects(agent.newSession({ cwd: ".", mcpServers: [] }))
  const first = await agent.newSession({ cwd, mcpServers: [] })
  const second = await agent.newSession({ cwd, mcpServers: [] })
  assert.notEqual(first.sessionId, second.sessionId)
  await Promise.all([agent.dispose(), agent.dispose()])
  assert.equal(dispose.mock.callCount(), 2)
  await assert.rejects(agent.newSession({ cwd, mcpServers: [] }))
})

test("关闭 AcpAgent 时等待正在创建的会话释放，且不返回失效 ID", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-closing-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(join(cwd, "config"))
  const dispose = t.mock.method(AcpSession.prototype, "dispose")
  const creating = assert.rejects(agent.newSession({ cwd, mcpServers: [] }))
  await agent.dispose()
  assert.equal(dispose.mock.callCount(), 1)
  await creating
})

test("会话创建失败由原请求报告，不导致并发关闭失败", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-closing-error-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const agent = new AcpAgent(cwd)
  const creating = assert.rejects(agent.newSession({ cwd: join(cwd, "missing"), mcpServers: [] }))
  await agent.dispose()
  await creating
})

test("相同工作目录的会话独立创建和释放", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-session-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configDir = join(root, "config")
  const cwd = join(root, "workspace")
  await mkdir(cwd)
  const first = await AcpSession.create(cwd, configDir)
  const second = await AcpSession.create(cwd, configDir)
  try {
    assert.ok(first.id)
    assert.notEqual(first.id, second.id)
    assert.notEqual(first.runtime, second.runtime)
    const firstSubscription = first.notifications$.subscribe()
    const subscription = second.notifications$.subscribe()
    await first.dispose()
    assert.ok(firstSubscription.closed)
    assert.ok(first.notifications$.subscribe().closed)
    assert.equal(subscription.closed, false)
    subscription.unsubscribe()
    assert.match(await readFile(join(configDir, "config.toml"), "utf8"), /\[model\]/)
  } finally {
    await Promise.all([first.dispose(), second.dispose()])
  }
})

test("会话通知携带自身 ID，多个订阅共享转换结果且不重放历史", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-session-prompt-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, "config.toml"), '[model]\nid = "custom-model"\nprovider = "deepseek"\napiKey = "test"\n')
  const session = await AcpSession.create(cwd, cwd)
  t.after(() => session.dispose())
  t.mock.method(globalThis, "fetch", async () => {
    const chunk = { id: "reply", choices: [{ index: 0, finish_reason: "stop", delta: { content: "你好" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  const first: unknown[] = []
  const second: unknown[] = []
  const subscription = session.notifications$.subscribe((notification) => first.push(notification))
  await session.runtime.prompt("第一次")
  session.notifications$.subscribe((notification) => second.push(notification))
  assert.deepEqual(second, [])
  await session.runtime.prompt("第二次")
  const expected = {
    sessionId: session.id,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } },
  }
  assert.deepEqual(first, [expected, expected])
  assert.deepEqual(second, [expected])
  assert.strictEqual(first[1], second[0])
  subscription.unsubscribe()
  await session.runtime.prompt("第三次")
  assert.equal(first.length, 2)
  assert.deepEqual(second, [expected, expected])
})

test("无效工作目录在创建配置文件前被拒绝", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-session-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configDir = join(root, "config")
  const file = join(root, "file.txt")
  await writeFile(file, "")
  for (const cwd of [".", join(root, "missing"), file]) {
    await assert.rejects(AcpSession.create(cwd, configDir))
  }
  await assert.rejects(readFile(join(configDir, "config.toml")), { code: "ENOENT" })
})
