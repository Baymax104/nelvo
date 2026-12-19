import type { HumanMessage, StreamOptions, ToolResult } from "@nelvo/llm"
import { Type } from "@sinclair/typebox"
import assert from "node:assert/strict"
import { test } from "node:test"
import { runAgentLoop } from "../src/loop.ts"
import type { AgentTool, LoopContext, LoopEvent } from "../src/types.ts"
import { createModelServer, deferred, testStream as stream } from "../test-support/model-server.ts"

const user: HumanMessage = { id: "user", role: "user", content: "执行任务" }
const parameters = Type.Object({ value: Type.Number() })

function createTool(name: string, overrides: Partial<AgentTool<typeof parameters>> = {}): AgentTool<typeof parameters> {
  return {
    name,
    description: name,
    parameters,
    executeMode: "parallel",
    execute: async (args) => ({ content: String(args.value) }),
    ...overrides,
  }
}

function results(events: LoopEvent[]): ToolResult[] {
  return events.flatMap((event) => (event.type === "tool_execute_end" ? [event.toolResult] : []))
}

test("Loop 只向模型传递生成参数和原始取消信号", async (t) => {
  const { model } = await createModelServer(t, () => ({ text: "完成" }))
  const signal = new AbortController().signal
  const calls: (StreamOptions | undefined)[] = []
  const options = { maxTurns: 1, thinkingLevel: "high" as const }
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [] },
    (model, context, params) => {
      calls.push(params)
      return stream(model, context, params)
    },
    () => {},
    options,
    signal,
  )
  assert.deepEqual(result, { finishReason: "completed" })
  assert.deepEqual(calls, [{ thinkingLevel: "high", signal }])
  assert.strictEqual(calls[0]?.signal, signal)
})

test("携带额外 apiKey 的兼容对象不能覆盖注入流的认证凭证", async (t) => {
  const { model } = await createModelServer(t, () => ({ text: "完成" }))
  const options = { maxTurns: 1, apiKey: "unexpected-key" }
  const calls: boolean[] = []
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [] },
    (model, context, params) => {
      calls.push(Object.hasOwn(params ?? {}, "apiKey"))
      return stream(model, context, params)
    },
    () => {},
    options,
  )
  assert.deepEqual(result, { finishReason: "completed" })
  assert.deepEqual(calls, [false])
})

test("Loop 文本完成时按顺序发送生命周期事件，不修改传入历史", async (t) => {
  const { model, requests } = await createModelServer(t, () => ({
    text: "你好",
  }))
  const events: LoopEvent[] = []
  const context: LoopContext = {
    systemPrompt: "助手",
    messages: [],
    tools: [],
  }
  const result = await runAgentLoop(
    user,
    model,
    context,
    stream,
    (event) => {
      events.push(event)
    },
  )
  assert.deepEqual(result, { finishReason: "completed" })
  assert.deepEqual(context.messages, [])
  assert.deepEqual(requests[0]?.messages, [
    { role: "system", content: "助手" },
    { role: "user", content: user.content },
  ])
  assert.deepEqual(
    events.map((event) => event.type),
    [
      "message_start",
      "message_end",
      "turn_start",
      "message_start",
      "message_update",
      "message_update",
      "message_update",
      "message_end",
      "turn_end",
    ],
  )
  assert.deepEqual(
    events.filter((event) => event.type === "message_update").map((event) => event.event.type),
    ["text_start", "text_delta", "text_end"],
  )
})

test("Loop 仅在工具结束事件中保留附加数据，按模型协议发送工具消息并隔离参数修改", async (t) => {
  const { model, requests } = await createModelServer(t, (_, index) =>
    index === 0 ? { calls: [{ name: "lookup", arguments: { value: 42 } }] } : { text: "已查询" },
  )
  const events: LoopEvent[] = []
  const tool = createTool("lookup", {
    execute: async (args, context) => {
      args.value = 99
      await context.onUpdate(0.5)
      return { content: "订单结果", data: { internal: true } }
    },
  })
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [tool] },
    stream,
    (event) => {
      events.push(event)
    },
  )
  assert.equal(result.finishReason, "completed")
  assert.deepEqual(
    requests[1]?.messages.map((message) => message.role),
    ["user", "assistant", "tool"],
  )
  assert.deepEqual(requests[1]?.messages.at(-1), {
    role: "tool",
    tool_call_id: "call-0-0",
    content: "订单结果",
  })
  assert.equal(events.filter((event) => event.type === "turn_start").length, 2)
  const start = events.find((event) => event.type === "tool_execute_start")
  assert.ok(start?.type === "tool_execute_start")
  assert.deepEqual(start.toolCall.arguments, { value: 42 })
  const progress = events.find((event) => event.type === "tool_execute_update")
  assert.ok(progress?.type === "tool_execute_update")
  assert.equal(progress.progress, 0.5)
  const end = events.find((event) => event.type === "tool_execute_end")
  assert.ok(end?.type === "tool_execute_end")
  assert.deepEqual(end.data, { internal: true })
  assert.equal("data" in end.toolResult, false)
  const toolMessage = events.find((event) => event.type === "message_end" && event.message.role === "tool")
  assert.ok(toolMessage?.type === "message_end")
  assert.deepEqual(toolMessage.message, end.toolResult)
  const turn = events.find((event) => event.type === "turn_end")
  assert.ok(turn?.type === "turn_end")
  assert.deepEqual(turn.toolResults, [end.toolResult])
  assert.deepEqual(
    events.filter((event) => event.type.startsWith("tool_execute")).map((event) => event.type),
    ["tool_execute_start", "tool_execute_update", "tool_execute_end"],
  )
  assert.deepEqual(
    events
      .filter((event) => event.type === "message_update")
      .slice(0, 3)
      .map((event) => event.event.type),
    ["toolcall_start", "toolcall_delta", "toolcall_end"],
  )
})

for (const decision of ["allow", "reject", "异常", "无效返回值", "授权期间取消"] as const) {
  test(`工具权限检查：${decision}`, { timeout: 5000 }, async (t) => {
    const controller = new AbortController()
    const { model, requests } = await createModelServer(t, (_, index) =>
      index === 0 ? { calls: [{ name: "lookup", arguments: { value: 42 } }] } : { text: "结束" },
    )
    let executed = 0
    const tool = createTool("lookup", {
      execute: async () => {
        executed++
        return { content: "已执行" }
      },
    })
    const events: LoopEvent[] = []
    const entered = deferred()
    const release = deferred()
    let received: AbortSignal | undefined
    const running = runAgentLoop(
      user,
      model,
      {
        systemPrompt: "",
        messages: [],
        tools: [tool],
        host: {
          requestPermission: async (_, signal) => {
            received = signal
            if (decision === "异常") throw new Error("授权失败")
            // 模拟无类型约束的宿主遗漏返回值。
            if (decision === "无效返回值") return undefined as never
            if (decision === "授权期间取消") {
              entered.resolve()
              await release.promise
              return "allow"
            }
            return decision
          },
        },
      },
      stream,
      (e) => {
        events.push(e)
      },
      undefined,
      controller.signal,
    )
    const cancelled = decision === "授权期间取消"
    if (cancelled) {
      await entered.promise
      controller.abort()
      release.resolve()
    }
    const result = await running
    assert.equal(received, controller.signal)
    assert.equal(executed, decision === "allow" ? 1 : 0)
    assert.equal(result.finishReason, cancelled ? "cancelled" : "completed")
    assert.equal(requests.length, cancelled ? 1 : 2)
    const outputs = results(events)
    assert.equal(outputs.length, 1)
    assert.equal(!!outputs[0]!.isError, decision !== "allow")
    if (decision === "reject") assert.match(requests[1]!.messages.at(-1)!.content, /Permission denied/)
  })
}

test("未知工具、参数校验失败和执行异常均返回错误结果，其他工具继续执行", async (t) => {
  const checked: string[] = []
  let invalidExecuted = false
  const tools = [
    createTool("invalid", {
      execute: async () => {
        invalidExecuted = true
        return { content: "错误" }
      },
    }),
    createTool("throws", {
      execute: async () => {
        throw "执行失败"
      },
    }),
    createTool("reported", {
      execute: async () => ({ content: "业务失败", isError: true }),
    }),
    createTool("ok"),
  ]
  const { model, requests } = await createModelServer(t, (_, index) =>
    index === 0
      ? {
          calls: [
            { name: "missing", arguments: {} },
            { name: "invalid", arguments: { value: "wrong" } },
            { name: "throws", arguments: { value: 1 } },
            { name: "reported", arguments: { value: 1 } },
            { name: "ok", arguments: { value: 2 } },
          ],
        }
      : { text: "结束" },
  )
  const events: LoopEvent[] = []
  const result = await runAgentLoop(
    user,
    model,
    {
      systemPrompt: "",
      messages: [],
      tools,
      host: {
        requestPermission: async (call) => {
          checked.push(call.name)
          return "allow"
        },
      },
    },
    stream,
    (event) => {
      events.push(event)
    },
  )
  assert.equal(result.finishReason, "completed")
  assert.equal(invalidExecuted, false)
  assert.deepEqual(checked.sort(), ["ok", "reported", "throws"])
  const outputs = results(events)
  assert.equal(outputs.length, 5)
  assert.match(outputs[0]!.content, /No such tool missing/)
  assert.ok(outputs[1]!.content.length > 0)
  assert.equal(outputs[2]!.content, "执行失败")
  assert.equal(outputs[3]!.content, "业务失败")
  assert.deepEqual(
    outputs.map((output) => !!output.isError),
    [true, true, true, true, false],
  )
  assert.equal(requests.length, 2)
  assert.equal(
    events.some((event) => event.type === "turn_retry"),
    false,
  )
})

test("全部并行工具可同时开始，结果消息仍按调用顺序排列", { timeout: 5000 }, async (t) => {
  const firstStarted = deferred()
  const secondFinished = deferred()
  const order: string[] = []
  const tools = [
    createTool("first", {
      execute: async () => {
        firstStarted.resolve()
        await secondFinished.promise
        order.push("first")
        return { content: "first" }
      },
    }),
    createTool("second", {
      execute: async () => {
        await firstStarted.promise
        order.push("second")
        secondFinished.resolve()
        return { content: "second" }
      },
    }),
  ]
  const { model } = await createModelServer(t, () => ({
    calls: tools.map((tool) => ({
      name: tool.name,
      arguments: { value: 1 },
    })),
  }))
  const events: LoopEvent[] = []
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools },
    stream,
    (event) => {
      events.push(event)
    },
    { maxTurns: 1 },
  )
  assert.deepEqual(order, ["second", "first"])
  const turn = events.find((event) => event.type === "turn_end")
  assert.ok(turn?.type === "turn_end")
  assert.deepEqual(
    turn.toolResults.map((output) => output.content),
    ["first", "second"],
  )
  assert.equal(result.finishReason, "maxTurns")
  assert.equal(events.at(-1)?.type, "turn_end")
})

test("同一批包含串行工具时，所有调用依次等待执行完成", async (t) => {
  const order: string[] = []
  const tools = ["parallel", "sequential", "parallel"].map((mode, index) =>
    createTool(`tool${index}`, {
      executeMode: mode as "parallel" | "sequential",
      execute: async () => {
        order.push(`start:${index}`)
        await Promise.resolve()
        order.push(`end:${index}`)
        return { content: String(index) }
      },
    }),
  )
  const { model, requests } = await createModelServer(t, () => ({
    calls: tools.map((tool) => ({ name: tool.name, arguments: { value: 1 } })),
  }))
  await runAgentLoop(user, model, { systemPrompt: "", messages: [], tools }, stream, () => {}, { maxTurns: 1 })
  assert.deepEqual(order, ["start:0", "end:0", "start:1", "end:1", "start:2", "end:2"])
  assert.equal(requests.length, 1)
})

for (const executeMode of ["parallel", "sequential"] as const) {
  test(`${executeMode} 工具收到当前 Run 的信号并在取消后完成清理`, async (t) => {
    const controller = new AbortController()
    const signals: (AbortSignal | undefined)[] = []
    const order: string[] = []
    const tool = createTool("lookup", {
      executeMode,
      execute: async ({ value }, { signal }) => {
        signals.push(signal)
        if (value === 2) controller.abort()
        await Promise.resolve()
        order.push("cleanup")
        signal?.throwIfAborted()
        return { content: "完成" }
      },
    })
    const { model, requests } = await createModelServer(t, () => ({
      calls: [1, 2].map((value) => ({ name: tool.name, arguments: { value } })),
    }))
    const result = await runAgentLoop(
      user,
      model,
      { systemPrompt: "", messages: [], tools: [tool] },
      stream,
      () => {},
      undefined,
      controller.signal,
    )
    assert.equal(signals.length, 2)
    for (const signal of signals) assert.equal(signal, controller.signal)
    assert.deepEqual(order, ["cleanup", "cleanup"])
    assert.deepEqual(result, { finishReason: "cancelled" })
    assert.equal(requests.length, 1)
  })
}

test("预先取消的 Run 不请求模型也不重试", async (t) => {
  const { model, requests } = await createModelServer(t, () => ({
    text: "意外请求",
  }))
  const events: LoopEvent[] = []
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [] },
    stream,
    (event) => {
      events.push(event)
    },
    undefined,
    AbortSignal.abort(),
  )
  assert.equal(requests.length, 0)
  assert.deepEqual(result, { finishReason: "cancelled" })
  assert.equal(events.some((event) => event.type === "turn_retry"), false)
})

for (const maxTurns of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  test(`maxTurns=${maxTurns} 在请求模型前终止`, async () => {
    const events: LoopEvent[] = []
    const result = await runAgentLoop(
      user,
      {
        id: "unused",
        provider: "test",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:1",
      },
      { systemPrompt: "", messages: [], tools: [] },
      stream,
      (event) => {
        events.push(event)
      },
      { maxTurns },
    )
    assert.equal(result.finishReason, "error")
    assert.match(result.error.message, /Max Turns/)
    assert.deepEqual(events, [])
  })
}

test("模型失败后使用相同历史重试，成功后正常完成", async (t) => {
  const { model, requests } = await createModelServer(t, (_, index) =>
    index === 0 ? { text: "不完整", finishReason: "length" } : { text: "完成" },
  )
  const events: LoopEvent[] = []
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [] },
    stream,
    (event) => {
      events.push(event)
    },
  )
  assert.equal(result.finishReason, "completed")
  assert.deepEqual(requests[0]?.messages, requests[1]?.messages)
  assert.deepEqual(
    events.filter((event) => event.type === "turn_retry"),
    [{ type: "turn_retry", retry: 1 }],
  )
  assert.equal(events.filter((event) => event.type === "message_end" && event.message.role === "assistant").length, 1)
})

test("连续失败最多重试五次，返回最后一次错误", async (t) => {
  const { model, requests } = await createModelServer(t, () => ({
    finishReason: "length",
  }))
  const events: LoopEvent[] = []
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [] },
    stream,
    (event) => {
      events.push(event)
    },
  )
  assert.equal(requests.length, 6)
  assert.equal(result.finishReason, "error")
  assert.match(result.error.message, /Stream denied/)
  assert.deepEqual(
    events.filter((event) => event.type === "turn_retry").map((event) => event.retry),
    [1, 2, 3, 4, 5],
  )
})

test("成功完成工具轮次后重置重试次数", async (t) => {
  const { model, requests } = await createModelServer(t, (_, index) => {
    if (index === 5) {
      return { calls: [{ name: "ok", arguments: { value: 1 } }] }
    }
    if (index === 11) {
      return { text: "完成" }
    }
    return { finishReason: "length" }
  })
  const result = await runAgentLoop(
    user,
    model,
    { systemPrompt: "", messages: [], tools: [createTool("ok")] },
    stream,
    () => {},
  )
  assert.equal(result.finishReason, "completed")
  assert.equal(requests.length, 12)
})
