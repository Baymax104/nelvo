import assert from "node:assert/strict"
import { test } from "node:test"
import { ModelRegistry, staticModelSource, type ThinkingLevel } from "../src/index.ts"

const local = { id: "local", name: "Local", api: "openai-completions", baseUrl: "http://localhost:11434/v1" } as const

test("无数据源可创建 Registry，静态数据源可引用内置和自定义 Provider", async () => {
  await ModelRegistry.create()
  const models = [
    { provider: "openai", id: "shared" },
    { provider: "local", id: "shared" },
  ]
  const source = staticModelSource(models)
  assert.deepEqual(await source.load(), models)
  const registry = await ModelRegistry.create({ providers: [local], sources: [source] })
  assert.deepEqual(registry.listModels(), models)
  assert.deepEqual(registry.listModels("local"), [models[1]])
  assert.deepEqual(registry.listModels("missing"), [])
  assert.equal(registry.findProvider("missing"), undefined)
  assert.deepEqual(registry.findProvider("local"), local)
  assert.equal(registry.resolveModel(models[1]!).baseUrl, local.baseUrl)
})

test("模型按来源顺序合并，模型协议优先，地址由 Provider 决定", async () => {
  const ref = { provider: "openai", id: "org/model" }
  const first = { ...ref, name: "原名", contextWindow: 8192, thinkingLevels: ["low"] } as const
  const next = { ...ref, name: "别名", api: "openai-responses", thinkingLevels: ["high"] } as const
  const registry = await ModelRegistry.create({
    sources: [staticModelSource([first]), staticModelSource([next])],
  })
  assert.deepEqual(registry.listModels(), [{ ...first, ...next }])
  assert.deepEqual(registry.resolveModel(ref), { ...first, ...next, baseUrl: "https://api.openai.com/v1" })
})

test("注册和查询均隔离 Provider、模型及嵌套档位数组", async () => {
  const provider = { ...local, name: "Local" }
  const ref = { provider: local.id, id: "test" }
  const levels: ThinkingLevel[] = ["low"]
  const registry = await ModelRegistry.create({
    providers: [provider],
    sources: [staticModelSource([{ ...ref, thinkingLevels: levels }])],
  })
  provider.name = "改动"
  levels.push("max")
  registry.findProvider(local.id)!.name = "单条"
  registry.listProviders().find((item) => item.id === local.id)!.name = "列表"
  assert.deepEqual(registry.findProvider(local.id), local)
  const snapshots = [
    registry.findModel(ref)!,
    registry.listModels()[0]!,
    registry.listModels(local.id)[0]!,
    registry.resolveModel(ref),
  ]
  for (const snapshot of snapshots) {
    snapshot.name = "改动"
    assert.deepEqual(snapshot.thinkingLevels, ["low"])
    assert.notEqual(snapshot.thinkingLevels, registry.findModel(ref)?.thinkingLevels)
  }
  assert.deepEqual(registry.findModel(ref), { ...ref, thinkingLevels: ["low"] })
})

test("未收录模型仍可解析，空白 ID 和未知 Provider 不能解析", async () => {
  const registry = await ModelRegistry.create()
  const ref = { provider: "zhipu-coding", id: "org/custom-model" }
  assert.equal(registry.findModel(ref), undefined)
  assert.deepEqual(registry.resolveModel(ref), {
    ...ref,
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
  })
  assert.throws(() => registry.resolveModel({ ...ref, id: " " }), /Model ID must not be empty/)
  assert.throws(() => registry.resolveModel({ ...ref, provider: "unknown" }), /Unknown model provider "unknown"/)
})

test("拒绝空白 Provider ID、覆盖内置 Provider 和重复自定义 Provider", async () => {
  await assert.rejects(ModelRegistry.create({ providers: [{ ...local, id: " " }] }), /Provider ID must not be empty/)
  await assert.rejects(ModelRegistry.create({ providers: [{ ...local, id: "openai" }] }), /Duplicate provider "openai"/)
  await assert.rejects(ModelRegistry.create({ providers: [local, local] }), /Duplicate provider "local"/)
})

test("拒绝空白模型 ID 和引用未知 Provider 的模型", async () => {
  const create = (provider: string, id: string) =>
    ModelRegistry.create({ sources: [staticModelSource([{ provider, id }])] })
  await assert.rejects(create("openai", " "), /Model ID must not be empty/)
  await assert.rejects(create("missing", "test"), /Unknown model provider "missing"/)
})

test("按顺序加载数据源，失败时保留原始错误并停止加载", async () => {
  const calls: string[] = []
  const cause = new Error("加载失败")
  const source = (name: string) => ({
    async load() {
      calls.push(name)
      if (name === "second") throw cause
      return []
    },
  })
  await assert.rejects(
    ModelRegistry.create({ sources: [source("first"), source("second"), source("third")] }),
    (error) => error === cause,
  )
  assert.deepEqual(calls, ["first", "second"])
})
