import assert from "node:assert/strict"
import { test } from "node:test"
import { Type } from "@sinclair/typebox"
import type { Message } from "@nelvo/llm"
import { Agent } from "../src/agent.ts"
import type { AgentConfig, AgentEvent, AgentTool } from "../src/types.ts"
import { createModelServer, deferred } from "../test-support/model-server.ts"

function config(model: AgentConfig["model"]): AgentConfig {
    return { model, systemPrompt: "初始提示词", tools: [], options: { apiKey: "test", thinkingLevel: "low" } }
}

test("Agent 跨 prompt 保留历史，每次用户消息和 run 使用独立 ID", async t => {
    const { model, requests } = await createModelServer(t, (_, index) => ({ text: `答复${index}` }))
    const initial: Message[] = [{ id: "initial", role: "user", content: "历史消息" }]
    const agent = new Agent(config(model), initial)
    const events: AgentEvent[] = []
    agent.subscribe(event => { events.push(event) })
    await agent.prompt("第一问")
    await agent.prompt("第二问")
    assert.deepEqual(requests[1]?.messages.map(message => message.content),
        ["初始提示词", "历史消息", "第一问", "答复0", "第二问"])
    assert.deepEqual(requests[1]?.messages.find(message => message.role === "assistant"),
        { role: "assistant", content: "答复0" })
    const starts = events.filter(event => event.type === "run_start")
    assert.equal(starts.length, 2)
    assert.notEqual(starts[0]!.runId, starts[1]!.runId)
    const userEvents = events.filter(event => event.type === "message_end" && event.message.role === "user")
    assert.equal(userEvents.length, 2)
    for (const [index, event] of userEvents.entries()) {
        assert.ok(event.type === "message_end" && event.message.role === "user")
        assert.ok(event.message.id)
        assert.equal(event.runId, starts[index]!.runId)
    }
    assert.ok(userEvents[0]?.type === "message_end" && userEvents[0].message.role === "user")
    assert.ok(userEvents[1]?.type === "message_end" && userEvents[1].message.role === "user")
    assert.notEqual(userEvents[0].message.id, userEvents[1].message.id)
    const split = events.findIndex(event => event.type === "run_start" && event.runId === starts[1]!.runId)
    assert.ok(events.slice(0, split).every(event => "runId" in event && event.runId === starts[0]!.runId))
    assert.ok(events.slice(split).every(event => "runId" in event && event.runId === starts[1]!.runId))
})

test("Agent 运行中拒绝并发 prompt，完成后可再次运行", { timeout: 5000 }, async t => {
    const entered = deferred()
    const release = deferred()
    const { model, requests } = await createModelServer(t, async (_, index) => {
        if (index === 0) {
            entered.resolve()
            await release.promise
        }
        return { text: "完成" }
    })
    const agent = new Agent(config(model))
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
    assert.equal(requests[1]?.messages.some(message => message.content === "并发问题"), false)
})

test("Agent 错误结束后释放运行状态，允许修正配置再运行", async t => {
    const { model, requests } = await createModelServer(t, () => ({ text: "恢复" }))
    const agent = new Agent({ ...config(model), options: { apiKey: "test", maxTurns: 0 } })
    const events: AgentEvent[] = []
    agent.subscribe(event => { events.push(event) })
    await agent.prompt("无效运行")
    assert.equal(events.at(-1)?.type, "error")
    assert.equal(requests.length, 0)
    await agent.configure().setMaxTurns(1).apply()
    await agent.prompt("恢复运行")
    assert.equal(events.at(-1)?.type, "run_end")
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.messages.some(message => message.content === "无效运行"), false)
})

test("多个配置 Builder 应用到最新配置，读取和事件快照均隔离配置容器", async t => {
    const { model, requests } = await createModelServer(t, () => ({ text: "完成" }))
    const tool: AgentTool = {
        name: "lookup", description: "查询", parameters: Type.Object({}), executeMode: "parallel",
        execute: async () => ({ content: "结果" }),
    }
    const agent = new Agent({ ...config(model), tools: [tool] })
    const snapshots: AgentConfig[] = []
    agent.subscribe(event => {
        if (event.type !== "config_update") {
            return
        }
        snapshots.push(event.config)
        event.config.model.id = "污染模型"
        event.config.options.thinkingLevel = "污染档位"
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
    current.options.thinkingLevel = "修改快照档位"
    current.tools.length = 0
    await agent.prompt("问题")
    assert.equal(requests[0]?.model, model.id)
    assert.deepEqual(requests[0]?.tools.map(tool => tool.function.name), ["lookup"])
    assert.equal(requests[0]?.messages[0]?.content, "新提示词")
    assert.equal(requests[0]?.reasoning_effort, "high")
    assert.notEqual(snapshots[0]?.model, snapshots[1]?.model)
})

test("运行期间更新配置和工具，从下一次 run 生效", async t => {
    let executed = 0
    const parameters = Type.Object({})
    const tool: AgentTool<typeof parameters> = {
        name: "original", description: "原工具", parameters, executeMode: "parallel",
        execute: async () => { executed++; return { content: "原工具结果" } },
    }
    const { model, requests } = await createModelServer(t, (_, index) => index === 0
        ? { calls: [{ name: "original", arguments: {} }] } : { text: "完成" })
    const agent = new Agent({ ...config(model), tools: [tool] })
    let changed = false
    agent.subscribe(async event => {
        if (event.type === "run_start" && !changed) {
            changed = true
            await agent.configure().setSystemPrompt("新提示词").setTools([])
                .setOptions({ thinkingLevel: "high" }).apply()
        }
    })
    await agent.prompt("第一问")
    await agent.prompt("第二问")
    assert.equal(executed, 1)
    assert.equal(requests.length, 3)
    for (const request of requests.slice(0, 2)) {
        assert.equal(request.messages[0]?.content, "初始提示词")
        assert.deepEqual(request.tools.map(tool => tool.function.name), ["original"])
        assert.equal(request.reasoning_effort, "low")
    }
    assert.equal(requests[2]?.messages[0]?.content, "新提示词")
    assert.deepEqual(requests[2]?.tools, [])
    assert.equal(requests[2]?.reasoning_effort, "high")
})

test("订阅者失败不影响 Agent，取消订阅后不再接收事件", async t => {
    const { model } = await createModelServer(t, () => ({ text: "完成" }))
    const agent = new Agent(config(model))
    agent.subscribe(() => { throw new Error("监听失败") })
    const received: AgentEvent[] = []
    const unsubscribe = agent.subscribe(event => { received.push(event) })
    await agent.prompt("第一问")
    assert.equal(received.at(-1)?.type, "run_end")
    const count = received.length
    unsubscribe()
    await agent.prompt("第二问")
    assert.equal(received.length, count)
})
