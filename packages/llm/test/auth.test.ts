import assert from "node:assert/strict"
import { test } from "node:test"
import { createStream, MemoryAuthStorage, type AuthProvider, type AuthStorage, type Model } from "../src/index.ts"

const model: Model = { provider: "a", id: "test", api: "openai-completions", baseUrl: "https://example.invalid/v1" }
const context = { systemPrompt: "", messages: [], tools: [] }

test("首次迭代时按 Provider 读取最新凭证，两种 API 均支持更新、覆盖与删除", async (t) => {
  const auth = new MemoryAuthStorage()
  const lookup = t.mock.method(auth, "getApiKey")
  const headers: (string | null)[] = []
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    headers.push(new Headers(init?.headers).get("authorization"))
    const chunk = String(url).endsWith("/responses")
      ? { type: "response.completed", response: { id: "r", status: "completed", output: [] } }
      : { id: "r", choices: [{ index: 0, finish_reason: "stop", delta: { content: "OK" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  const stream = createStream({ auth })
  await auth.setApiKey("a", "old")
  await auth.setApiKey("b", "other")
  const pending = stream(model, context)
  assert.equal(lookup.mock.callCount(), 0)
  await auth.setApiKey("a", "first")
  const collect = async (events: ReturnType<typeof stream>) => {
    const types = []
    for await (const event of events) types.push(event.type)
    assert.equal(types[0], "start")
    assert.equal(types.at(-1), "done")
  }
  await collect(pending)
  await collect(stream({ ...model, provider: "b", api: "openai-responses" }, context))
  await auth.setApiKey("a", "second")
  await collect(stream(model, context))
  await collect(stream(model, context, { apiKey: "override" }))
  await assert.rejects(stream(model, context, { apiKey: "" }).next(), /API key not found/)
  assert.equal(lookup.mock.callCount(), 3)
  await auth.remove("a")
  await assert.rejects(stream(model, context).next(), /API key not found/)
  assert.deepEqual(headers, ["Bearer first", "Bearer other", "Bearer second", "Bearer override"])
})

test("凭证读取失败保留原始异常，读取前或读取期间取消均不发送请求", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response())
  const cause = new Error("认证读取失败")
  const controller = new AbortController()
  const getApiKey = t.mock.fn(async () => {
    controller.abort()
    return "test"
  })
  const stream = createStream({ auth: { getApiKey } })
  await assert.rejects(stream(model, context, { signal: AbortSignal.abort() }).next(), { name: "AbortError" })
  assert.equal(getApiKey.mock.callCount(), 0)
  await assert.rejects(stream(model, context, { signal: controller.signal }).next(), { name: "AbortError" })
  assert.equal(getApiKey.mock.callCount(), 1)
  const failing = createStream({ auth: { getApiKey: async () => Promise.reject(cause) } })
  await assert.rejects(failing(model, context).next(), (error) => error === cause)
  assert.equal(fetch.mock.callCount(), 0)
})

test("同一个认证提供者能读取更新后的凭证，删除操作幂等", async () => {
  const storage: AuthStorage = new MemoryAuthStorage()
  const auth: AuthProvider = storage
  assert.equal(await auth.getApiKey("custom"), undefined)
  await storage.setApiKey("custom", "  first  ")
  assert.equal(await auth.getApiKey("custom"), "first")
  await storage.setApiKey("custom", "second")
  assert.equal(await auth.getApiKey("custom"), "second")
  await storage.remove("custom")
  await storage.remove("custom")
  assert.equal(await auth.getApiKey("custom"), undefined)
})

test("不同 Provider 和不同存储实例的凭证互相隔离", async () => {
  const first = new MemoryAuthStorage()
  const second = new MemoryAuthStorage()
  await first.setApiKey("a", "one")
  await first.setApiKey("b", "two")
  await second.setApiKey("a", "three")
  await first.remove("a")
  assert.equal(await first.getApiKey("a"), undefined)
  assert.equal(await first.getApiKey("b"), "two")
  assert.equal(await second.getApiKey("a"), "three")
})

test("拒绝空白 Provider 和凭证，失败后保留原值", async () => {
  const storage = new MemoryAuthStorage()
  await storage.setApiKey("custom", "original")
  for (const blank of ["", "  \t"]) {
    await assert.rejects(storage.setApiKey(blank, "test"), /Provider ID must not be empty/)
    await assert.rejects(storage.setApiKey("custom", blank), /API key must not be empty/)
  }
  assert.equal(await storage.getApiKey("custom"), "original")
})
