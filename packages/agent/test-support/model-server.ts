import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { TestContext } from "node:test"
import type { Model } from "@nelvo/llm"

export type Request = {
    model: string
    messages: { role: string; content: string; tool_call_id?: string }[]
    tools: { function: { name: string } }[]
    reasoning_effort?: string
}

export type Reply = {
    text?: string
    calls?: { name: string; arguments: Record<string, unknown> }[]
    finishReason?: string
}

// 使用真实 HTTP/SSE 边界，避免依赖模块替换或访问生产代码的私有方法。
export async function createModelServer(
    t: TestContext,
    respond: (request: Request, index: number) => Reply | Promise<Reply>,
) {
    const requests: Request[] = []
    const errors: unknown[] = []
    const server = createServer(async (req, res) => {
        try {
            assert.equal(req.url, "/chat/completions")
            assert.equal(req.method, "POST")
            let body = ""
            for await (const part of req) body += part.toString()
            const request = JSON.parse(body) as Request
            const index = requests.push(request) - 1
            const reply = await respond(request, index)
            res.writeHead(200, { "Content-Type": "text/event-stream" })
            const delta = reply.calls ? {
                tool_calls: reply.calls.map((call, callIndex) => ({
                    index: callIndex,
                    id: `call-${index}-${callIndex}`,
                    type: "function",
                    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                })),
            } : { content: reply.text ?? "完成" }
            for (const [part, finishReason] of [
                [delta, null],
                [{}, reply.finishReason ?? (reply.calls ? "tool_calls" : "stop")],
            ]) {
                res.write(`data: ${JSON.stringify({
                    id: `reply-${index}`,
                    choices: [{ index: 0, delta: part, finish_reason: finishReason }],
                })}\n\n`)
            }
            res.end("data: [DONE]\n\n")
        } catch (error) {
            errors.push(error)
            res.writeHead(500)
            res.end()
        }
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    t.after(async () => {
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve())
        })
        assert.deepEqual(errors, [], "本地模型服务不应发生异常")
    })
    const address = server.address()
    assert.ok(address && typeof address === "object")
    const model: Model = {
        id: "test-model",
        provider: "test",
        api: "openai-completions",
        baseUrl: `http://127.0.0.1:${address.port}`,
    }
    return { model, requests }
}

export function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    return { promise, resolve }
}
