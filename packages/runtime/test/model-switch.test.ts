import { MemoryAuthStorage, ThinkingLevels } from "@nelvo/llm"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { AgentRuntime, loadConfig } from "../src/index.ts"

const initial = { provider: "openai", id: "org/shared" }
const target = { provider: "local", id: "org/shared" }

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "nelvo-switch-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const files = {
    "config.toml": '[model]\nprovider = "openai"\nid = "org/shared"\nthinkingLevel = "high"',
    "auth.toml": '[openai]\napiKey = "first"\n[local]\napiKey = "second"',
    "models.toml": `
[providers.openai]
models = [{ id = "org/shared", thinkingLevels = ["low", "high"] }]
[providers.local]
api = "openai-completions"
baseUrl = "https://local.example.invalid/v1"
models = [
  { id = "org/shared", thinkingLevels = ["low"] },
  { id = "unknown-levels" },
  { id = "disabled", thinkingLevels = [] },
]`,
  }
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text)
  const config = await loadConfig(join(root, "config.toml"))
  const create = async () => {
    const runtime = await AgentRuntime.create(root, root, config)
    t.after(() => runtime.dispose())
    return runtime
  }
  return { root, files, config, create }
}

test("可用模型按 Provider 查询一次凭证，保留目录顺序和跨 Provider 同名模型", async (t) => {
  const { create } = await setup(t)
  const runtime = await create()
  const models = runtime.listModels()
  const lookup = t.mock.method(MemoryAuthStorage.prototype, "getApiKey")
  const available = await runtime.listAvailableModels()
  assert.deepEqual(available, models.filter((m) => ["openai", "local"].includes(m.provider)))
  assert.equal(available.filter((m) => m.id === initial.id).length, 2)
  assert.deepEqual(lookup.mock.calls.map((call) => call.arguments[0]).sort(), [...new Set(models.map((m) => m.provider))].sort())
})

test("默认模型缺少凭证时只筛选可用列表，不更改当前模型或完整目录", async (t) => {
  const { create, root } = await setup(t)
  const file = join(root, "auth.toml")
  await writeFile(file, '[local]\napiKey = "second"')
  const runtime = await create()
  const models = runtime.listModels()
  assert.deepEqual(await runtime.listAvailableModels(), models.filter((m) => m.provider === "local"))
  assert.deepEqual(runtime.currentModel, initial)
  assert.deepEqual(runtime.listModels(), models)
  await writeFile(file, "")
  const empty = await create()
  assert.deepEqual(await empty.listAvailableModels(), [])
  assert.deepEqual(empty.currentModel, initial)
})

test("启动时拒绝模型不支持的默认档位", async (t) => {
  const { config, create } = await setup(t)
  config.model.thinkingLevel = "max"
  await assert.rejects(create(), /Unsupported thinking level/)
})

test("切换保留兼容档位，区分未知能力和空档位列表，非法修改不发布事件", async (t) => {
  const { create } = await setup(t)
  const runtime = await create()
  await runtime.setThinkingLevel("low")
  await runtime.setModel(target)
  assert.equal(runtime.currentThinkingLevel, "low")
  await runtime.setModel({ ...target, id: "unknown-levels" })
  assert.deepEqual(runtime.supportedThinkingLevels, ThinkingLevels)
  assert.equal(runtime.currentThinkingLevel, "low")
  await runtime.setModel({ ...target, id: "disabled" })
  assert.deepEqual(runtime.supportedThinkingLevels, [])
  assert.equal(runtime.currentThinkingLevel, undefined)
  await runtime.setThinkingLevel(undefined)
  let updates = 0
  runtime.events$.subscribe((event) => {
    if (event.type === "config_update") updates++
  })
  await assert.rejects(runtime.setThinkingLevel("high"), /Unsupported thinking level/)
  await assert.rejects(runtime.setModel({ ...target, id: "missing" }), /Unknown model/)
  await assert.rejects(runtime.setModel({ ...target, provider: "missing" }), /Unknown model/)
  assert.equal(updates, 0)
  assert.deepEqual(runtime.currentModel, { ...target, id: "disabled" })
  assert.equal(runtime.currentThinkingLevel, undefined)
})

test("运行中切换 Provider 只更新一次配置，下一轮使用新凭证并保留历史，会话和文件互不影响", async (t) => {
  const { root, files, create } = await setup(t)
  const runtime = await create()
  const other = await create()
  const fetch = t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const chunk = { id: "reply", choices: [{ index: 0, finish_reason: "stop", delta: { content: "收到" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  const updates: unknown[] = []
  runtime.events$.subscribe((event) => {
    if (event.type === "config_update") {
      const { provider, id } = event.config.model
      updates.push({ provider, id, level: event.config.options.thinkingLevel })
    }
  })
  const first = runtime.prompt("第一轮")
  await runtime.setModel(target)
  assert.deepEqual(updates, [{ ...target, level: undefined }])
  assert.deepEqual(runtime.supportedThinkingLevels, ["low"])
  assert.deepEqual(await first, { finishReason: "completed" })
  assert.deepEqual(await runtime.prompt("第二轮"), { finishReason: "completed" })
  assert.equal(fetch.mock.callCount(), 2)
  const [url1, init1] = fetch.mock.calls[0]!.arguments
  const [url2, init2] = fetch.mock.calls[1]!.arguments
  assert.equal(String(url1), "https://api.openai.com/v1/chat/completions")
  assert.equal(String(url2), "https://local.example.invalid/v1/chat/completions")
  assert.equal(new Headers(init1?.headers).get("authorization"), "Bearer first")
  assert.equal(new Headers(init2?.headers).get("authorization"), "Bearer second")
  assert.equal(JSON.parse(String(init1?.body)).reasoning_effort, "high")
  const body = JSON.parse(String(init2?.body))
  assert.equal(body.model, target.id)
  assert.equal(Object.hasOwn(body, "reasoning_effort"), false)
  assert.deepEqual(body.messages.slice(-3).map((item: { content: string }) => item.content), ["第一轮", "收到", "第二轮"])
  assert.deepEqual(other.currentModel, initial)
  assert.equal(other.currentThinkingLevel, "high")
  for (const [name, text] of Object.entries(files)) assert.equal(await readFile(join(root, name), "utf8"), text)
})
