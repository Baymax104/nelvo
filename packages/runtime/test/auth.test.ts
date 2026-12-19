import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { inspect } from "node:util"
import { loadAuthConfig, loadAuthStorage } from "../src/config/auth.ts"

async function authFile(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "nelvo-auth-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return join(root, "auth.toml")
}

test("缺少认证文件和空文件均返回空配置，读取不创建文件", async (t) => {
  const file = await authFile(t)
  assert.deepEqual(Object.keys(await loadAuthConfig(file)), [])
  await writeFile(file, "", { flag: "wx" })
  assert.deepEqual(Object.keys(await loadAuthConfig(file)), [])
})

test("认证配置兼容 BOM、多个 Provider 和自定义 ID", async (t) => {
  const file = await authFile(t)
  await writeFile(file, '\uFEFF[openai]\napiKey = "first"\n[my-proxy]\napiKey = "second"')
  const config = await loadAuthConfig(file)
  assert.equal(config.openai?.apiKey, "first")
  assert.equal(config["my-proxy"]?.apiKey, "second")
  const storage = await loadAuthStorage(file)
  assert.equal(await storage.getApiKey("openai"), "first")
  assert.equal(await storage.getApiKey("my-proxy"), "second")
  assert.equal(await storage.getApiKey("missing"), undefined)
})

test("拒绝空白 Provider、无效凭证、未知字段和损坏的 TOML", async (t) => {
  const file = await authFile(t)
  for (const text of [
    '[" "]\napiKey = "test"',
    "[a]",
    '[a]\napiKey = ""',
    '[a]\napiKey = "  "',
    "[a]\napiKey = 123",
    '[a]\napiKey = "test"\nextra = true',
    "[broken",
  ]) {
    await writeFile(file, text)
    await assert.rejects(loadAuthConfig(file), /Invalid authentication configuration/)
  }
})

test("认证配置解析和校验异常的错误链不暴露凭证", async (t) => {
  const file = await authFile(t)
  const secret = "test-credential-marker"
  for (const text of [`[a]\napiKey = "${secret}"\nextra = true`, `[a]\napiKey = "${secret}`]) {
    await writeFile(file, text)
    await assert.rejects(loadAuthConfig(file), (error) => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes(file))
      assert.equal(inspect(error, { depth: null, showHidden: true }).includes(secret), false)
      return true
    })
  }
})
