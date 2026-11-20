import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { AgentRuntime } from "../src/index.ts"
import { parse } from "smol-toml"

async function workspace(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), "nelvo-runtime-"))
    t.after(() => rm(directory, {recursive: true, force: true}))
    return directory
}

test("缺失配置时写入模板，重新初始化时读取已保存的模型", async t => {
    const root = await workspace(t)
    const runtime = new AgentRuntime(root, root)
    const file = join(root, "config.toml")
    assert.equal((await runtime.init()).modelId, "gpt-4o")
    assert.equal(JSON.stringify(parse(await readFile(file, "utf8"))), JSON.stringify({
        model: {id: "gpt-4o", provider: "openai", apiKey: ""},
    }))
    await writeFile(file, '[model]\nid = "glm-5.3"\nprovider = "zhipu"\napiKey = "example-key"')
    assert.equal((await runtime.init()).modelId, "glm-5.3")
    const config = parse(await readFile(file, "utf8"))
    assert.equal(JSON.stringify(config.model), JSON.stringify({
        id: "glm-5.3", provider: "zhipu", apiKey: "example-key",
    }))
})

test("初始化返回可运行的 Agent，并用工作目录加载指令、skills 和工具", async t => {
    const workDir = await workspace(t)
    const configDir = join(workDir, ".nelvo")
    const skillDir = join(configDir, "skills", "test-skill")
    await mkdir(skillDir, {recursive: true})
    await Promise.all([
        writeFile(join(configDir, "config.toml"), [
            "[model]", 'id = "local-test-model"', 'provider = "zhipu-coding"', 'apiKey = "test-key"',
            "[runtime]", "temperature = 0", "maxTokens = 64", "maxTurns = 2",
        ].join("\n")),
        writeFile(join(workDir, "AGENTS.md"), "测试项目指令"),
        writeFile(join(workDir, "example.txt"), "工作目录中的内容"),
        writeFile(join(skillDir, "SKILL.md"), "---\nname: test-skill\ndescription: Runtime test skill\n---\n测试技能正文"),
    ])
    const choices = [
        {finish_reason: "tool_calls", delta: {tool_calls: [{
            index: 0, id: "read-1", type: "function", function: {name: "read", arguments: '{"path":"example.txt"}'},
        }]}},
        {finish_reason: "stop", delta: {content: "读取完成"}},
    ]
    const fetchMock = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, _init?: RequestInit) => {
        const index = fetchMock.mock.callCount()
        const choice = choices[index]
        if (!choice) return new Response(null, {status: 400})
        const chunk = {id: `reply-${index}`, choices: [{index: 0, ...choice}]}
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
            headers: {"content-type": "text/event-stream"},
        })
    })
    const {agent, modelId, workDir: resolvedWorkDir} = await new AgentRuntime(workDir, ".nelvo").init()
    assert.equal(resolvedWorkDir, workDir)
    const events: string[] = []
    agent.subscribe(event => {
        if (event.type === "run_end") events.push(event.finishReason)
    })
    await agent.prompt("读取示例文件")
    assert.deepEqual(events, ["completed"])
    assert.equal(fetchMock.mock.callCount(), 2)

    const [url, request] = fetchMock.mock.calls[0]!.arguments
    assert.equal(String(url), "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions")
    assert.equal(new Headers(request?.headers).get("authorization"), "Bearer test-key")
    const body = JSON.parse(String(request?.body))
    assert.equal(body.model, modelId)
    assert.equal(body.model, "local-test-model")
    assert.equal(body.temperature, 0)
    assert.equal(body.max_completion_tokens, 64)
    assert.match(body.messages[0].content, /测试项目指令/)
    assert.match(body.messages[0].content, /<name>test-skill<\/name>/)
    const next = JSON.parse(String(fetchMock.mock.calls[1]!.arguments[1]?.body))
    assert.deepEqual(next.messages.at(-1), {role: "tool", tool_call_id: "read-1", content: "工作目录中的内容"})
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
