import { Apis, ThinkingLevels, type ModelDefinition } from "@nelvo/llm"
import { Value } from "@sinclair/typebox/value"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { parse } from "smol-toml"
import { ModelConfigSchema } from "../src/config/types.ts"
import { AgentRuntime, loadConfig } from "../src/index.ts"

test("内联表和数组表中的模型配置均可转换为 ModelDefinition", () => {
  for (const text of [
    '[providers.local]\nmodels = [{ id = "org/model", api = "openai-responses", thinkingLevels = [] }]',
    '[[providers.local.models]]\nid = "org/model"\napi = "openai-responses"\nthinkingLevels = []',
  ]) {
    const { providers } = parse(text)
    const [model] = (providers as { local: { models: unknown[] } }).local.models
    assert.ok(Value.Check(ModelConfigSchema, model))
    const definition: ModelDefinition = { ...model, provider: "local" }
    assert.deepEqual(definition, { provider: "local", id: "org/model", api: "openai-responses", thinkingLevels: [] })
  }
})

test("模型配置接受所有 LLM 协议和档位，允许省略元数据", () => {
  assert.ok(Value.Check(ModelConfigSchema, { id: "custom" }))
  for (const api of Apis) {
    assert.ok(Value.Check(ModelConfigSchema, { id: "m", api, thinkingLevels: ThinkingLevels, maxTokens: 1, contextWindow: 8192 }))
  }
})

test("模型配置拒绝非法参数、重复档位、凭证和连接地址", () => {
  for (const fields of [
    { id: " " }, { name: "" }, { api: "unknown" }, { thinkingLevels: ["ultra"] },
    { thinkingLevels: ["low", "low"] }, { apiKey: "invalid-field" }, { baseUrl: "https://example.invalid" },
    { contextWindow: 0 }, { contextWindow: 1.5 }, { maxTokens: -1 }, { maxTokens: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal(Value.Check(ModelConfigSchema, { id: "m", ...fields }), false, JSON.stringify(fields))
  }
})

test("Runtime 从三份配置装配自定义默认模型，按 Provider 选择端点和凭证", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-custom-model-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, "config.toml")
  await writeFile(file, '[model]\nprovider = "local"\nid = "org/shared"\nthinkingLevel = "low"')
  await writeFile(join(root, "auth.toml"), '[openai]\napiKey = "other"\n[local]\napiKey = "local-test"')
  await writeFile(join(root, "models.toml"), `
[providers.openai]
models = [{ id = "org/shared" }]

[providers.local]
api = "openai-completions"
baseUrl = "https://local.example.invalid/custom/v1"

[[providers.local.models]]
id = "org/shared"
name = "Local Model"
thinkingLevels = ["low", "high"]
`)
  const runtime = await AgentRuntime.create(root, root, await loadConfig(file))
  t.after(() => runtime.dispose())
  const ref = { provider: "local", id: "org/shared" }
  assert.deepEqual(runtime.currentModel, ref)
  assert.equal(runtime.listModels().length, 2)
  assert.deepEqual(runtime.listModels().find((model) => model.provider === "local"), {
    ...ref, name: "Local Model", thinkingLevels: ["low", "high"],
  })
  assert.deepEqual(runtime.listModels().find((model) => model.provider === "openai"), { ...ref, provider: "openai" })
  const fetch = t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const chunk = { id: "reply", choices: [{ index: 0, finish_reason: "stop", delta: { content: "OK" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  assert.deepEqual(await runtime.prompt("测试自定义模型"), { finishReason: "completed" })
  assert.equal(fetch.mock.callCount(), 1)
  const [url, init] = fetch.mock.calls[0]!.arguments
  assert.equal(String(url), "https://local.example.invalid/custom/v1/chat/completions")
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer local-test")
  const body = JSON.parse(String(init?.body))
  assert.equal(body.model, ref.id)
  assert.equal(body.reasoning_effort, "low")
})

test("默认模型只公开模型引用，修改查询结果不影响后续模型请求", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-models-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const ref = { provider: "zhipu-coding", id: "org/custom-model" }
  await writeFile(join(root, "auth.toml"), '[openai]\napiKey = "other"\n[zhipu-coding]\napiKey = "test-key"')
  const runtime = await AgentRuntime.create(root, root, {
    model: { ...ref, thinkingLevel: "high" },
  })
  t.after(() => runtime.dispose())
  assert.deepEqual(runtime.currentModel, ref)
  assert.deepEqual(runtime.listModels(), [ref])
  runtime.currentModel.provider = "other"
  runtime.listModels()[0]!.id = "other"
  assert.deepEqual(runtime.currentModel, ref)
  assert.deepEqual(runtime.listModels(), [ref])

  const fetch = t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const chunk = { id: "reply", choices: [{ index: 0, finish_reason: "stop", delta: { content: "OK" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  await runtime.prompt("测试模型解析")
  assert.equal(fetch.mock.callCount(), 1)
  const [url, init] = fetch.mock.calls[0]!.arguments
  assert.equal(String(url), "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions")
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key")
  const body = JSON.parse(String(init?.body))
  assert.equal(body.model, ref.id)
  assert.equal(body.reasoning_effort, "high")
})

test("Runtime 发布的配置更新不包含认证凭证", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-auth-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "auth.toml"), '[openai]\napiKey = "private-test-key"')
  const runtime = await AgentRuntime.create(root, root, {
    model: { provider: "openai", id: "custom" },
  })
  t.after(() => runtime.dispose())
  const updates: unknown[] = []
  runtime.events$.subscribe((event) => {
    if (event.type === "config_update") updates.push(event.config)
  })
  await runtime.setThinkingLevel("high")
  assert.equal(updates.length, 1)
  assert.doesNotMatch(JSON.stringify(updates), /apiKey|private-test-key/)
})

test("Runtime 支持未收录的模型，拒绝空白模型 ID 和未知 Provider", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-models-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const create = (id: string, provider: string) => AgentRuntime.create(root, root, { model: { id, provider } })
  const runtime = await create("org/custom-model", "zhipu-coding")
  t.after(() => runtime.dispose())
  await assert.rejects(create("   ", "openai"), /Model ID must not be empty/)
  await assert.rejects(create("custom", "unknown"), /Unknown model provider "unknown"/)
})
