import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { loadModelRegistry, loadModelsConfig } from "../src/config/models.ts"

const defaultModel = { provider: "openai", id: "shared" }

async function modelsFile(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "nelvo-model-config-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return join(root, "models.toml")
}

test("模型配置缺失或为空时保留默认模型，不自动创建文件", async (t) => {
  const file = await modelsFile(t)
  assert.deepEqual((await loadModelRegistry(file, defaultModel)).listModels(), [defaultModel])
  await writeFile(file, "", { flag: "wx" })
  assert.deepEqual((await loadModelRegistry(file, defaultModel)).listModels(), [defaultModel])
})

test("合并默认模型元数据，允许跨 Provider 同名及单个模型指定 API", async (t) => {
  const file = await modelsFile(t)
  await writeFile(file, `
[providers.openai]
models = [{ id = "shared", name = "Main", api = "openai-responses" }, { id = "second" }]

[providers.local]
api = "openai-completions"
baseUrl = "http://localhost:11434/v1"

[[providers.local.models]]
id = "shared"
thinkingLevels = ["low", "high"]
`)
  const registry = await loadModelRegistry(file, defaultModel)
  assert.equal(registry.listModels().length, 3)
  assert.equal(registry.listModels("openai").length, 2)
  assert.equal(registry.resolveModel(defaultModel).api, "openai-responses")
  assert.equal(registry.findModel(defaultModel)?.name, "Main")
  assert.equal(registry.findProvider("local")?.name, "local")
  assert.deepEqual(registry.resolveModel({ provider: "local", id: "shared" }), {
    provider: "local",
    id: "shared",
    api: "openai-completions",
    baseUrl: "http://localhost:11434/v1",
    thinkingLevels: ["low", "high"],
  })
})

test("拒绝修改内置 Provider、重复模型和无效自定义端点", async (t) => {
  const file = await modelsFile(t)
  for (const [text, error] of [
    ['[providers.openai]\nname = "custom"', /Cannot override/],
    ['[providers.openai]\napi = "openai-responses"', /Cannot override/],
    ['[providers.openai]\nbaseUrl = "https://example.invalid"', /Cannot override/],
    ['[providers.openai]\nmodels = [{id = "x"}, {id = "x"}]', /Duplicate model/],
    ['[providers.local]\nbaseUrl = "http://localhost"', /requires an API/],
    ['[providers.local]\napi = "openai-completions"', /requires a base URL/],
    ['[providers.local]\napi = "openai-completions"\nbaseUrl = "relative"', /Invalid base URL/],
    ['[providers.local]\napi = "openai-completions"\nbaseUrl = "file:///tmp"', /Invalid base URL/],
  ] as const) {
    await writeFile(file, text)
    await assert.rejects(loadModelRegistry(file, defaultModel), error)
  }
})

test("模型配置拒绝 Provider 认证字段和未知顶层字段", async (t) => {
  const file = await modelsFile(t)
  for (const text of ['[providers.local]\napiKey = "invalid-field"', 'unknown = true']) {
    await writeFile(file, text)
    await assert.rejects(loadModelsConfig(file), /Failed to parse or validate TOML/)
  }
})

test("自定义端点不能内嵌用户名或密码", async (t) => {
  const file = await modelsFile(t)
  for (const url of ["https://user@example.invalid/v1", "https://user:pass@example.invalid/v1"]) {
    await writeFile(file, `[providers.local]\napi = "openai-completions"\nbaseUrl = "${url}"`)
    await assert.rejects(loadModelRegistry(file, defaultModel), /credentials|Invalid base URL/i)
  }
})
