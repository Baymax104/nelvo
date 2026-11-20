import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { AgentRuntime } from "../src/runtime.ts"
import { parse } from "smol-toml"

async function workspace(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), "nelvo-runtime-"))
    t.after(() => rm(directory, {recursive: true, force: true}))
    return directory
}

test("缺失配置写入模板并返回配置对象，填写后返回校验后的配置", async t => {
    const root = await workspace(t)
    const runtime = new AgentRuntime(root, root)
    const file = join(root, "config.toml")
    await runtime.init()
    assert.equal(JSON.stringify(parse(await readFile(file, "utf8"))), JSON.stringify({
        model: {id: "gpt-4o", provider: "openai", apiKey: ""},
    }))
    await writeFile(file, '[model]\nid = "glm-5.3"\nprovider = "zhipu"\napiKey = "example-key"')
    await runtime.init()
    const config = parse(await readFile(file, "utf8"))
    assert.equal(JSON.stringify(config.model), JSON.stringify({
        id: "glm-5.3", provider: "zhipu", apiKey: "example-key",
    }))
})

test("配置文件创建失败时直接抛出异常", async t => {
    const root = await workspace(t)
    const runtime = new AgentRuntime(root, root)
    await mkdir(join(root, "config.toml"))
    await assert.rejects(runtime.init())
})

test("缺失、空字符串和空白密钥均可通过初始化，空模板可再次读取", async t => {
    const root = await workspace(t)
    const runtime = new AgentRuntime(root, ".nelvo")
    await runtime.init()
    await runtime.init()
    const file = join(root, ".nelvo", "config.toml")
    for (const key of ["", 'apiKey = ""', 'apiKey = "   "']) {
        await writeFile(file, '[model]\nid = "glm-5.3"\nprovider = "zhipu"\n' + key)
        await runtime.init()
    }
})

test("已有配置解析或校验失败时保留文件并抛出错误", async t => {
    const root = await workspace(t)
    const runtime = new AgentRuntime(root, root)
    const file = join(root, "config.toml")
    for (const content of ["[model", "", '[model]\nid = ""\nprovider = ""\napiKey = ""']) {
        await writeFile(file, content)
        await assert.rejects(runtime.init(), /Failed to parse or validate TOML/)
        assert.equal(await readFile(file, "utf8"), content)
    }
})

test("init 相对于工作目录准备配置目录，重复调用保留已有配置", async t => {
    const workDir = await workspace(t)
    const runtime = new AgentRuntime(workDir, ".nelvo")
    const originalCwd = process.cwd()
    await runtime.init()
    const configDir = join(workDir, ".nelvo")
    assert.ok((await stat(configDir)).isDirectory())
    const configPath = join(configDir, "config.toml")
    const config = '[model]\nid = "test-model"\nprovider = "openai"\napiKey = "test-key"\n'
    await writeFile(configPath, config)
    await Promise.all([runtime.init(), runtime.init()])
    assert.equal(await readFile(configPath, "utf8"), config)
    assert.equal(process.cwd(), originalCwd)
})

test("工作目录缺失或被文件占用时初始化失败，配置目录保持缺失", async t => {
    const root = await workspace(t)
    const configDir = join(root, "config")
    await assert.rejects(new AgentRuntime(join(root, "missing"), configDir).init(), {code: "ENOENT"})
    const file = join(root, "file")
    await writeFile(file, "")
    await assert.rejects(new AgentRuntime(file, configDir).init(), /Path is not a directory/)
    await assert.rejects(stat(configDir), {code: "ENOENT"})
})

test("配置目录被文件占用时初始化失败并保留文件", async t => {
    const root = await workspace(t)
    const configDir = join(root, "config")
    await writeFile(configDir, "keep")
    await assert.rejects(new AgentRuntime(root, configDir).init())
    assert.equal(await readFile(configDir, "utf8"), "keep")
})
