import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { Agent, type AgentEvent, type AgentRunEvent } from "../src/index.ts"
import { createModelServer, testStream as stream, type Reply } from "../test-support/model-server.ts"

async function setup(t: TestContext, reply: Reply = { text: "完成" }) {
  const { model, requests } = await createModelServer(t, () => reply)
  const agent = new Agent({ model, tools: [], systemPrompt: "", options: { maxTurns: 1 } }, stream)
  t.after(() => agent.dispose())
  return { agent, requests }
}

for (const reason of ["completed", "maxTurns", "cancelled", "error"] as const) {
  test(`Run 以 ${reason} 结束时，独立流与全局流一致且先发送唯一的结果再完成`, async (t) => {
    const { agent } = await setup(t, {
      ...(reason === "maxTurns" && { calls: [{ name: "unknown", arguments: {} }] }),
      ...(reason === "error" && { finishReason: "length" }),
    })
    const run = agent.createRun("执行")
    const global: AgentEvent[] = []
    const local: AgentRunEvent[] = []
    const subscription = agent.events$.subscribe((event) => global.push(event))
    let completedAt = -1
    run.events$.subscribe({
      next(event) {
        local.push(event)
      },
      complete() {
        completedAt = local.length
      },
    })
    const running = run.start()
    if (reason === "cancelled") run.cancel()
    const result = await running
    assert.equal(result.finishReason, reason)
    assert.deepEqual(local[0], { type: "run_start", runId: run.id })
    assert.deepEqual(local.at(-1), { type: "run_end", runId: run.id, ...result })
    assert.equal(local.filter((event) => event.type === "run_start").length, 1)
    assert.equal(local.filter((event) => event.type === "run_end").length, 1)
    assert.ok(local.every((event) => event.runId === run.id))
    assert.equal(completedAt, local.length)
    assert.deepEqual(local, global)
    assert.equal(subscription.closed, false)
  })
}

test("并发启动失败只终止被拒绝的 Run，重复启动不打断原运行", async (t) => {
  const { agent, requests } = await setup(t)
  const first = agent.createRun("先执行")
  const second = agent.createRun("并发")
  const active = first.events$.subscribe()
  let failure: unknown
  const refused = second.events$.subscribe({ error: (error) => { failure = error } })
  const running = first.start()
  await assert.rejects(first.start(), /already started/i)
  await assert.rejects(second.start(), /already running/i)
  assert.ok(failure instanceof Error)
  assert.match(failure.message, /already running/i)
  assert.ok(refused.closed)
  assert.equal(active.closed, false)
  assert.deepEqual(await running, { finishReason: "completed" })
  assert.ok(active.closed)
  await assert.rejects(first.start(), /already started/i)
  await assert.rejects(second.start(), /already started/i)
  assert.equal(requests.length, 1)
})

test("创建 Run 不占用 Agent，启动时读取历史，旧 Run 无法取消新运行", async (t) => {
  const { agent, requests } = await setup(t)
  const next = agent.createRun("第二问")
  const first = agent.createRun("第一问")
  assert.notEqual(first.id, next.id)
  assert.deepEqual(await first.start(), { finishReason: "completed" })
  const running = next.start()
  first.cancel()
  assert.deepEqual(await running, { finishReason: "completed" })
  assert.deepEqual(requests[1]?.messages.filter((m) => m.role === "user").map((m) => m.content), ["第一问", "第二问"])
})

test("Agent 释放后启动预先创建的 Run，独立流与调用方收到同一个错误", async (t) => {
  const { agent, requests } = await setup(t)
  const run = agent.createRun("过期")
  let failure: unknown
  const subscription = run.events$.subscribe({ error: (error) => { failure = error } })
  await agent.dispose()
  await assert.rejects(run.start(), (error) => error === failure && error instanceof Error && /disposed/i.test(error.message))
  assert.ok(subscription.closed)
  assert.equal(requests.length, 0)
})
