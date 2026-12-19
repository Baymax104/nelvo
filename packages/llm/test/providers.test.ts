import assert from "node:assert/strict"
import { test } from "node:test"
import { BuiltinProviders } from "../src/index.ts"

test("内置 Provider 的 ID 唯一，迁移后保留原有协议和端点", () => {
  const ids = new Set(BuiltinProviders.map((provider) => provider.id))
  assert.equal(ids.size, BuiltinProviders.length)
  const endpoints = {
    openai: "https://api.openai.com/v1",
    google: "https://generativelanguage.googleapis.com/v1beta/openai",
    xai: "https://api.x.ai/v1",
    mistral: "https://api.mistral.ai/v1",
    deepseek: "https://api.deepseek.com",
    zhipu: "https://open.bigmodel.cn/api/paas/v4",
    "zhipu-coding": "https://open.bigmodel.cn/api/coding/paas/v4",
    moonshot: "https://api.moonshot.cn/v1",
    qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    minimax: "https://api.minimax.cn/v1",
  }
  for (const [id, baseUrl] of Object.entries(endpoints)) {
    const provider = BuiltinProviders.find((item) => item.id === id)
    assert.ok(provider, id)
    assert.equal(provider.api, "openai-completions", id)
    assert.equal(provider.baseUrl, baseUrl, id)
  }
})
