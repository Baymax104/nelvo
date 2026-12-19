import { createStream, MemoryAuthStorage, type Message, type StreamFunction } from "@nelvo/llm"
import { Type } from "@sinclair/typebox"
import assert from "node:assert/strict"
import { test } from "node:test"
import { map } from "rxjs"
import { Agent } from "../src/agent.ts"
import type { AgentConfig, AgentEvent, AgentTool } from "../src/types.ts"
import { createModelServer, deferred, testStream as stream } from "../test-support/model-server.ts"

function config(model: AgentConfig["model"]): AgentConfig {
  return {
    model,
    systemPrompt: "初始提示词",
    tools: [],
    options: { thinkingLevel: "low" },
  }
}

test("注入的流在每轮读取最新凭证，配置快照不包含执行依赖", async (t) => {
  const { model } = await createModelServer(t, () => ({ text: "完成" }))
  const auth = new MemoryAuthStorage()
  const lookup = t.mock.method(auth, "getApiKey")
  const agent = new Agent({ ...config(model), options: {} }, createStream({ auth }))
  t.after(() => agent.dispose())
  for (const key of ["first", "second"]) {
    await auth.setApiKey(model.provider, key)
    assert.deepEqual(await agent.prompt("继续"), { finishReason: "completed" })
  }
  assert.deepEqual(await Promise.all(lookup.mock.calls.map((call) => call.result)), ["first", "second"])
  assert.equal(Object.hasOwn(agent.config, "stream"), false)
  assert.deepEqual(agent.config.options, {})
})

test("注入流收到 Run 取消信号并停止重试", { timeout: 3000 }, async (t) => {
  const started = deferred()
  let calls = 0
  const custom: StreamFunction = async function* (_, context, options) {
    calls++
    const signal = options?.signal
    assert.ok(signal)
    assert.equal(Object.hasOwn(context, "stream"), false)
    yield { type: "start" }
    started.resolve()
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
    signal.throwIfAborted()
  }
  const agent = new Agent(config({ id: "m", provider: "p", api: "openai-completions", baseUrl: "" }), custom)
  t.after(() => agent.dispose())
  const result = agent.prompt("开始")
  await started.promise
  agent.cancel()
  assert.deepEqual(await result, { finishReason: "cancelled" })
  assert.equal(calls, 1)
})

test("所有重试使用注入流并保留最终错误", async (t) => {
  const cause = new Error("模型调用失败")
  let calls = 0
  const custom: StreamFunction = async function* () {
    calls++
    yield Promise.reject(cause)
  }
  const agent = new Agent(config({ id: "m", provider: "p", api: "openai-completions", baseUrl: "" }), custom)
  t.after(() => agent.dispose())
  const result = await agent.prompt("开始")
  assert.equal(result.finishReason, "error")
  assert.equal(result.error, cause)
  assert.equal(calls, 6)
})

test("空闲 Agent 销毁后关闭事件流，拒绝新执行和未提交的配置", async (t) => {
  const { model } = await createModelServer(t, () => ({ text: "未使用" }))
  const agent = new Agent(config(model), stream)
  const builder = agent.configure().setSystemPrompt("过期配置")
  const subscription = agent.events$.subscribe()
  await agent.dispose()
  assert.ok(subscription.closed)
  assert.ok(agent.events$.subscribe().closed)
  await assert.rejects(agent.prompt("继续"), /disposed/i)
  await assert.rejects(builder.apply(), /disposed/i)
  assert.equal(agent.config.systemPrompt, "初始提示词")
})

test("从 run_start 销毁 Agent 时先发送取消结果，再完成事件流", async (t) => {
  const { model, requests } = await createModelServer(t, () => ({ text: "未使用" }))
  const agent = new Agent(config(model), stream)
  const order: string[] = []
  let closing: Promise<void> | undefined
  agent.events$.subscribe({
    next(event) {
      if (event.type === "run_start") closing = agent.dispose().then(() => { order.push("disposed") })
      if (event.type === "run_end") order.push(event.finishReason)
    },
    complete() {
      order.push("complete")
    },
  })
  const run = agent.prompt("取消")
  assert.ok(closing)
  await Promise.all([closing, agent.dispose()])
  assert.deepEqual(order, ["cancelled", "complete", "disposed"])
  assert.equal((await run).finishReason, "cancelled")
  assert.equal(requests.length, 0)
})

test("Agent 跨 prompt 保留历史，每次用户消息和 run 使用独立 ID", async (t) => {
  const { model, requests } = await createModelServer(t, (_, index) => ({
    text: `答复${index}`,
  }))
  const initial: Message[] = [{ id: "initial", role: "user", content: "历史消息" }]
  const agent = new Agent(config(model), stream, initial)
  const events: AgentEvent[] = []
  agent.events$.subscribe((event) => {
    events.push(event)
  })
  await agent.prompt("第一问")
  await agent.prompt("第二问")
  assert.deepEqual(
    requests[1]?.messages.map((message) => message.content),
    ["初始提示词", "历史消息", "第一问", "答复0", "第二问"],
  )
  assert.deepEqual(
    requests[1]?.messages.find((message) => message.role === "assistant"),
    { role: "assistant", content: "答复0" },
  )
  const starts = events.filter((event) => event.type === "run_start")
  assert.equal(starts.length, 2)
  assert.notEqual(starts[0]!.runId, starts[1]!.runId)
  const userEvents = events.filter((event) => event.type === "message_end" && event.message.role === "user")
  assert.equal(userEvents.length, 2)
  for (const [index, event] of userEvents.entries()) {
    assert.ok(event.type === "message_end" && event.message.role === "user")
    assert.ok(event.message.id)
    assert.equal(event.runId, starts[index]!.runId)
  }
  assert.ok(userEvents[0]?.type === "message_end" && userEvents[0].message.role === "user")
  assert.ok(userEvents[1]?.type === "message_end" && userEvents[1].message.role === "user")
  assert.notEqual(userEvents[0].message.id, userEvents[1].message.id)
  const split = events.findIndex((event) => event.type === "run_start" && event.runId === starts[1]!.runId)
  assert.ok(events.slice(0, split).every((event) => "runId" in event && event.runId === starts[0]!.runId))
  assert.ok(events.slice(split).every((event) => "runId" in event && event.runId === starts[1]!.runId))
})

test("Agent 在工具续跑、跨 run 和 JSON 恢复后保留 Responses 协议数据", { timeout: 5000 }, async (t) => {
  const model: AgentConfig["model"] = {
    id: "test-model",
    provider: "openai",
    api: "openai-responses",
    baseUrl: "https://example.invalid/v1",
  }
  const reasoning = {
    type: "reasoning",
    id: "rs_1",
    summary: [],
    encrypted_content: "encrypted-reasoning",
  }
  const call = {
    type: "function_call",
    id: "fc_1",
    call_id: "call_1",
    name: "lookup",
    arguments: "{}",
  }
  const reply = (id: string, text: string) => ({
    type: "message",
    id,
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [{ type: "output_text", text, annotations: [] }],
  })
  const outputs = [
    [reasoning, call],
    [reply("msg_2", "查询完成")],
    [reply("msg_3", "再次确认")],
    [reply("msg_4", "恢复完成")],
  ]
  const requests: { input: unknown[] }[] = []
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), `${model.baseUrl}/responses`)
    const output = outputs[requests.length]
    assert.ok(output, "不应发出额外请求")
    requests.push(JSON.parse(String(init?.body)))
    const event = {
      type: "response.completed",
      sequence_number: 0,
      response: {
        id: `resp_${requests.length}`,
        status: "completed",
        output,
      },
    }
    return new Response(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  const tool: AgentTool = {
    name: "lookup",
    description: "查询",
    parameters: Type.Object({}),
    executeMode: "parallel",
    execute: async () => ({ content: "订单已发货" }),
  }
  const agentConfig = { ...config(model), tools: [tool] }
  const agent = new Agent(agentConfig, stream)
  const history: Message[] = []
  agent.events$.subscribe((event) => {
    if (event.type === "message_end") history.push(event.message)
  })

  await agent.prompt("查询订单")
  const firstInput = [
    { role: "user", content: "查询订单" },
    ...outputs[0]!,
    { type: "function_call_output", call_id: "call_1", output: "订单已发货" },
  ]
  assert.deepEqual(requests[1]?.input, firstInput)

  await agent.prompt("再确认一下")
  const secondInput = [...firstInput, ...outputs[1]!, { role: "user", content: "再确认一下" }]
  assert.deepEqual(requests[2]?.input, secondInput)

  const restored = new Agent(agentConfig, stream, JSON.parse(JSON.stringify(history)) as Message[])
  await restored.prompt("恢复会话")
  assert.deepEqual(requests[3]?.input, [...secondInput, ...outputs[2]!, { role: "user", content: "恢复会话" }])
  assert.equal(requests.length, 4)
})

for (const phase of ["保存工具调用后", "工具启动时", "第二个工具执行中"]) {
  test(`Agent 在最后一轮${phase}取消，跳过剩余工具并补齐历史`, async (t) => {
    const calls = Array.from({ length: 3 }, () => ({
      name: "lookup",
      arguments: {},
    }))
    const { model, requests } = await createModelServer(t, (_, i) => (i === 0 ? { calls } : { text: "恢复" }))
    let executed = 0
    const tool: AgentTool = {
      name: "lookup",
      description: "查询",
      parameters: Type.Object({}),
      executeMode: "sequential",
      async execute(_, { signal }) {
        if (++executed === 2) agent.cancel()
        signal?.throwIfAborted()
        return { content: "成功" }
      },
    }
    const agent = new Agent({
      ...config(model),
      tools: [tool],
      options: { maxTurns: 1 },
    }, stream)
    const results: Message[] = []
    const subscription = agent.events$.subscribe((event) => {
      if (event.type === "message_end") {
        if (event.message.role === "assistant" && phase === "保存工具调用后") agent.cancel()
        if (event.message.role === "tool") results.push(event.message)
      }
      if (event.type === "tool_execute_start" && phase === "工具启动时") agent.cancel()
    })
    assert.deepEqual(await agent.prompt("查询"), { finishReason: "cancelled" })
    subscription.unsubscribe()
    assert.equal(executed, phase === "第二个工具执行中" ? 2 : 0)
    assert.equal(results.length, 3)
    for (const [i, result] of results.entries()) {
      assert.equal(result.role, "tool")
      if (executed && i === 0) assert.equal(result.content, "成功")
      else assert.equal(result.isError, true)
    }
    assert.deepEqual(await agent.prompt("继续"), { finishReason: "completed" })
    const history = requests[1]?.messages.filter((m) => m.role === "tool")
    assert.deepEqual(
      history?.map((m) => m.tool_call_id),
      ["call-0-0", "call-0-1", "call-0-2"],
    )
  })
}

for (const phase of ["等待响应", "流式输出"]) {
  test(`Agent 在${phase}时取消，只结束一次且能再次运行`, { timeout: 5000 }, async (t) => {
    const entered = deferred()
    const release = deferred()
    const { model, requests } = await createModelServer(t, async (_, index) => {
      if (index === 0 && phase === "等待响应") {
        entered.resolve()
        await release.promise
      }
      return { text: index === 0 ? "未完成" : "恢复" }
    })
    const agent = new Agent(config(model), stream)
    agent.cancel()
    const events: AgentEvent[] = []
    const subscription = agent.events$.subscribe((event) => {
      events.push(event)
      if (phase === "流式输出" && event.type === "message_update" && event.event.type === "text_delta") {
        agent.cancel()
      }
    })
    try {
      const running = agent.prompt("第一问")
      if (phase === "等待响应") {
        await entered.promise
        agent.cancel()
      }
      const result = await running
      assert.deepEqual(result, { finishReason: "cancelled" })
      const start = events[0]
      assert.equal(start?.type, "run_start")
      assert.deepEqual(
        events.filter((e) => e.type === "run_end" || e.type === "turn_retry"),
        [{ type: "run_end", runId: start.runId, ...result }],
      )
      assert.equal(events.at(-1)?.type, "run_end")
      assert.equal(requests.length, 1)
    } finally {
      release.resolve()
      subscription.unsubscribe()
    }
    assert.deepEqual(await agent.prompt("第二问"), {
      finishReason: "completed",
    })
    assert.equal(requests.length, 2)
    assert.equal(
      requests[1]?.messages.some((m) => m.content === "未完成"),
      false,
    )
  })
}

test("Agent 运行中拒绝并发 prompt，完成后可再次运行", { timeout: 5000 }, async (t) => {
  const entered = deferred()
  const release = deferred()
  const { model, requests } = await createModelServer(t, async (_, index) => {
    if (index === 0) {
      entered.resolve()
      await release.promise
    }
    return { text: "完成" }
  })
  const agent = new Agent(config(model), stream)
  const running = agent.prompt("第一问")
  try {
    await entered.promise
    await assert.rejects(agent.prompt("并发问题"), /already running/)
    assert.equal(requests.length, 1)
  } finally {
    release.resolve()
    await running
  }
  await agent.prompt("第二问")
  assert.equal(requests.length, 2)
  assert.equal(
    requests[1]?.messages.some((message) => message.content === "并发问题"),
    false,
  )
})

test("Agent 错误结束后释放运行状态，允许修正配置再运行", async (t) => {
  const { model, requests } = await createModelServer(t, () => ({
    text: "恢复",
  }))
  const agent = new Agent({
    ...config(model),
    options: { maxTurns: 0 },
  }, stream)
  const events: AgentEvent[] = []
  agent.events$.subscribe((event) => {
    events.push(event)
  })
  const failed = await agent.prompt("无效运行")
  assert.equal(failed.finishReason, "error")
  assert.match(failed.error.message, /Max Turns/)
  const start = events[0]
  assert.equal(start?.type, "run_start")
  assert.deepEqual(events.at(-1), {
    type: "run_end",
    runId: start.runId,
    ...failed,
  })
  assert.equal(requests.length, 0)
  await agent.configure().setMaxTurns(1).apply()
  const recovered = await agent.prompt("恢复运行")
  assert.equal(recovered.finishReason, "completed")
  assert.equal(events.at(-1)?.type, "run_end")
  assert.equal(requests.length, 1)
  assert.equal(
    requests[0]?.messages.some((message) => message.content === "无效运行"),
    false,
  )
})

test("多个配置 Builder 应用到最新配置，读取和事件快照均隔离配置容器", async (t) => {
  const { model, requests } = await createModelServer(t, () => ({
    text: "完成",
  }))
  const tool: AgentTool = {
    name: "lookup",
    description: "查询",
    parameters: Type.Object({}),
    executeMode: "parallel",
    execute: async () => ({ content: "结果" }),
  }
  const agent = new Agent({ ...config(model), tools: [tool] }, stream)
  const snapshots: AgentConfig[] = []
  agent.events$.subscribe((event) => {
    if (event.type !== "config_update") {
      return
    }
    snapshots.push(event.config)
    event.config.model.id = "污染模型"
    event.config.options.thinkingLevel = "medium"
    event.config.tools.length = 0
  })
  const first = agent.configure().setSystemPrompt("新提示词")
  const second = agent.configure().setOptions({ thinkingLevel: "high" })
  await first.apply()
  await second.apply()
  assert.equal(snapshots.length, 2)
  assert.equal(snapshots[0]?.options.maxTurns, undefined)
  const current = agent.config
  assert.equal(current.systemPrompt, "新提示词")
  assert.equal(current.options.thinkingLevel, "high")
  current.model.id = "修改快照模型"
  current.options.thinkingLevel = "max"
  current.tools.length = 0
  await agent.prompt("问题")
  assert.equal(requests[0]?.model, model.id)
  assert.deepEqual(
    requests[0]?.tools.map((tool) => tool.function.name),
    ["lookup"],
  )
  assert.equal(requests[0]?.messages[0]?.content, "新提示词")
  assert.equal(requests[0]?.reasoning_effort, "high")
  assert.notEqual(snapshots[0]?.model, snapshots[1]?.model)
})

test("运行期间更新配置和工具，从下一次 run 生效", async (t) => {
  let executed = 0
  const parameters = Type.Object({})
  const tool: AgentTool<typeof parameters> = {
    name: "original",
    description: "原工具",
    parameters,
    executeMode: "parallel",
    execute: async () => {
      executed++
      return { content: "原工具结果" }
    },
  }
  const { model, requests } = await createModelServer(t, (_, index) =>
    index === 0 ? { calls: [{ name: "original", arguments: {} }] } : { text: "完成" },
  )
  const agent = new Agent({ ...config(model), tools: [tool] }, stream)
  let change: Promise<void> | undefined
  agent.events$.subscribe((event) => {
    if (event.type === "run_start" && !change) {
      change = agent.configure().setSystemPrompt("新提示词").setTools([]).setOptions({ thinkingLevel: "high" }).apply()
    }
  })
  await agent.prompt("第一问")
  assert.ok(change)
  await change
  await agent.prompt("第二问")
  assert.equal(executed, 1)
  assert.equal(requests.length, 3)
  for (const request of requests.slice(0, 2)) {
    assert.equal(request.messages[0]?.content, "初始提示词")
    assert.deepEqual(
      request.tools.map((tool) => tool.function.name),
      ["original"],
    )
    assert.equal(request.reasoning_effort, "low")
  }
  assert.equal(requests[2]?.messages[0]?.content, "新提示词")
  assert.deepEqual(requests[2]?.tools, [])
  assert.equal(requests[2]?.reasoning_effort, "high")
})

test("派生流错误由该订阅处理，其他订阅可继续接收并独立取消", async (t) => {
  const { model } = await createModelServer(t, () => ({ text: "完成" }))
  const agent = new Agent(config(model), stream)
  const errors: unknown[] = []
  const failure = new Error("转换失败")
  agent.events$
    .pipe(map(() => {
      throw failure
    }))
    .subscribe({ error: (error) => errors.push(error) })
  const received: AgentEvent[] = []
  const subscription = agent.events$.subscribe((event) => {
    received.push(event)
  })
  await agent.prompt("第一问")
  assert.deepEqual(errors, [failure])
  assert.equal(received.at(-1)?.type, "run_end")
  const count = received.length
  subscription.unsubscribe()
  subscription.unsubscribe()
  await agent.prompt("第二问")
  assert.equal(received.length, count)
})
