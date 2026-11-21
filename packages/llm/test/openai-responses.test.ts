import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { Type } from "@sinclair/typebox"
import { stream, type Context, type Model, type StreamEvent } from "../src/index.ts"


const model: Model = {
    id: "test-model", provider: "openai", api: "openai-responses", baseUrl: "https://example.invalid/v1",
}
const context: Context = {
    systemPrompt: "帮助用户",
    messages: [{id: "question", role: "user", content: "查询订单"}],
    tools: [],
}

type ResponseEvent = {type: string; [key: string]: unknown}

function mockResponses(t: TestContext, ...responses: ResponseEvent[][]) {
    const requests: Record<string, unknown>[] = []
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
        assert.equal(String(url), `${model.baseUrl}/responses`)
        assert.equal(init?.method, "POST")
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key")
        const events = responses[requests.length]
        assert.ok(events, "应当发出预期的模型请求")
        requests.push(JSON.parse(String(init?.body)))
        const body = events.map((event, index) =>
            `event: ${event.type}\ndata: ${JSON.stringify({...event, sequence_number: index})}\n\n`,
        ).join("")
        return new Response(body, {headers: {"content-type": "text/event-stream"}})
    })
    return requests
}

function completed(id: string, ...output: unknown[]): ResponseEvent {
    return {type: "response.completed", response: {id, status: "completed", output}}
}

function message(id: string, text: string, phase: "commentary" | "final_answer" = "final_answer") {
    return {
        type: "message", id, status: "completed", role: "assistant", phase,
        content: [{type: "output_text", text, annotations: []}],
    }
}

async function collect(input: Context, thinkingLevel?: string, selectedModel = model) {
    const events: StreamEvent[] = []
    for await (const event of stream(selectedModel, input, {apiKey: "test-key", thinkingLevel})) {
        events.push(event)
    }
    return events
}

test("Responses 逐步发送文本和拒绝说明，使用模型默认生成参数", async t => {
    const reply = message("msg_1", "你好")
    const refusal = {type: "refusal", refusal: "无法继续"}
    const requests = mockResponses(t, [
        {type: "response.created", response: {id: "resp_1"}},
        {type: "response.output_text.delta", output_index: 1, content_index: 0, delta: "你"},
        {type: "response.output_text.delta", output_index: 1, content_index: 0, delta: "好"},
        {type: "response.refusal.delta", output_index: 1, content_index: 1, delta: refusal.refusal},
        completed("resp_1", {type: "reasoning", id: "rs_1", summary: []}, {
            ...reply, content: [...reply.content, refusal],
        }),
    ])
    const events = await collect(context, "   ")
    assert.deepEqual(events.slice(0, -1), [
        {type: "start"},
        {type: "text_start", contentIndex: 0},
        {type: "text_delta", contentIndex: 0, delta: "你"},
        {type: "text_delta", contentIndex: 0, delta: "好"},
        {type: "text_start", contentIndex: 1},
        {type: "text_delta", contentIndex: 1, delta: "无法继续"},
        {type: "text_end", contentIndex: 0, content: "你好"},
        {type: "text_end", contentIndex: 1, content: "无法继续"},
    ])
    const done = events.at(-1)
    assert.ok(done?.type === "done")
    assert.deepEqual(done.message, {
        id: "resp_1", role: "assistant",
        content: [{type: "text", text: "你好"}, {type: "text", text: "无法继续"}],
    })
    assert.deepEqual(requests, [{
        model: model.id, instructions: "帮助用户", input: [{role: "user", content: "查询订单"}],
        tools: [], include: ["reasoning.encrypted_content"], store: false, stream: true,
    }])
})

test("Responses 按 call_id 组装并行工具调用，续跑时重放输出项和加密推理", async t => {
    const parameters = Type.Object({orderId: Type.Optional(Type.String())})
    const tool = {name: "lookup", description: "查询订单", parameters}
    const query = {...context, tools: [tool]}
    const reasoning = {type: "reasoning", id: "rs_2", summary: []}
    const encryptedReasoning = {...reasoning, encrypted_content: "encrypted-reasoning"}
    const commentary = message("msg_2", "开始查询", "commentary")
    const first = {type: "function_call", id: "fc_1", call_id: "call_1", name: tool.name, arguments: '{"orderId":"1"}'}
    const second = {...first, id: "fc_2", call_id: "call_2", arguments: '{"orderId":"2"}'}
    const requests = mockResponses(t, [
        {type: "response.output_item.done", output_index: 0, item: encryptedReasoning},
        {type: "response.output_text.delta", output_index: 1, content_index: 0, delta: "开始查询"},
        {type: "response.output_item.added", output_index: 2, item: {...first, arguments: ""}},
        {type: "response.function_call_arguments.delta", output_index: 2, delta: '{"orderId":'},
        {type: "response.output_item.added", output_index: 3, item: {...second, arguments: ""}},
        {type: "response.function_call_arguments.delta", output_index: 3, delta: second.arguments},
        {type: "response.function_call_arguments.delta", output_index: 2, delta: '"1"}'},
        completed("resp_2", reasoning, commentary, first, second),
    ], [completed("resp_3", message("msg_3", "查询完成"))])

    const events = await collect(query, "high")
    const done = events.at(-1)
    assert.ok(done?.type === "done")
    assert.deepEqual(events.filter(event => event.type === "toolcall_end"), [
        {type: "toolcall_end", contentIndex: 1, toolCall: {id: "call_1", name: tool.name, arguments: {orderId: "1"}}},
        {type: "toolcall_end", contentIndex: 2, toolCall: {id: "call_2", name: tool.name, arguments: {orderId: "2"}}},
    ])
    assert.deepEqual(events.filter(event => event.type === "toolcall_delta").map(event => event.contentIndex), [1, 1, 2, 2, 1])
    assert.deepEqual(requests[0]?.reasoning, {effort: "high"})
    assert.deepEqual(requests[0]?.tools, [{
        ...tool, type: "function", strict: false, parameters: JSON.parse(JSON.stringify(parameters)),
    }])

    const followup = await collect({
        ...query,
        messages: [
            ...query.messages, done.message,
            {role: "tool", toolCallId: "call_1", content: "结果一", data: {display: "仅本地"}},
            {role: "tool", toolCallId: "call_2", content: "结果二"},
        ],
    })
    assert.deepEqual(requests[1]?.input, [
        {role: "user", content: "查询订单"}, encryptedReasoning, commentary, first, second,
        {type: "function_call_output", call_id: "call_1", output: "结果一"},
        {type: "function_call_output", call_id: "call_2", output: "结果二"},
    ])
    assert.deepEqual(followup[2], {type: "text_delta", contentIndex: 0, delta: "查询完成"})
    assert.equal(followup.at(-1)?.type, "done")
})

test("Responses 在复制消息或换模型时从通用消息恢复历史", async t => {
    const first = completed("resp_old",
        {type: "reasoning", id: "rs_old", summary: [], encrypted_content: "encrypted-reasoning"},
        message("msg_old", "开始查询", "commentary"),
        {type: "function_call", id: "fc_old", call_id: "call_old", name: "lookup", arguments: '{"orderId":"1"}'},
    )
    const followup = [completed("resp_4", message("msg_4", "收到"))]
    const requests = mockResponses(t, [first], followup, followup)
    const done = (await collect(context)).at(-1)
    assert.ok(done?.type === "done")

    const expectedInput = [
        {role: "user", content: "查询订单"},
        {role: "assistant", content: "历史回复"},
        {role: "assistant", content: "开始查询"},
        {type: "function_call", call_id: "call_old", name: "lookup", arguments: '{"orderId":"1"}'},
        {type: "function_call_output", call_id: "call_old", output: "结果"},
    ]
    for (const [selectedModel, previousMessage] of [
        [model, structuredClone(done.message)],
        [{...model, id: "new-model"}, done.message],
    ] as const) {
        const events = await collect({
            ...context,
            messages: [
                ...context.messages,
                {id: "old", role: "assistant", content: [{type: "text", text: "历史回复"}]},
                previousMessage,
                {role: "tool", toolCallId: "call_old", content: "结果"},
            ],
        }, undefined, selectedModel)
        assert.equal(events.at(-1)?.type, "done")
    }
    assert.deepEqual(requests[1]?.input, expectedInput)
    assert.deepEqual(requests[2]?.input, expectedInput)
})

test("Responses 的失败、不完整、断流和无效参数均以 error 结束", async t => {
    const responses = [
        [{type: "response.failed", response: {error: {message: "模型失败"}}}],
        [{type: "response.incomplete", response: {incomplete_details: {reason: "max_output_tokens"}}}],
        [{type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "未结束"}],
        [completed("resp_bad", {type: "function_call", call_id: "call_bad", name: "lookup", arguments: "[]"})],
        [{type: "error", code: "test_error", message: "流式错误"}],
    ]
    mockResponses(t, ...responses)
    for (const detail of [/模型失败/, /max_output_tokens/, /Stream not finished/, /must be a JSON object/, /流式错误/]) {
        const events = await collect(context)
        const last = events.at(-1)
        assert.ok(last?.type === "error")
        assert.match(last.error.message, detail)
        assert.equal(events.some(event => event.type === "done"), false)
    }
})
