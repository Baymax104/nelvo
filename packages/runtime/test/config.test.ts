import { AgentRuntime, loadConfig, type RuntimeEvent, type RuntimeRun, type RuntimeRunEvent } from "@nelvo/runtime"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { createTools } from "../src/tool.ts"

test("AgentRuntime 从 run_start 发起销毁时等待 run_end，并拒绝新的调用", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-dispose-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = await AgentRuntime.create(root, root, {
    model: { id: "test-model", provider: "openai" },
  })
  const events: string[] = []
  let closing: Promise<void> | undefined
  const subscription = runtime.events$.subscribe({
    next(event) {
      if (event.type === "run_start") {
        closing = runtime.dispose()
        void closing.then(() => events.push("disposed"))
      }
      if (event.type === "run_end") events.push("run_end")
    },
    complete() {
      events.push("complete")
    },
  })
  const run = runtime.prompt("取消")
  assert.ok(closing)
  const again = runtime.dispose()
  await assert.rejects(runtime.prompt("销毁中"), /disposed/i)
  await Promise.all([closing, again])
  assert.deepEqual(events, ["run_end", "complete", "disposed"])
  assert.ok(subscription.closed)
  assert.ok(runtime.events$.subscribe().closed)
  assert.equal((await run).finishReason, "cancelled")
  await assert.rejects(runtime.prompt("已销毁"), /disposed/i)
  await runtime.dispose()
})

test("AgentRuntime 取消后可再次执行，取消订阅后不再收到事件", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-cancel-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = await AgentRuntime.create(root, root, {
    model: { id: "test-model", provider: "openai" },
  })
  let starts = 0
  const subscription = runtime.events$.subscribe((event) => {
    if (event.type === "run_start") starts++
  })
  for (let i = 0; i < 2; i++) {
    const run = runtime.prompt("取消")
    runtime.cancel()
    assert.equal((await run).finishReason, "cancelled")
    subscription.unsubscribe()
  }
  assert.equal(starts, 1)
  await runtime.dispose()
  await assert.rejects(runtime.prompt("已销毁"), /disposed/i)
})

test("RuntimeRun 取消仅结束本次事件流，并发启动失败不影响原运行", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-runtime-run-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runtime = await AgentRuntime.create(root, root, {
    model: { id: "test-model", provider: "openai" },
  })
  t.after(() => runtime.dispose())
  const global: RuntimeEvent[] = []
  const subscription = runtime.events$.subscribe((event) => global.push(event))
  const first: RuntimeRun = runtime.createRun("第一轮")
  const blocked = runtime.createRun("并发")
  const events: RuntimeRunEvent[] = []
  let failure: unknown
  const refused = blocked.events$.subscribe({
    error(error) {
      failure = error
    },
  })
  const local = first.events$.subscribe((event) => events.push(event))
  assert.equal(global.length, 0)
  const running = first.start()
  const rejected = blocked.start()
  first.cancel()
  await assert.rejects(rejected, /already running/i)
  assert.ok(failure instanceof Error)
  assert.match(failure.message, /already running/i)
  assert.ok(refused.closed)
  assert.deepEqual(await running, { finishReason: "cancelled" })
  assert.ok(local.closed)
  assert.deepEqual(events, global)
  assert.deepEqual(events[0], { type: "run_start", runId: first.id })
  assert.deepEqual(events.at(-1), { type: "run_end", runId: first.id, finishReason: "cancelled" })
  const next = runtime.createRun("下一轮")
  assert.notEqual(next.id, first.id)
  const retry = next.start()
  next.cancel()
  await retry
  assert.equal(subscription.closed, false)
  assert.ok(events.every((event) => event.runId === first.id))
  assert.deepEqual(global.at(-1), { type: "run_end", runId: next.id, finishReason: "cancelled" })
})

test("首次加载创建配置目录和模板，后续读取用户配置", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, ".nelvo", "config.toml")

  const defaults = { model: { id: "gpt-4o", provider: "openai" } }
  assert.deepEqual(await loadConfig(file), defaults)
  assert.equal((await loadConfig(file)).model.id, defaults.model.id)

  const saved =
    '[model]\nid = "custom-model"\nprovider = "zhipu-coding"\nthinkingLevel = "high"\n[runtime]\nmaxTurns = 2\n'
  await writeFile(file, saved)
  const config = await loadConfig(file)
  assert.equal(config.model.id, "custom-model")
  assert.equal(config.model.provider, "zhipu-coding")
  assert.equal(config.model.thinkingLevel, "high")
  assert.equal(config.runtime?.maxTurns, 2)
  assert.equal(await readFile(file, "utf8"), saved)
})

test("已有配置无效时报告错误并保留文件", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, "config.toml")
  const model = '[model]\nid = "custom-model"\nprovider = "zhipu-coding"\n'
  for (const invalid of [
    '[model]\nid = "custom-model"\n',
    `${model}[runtime]\ntemperature = 0`,
    `${model}apiKey = "invalid-field"`,
    `${model}[runtime]\nmaxTokens = 64`,
  ]) {
    await writeFile(file, invalid)
    await assert.rejects(loadConfig(file), /Failed to parse or validate TOML/)
    assert.equal(await readFile(file, "utf8"), invalid)
  }
})

test("拒绝不支持的思考档位并保留原配置", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, "config.toml")
  const invalid = '[model]\nid = "custom-model"\nprovider = "deepseek"\nthinkingLevel = "ultra"\n'
  await writeFile(file, invalid)
  await assert.rejects(loadConfig(file), /model\.thinkingLevel/)
  assert.equal(await readFile(file, "utf8"), invalid)
})

test("推理强度按 Runtime 隔离，Run 启动时读取配置，恢复默认后省略请求字段", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-thinking-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "auth.toml"), '[deepseek]\napiKey = "test"')
  const config = {
    model: { id: "custom-model", provider: "deepseek", thinkingLevel: "low" as const },
  }
  const first = await AgentRuntime.create(root, root, config)
  t.after(() => first.dispose())
  const second = await AgentRuntime.create(root, root, config)
  t.after(() => second.dispose())
  const requests: Record<string, unknown>[] = []
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)))
    const chunk = { id: "reply", choices: [{ index: 0, finish_reason: "stop", delta: { content: "OK" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })

  assert.equal(first.currentThinkingLevel, "low")
  const run = first.createRun("第一轮")
  await first.setThinkingLevel("high")
  assert.equal(first.currentThinkingLevel, "high")
  assert.equal(second.currentThinkingLevel, "low")
  const running = run.start()
  await first.setThinkingLevel(undefined)
  await running
  assert.equal(first.currentThinkingLevel, undefined)
  await first.prompt("第二轮")
  assert.equal(requests.length, 2)
  assert.equal(requests[0]!.reasoning_effort, "high")
  assert.equal(Object.hasOwn(requests[1]!, "reasoning_effort"), false)
})

test("模型请求省略空思考档位，并原样发送合法档位", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, "config.toml")
  await writeFile(join(root, "auth.toml"), '[deepseek]\napiKey = "test"')
  const model = '[model]\nid = "custom-model"\nprovider = "deepseek"\n'
  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const chunk = {
      id: "test-reply",
      choices: [{ index: 0, finish_reason: "stop", delta: { content: "OK" } }],
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })

  for (const level of [undefined, "", "   ", "low", "medium", "high", "xhigh", "max"] as const) {
    const setting = level === undefined ? "" : `thinkingLevel = ${JSON.stringify(level)}\n`
    await writeFile(file, model + setting)
    const config = await loadConfig(file)
    assert.equal(config.model.thinkingLevel, level?.trim() || undefined)
    const runtime = await AgentRuntime.create(root, root, config)
    await runtime.prompt("测试思考档位")

    assert.equal(fetchMock.mock.callCount(), 1)
    const request = JSON.parse(String(fetchMock.mock.calls[0]!.arguments[1]?.body))
    if (level?.trim()) {
      assert.equal(request.reasoning_effort, level)
    } else {
      assert.equal(Object.hasOwn(request, "reasoning_effort"), false)
    }
    fetchMock.mock.resetCalls()
  }
})

function mockWriteCall(t: TestContext, args: { path: string; content: string }) {
  const requests: string[] = []
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(init?.body))
    const first = requests.length === 1
    const delta = first
      ? {
          tool_calls: [
            {
              index: 0,
              id: "call-1",
              type: "function",
              function: { name: "write", arguments: JSON.stringify(args) },
            },
          ],
        }
      : { content: "结束" }
    const chunk = {
      id: "reply",
      choices: [{ index: 0, delta, finish_reason: first ? "tool_calls" : "stop" }],
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  return requests
}

test("RuntimeRun 和全局流提供一致的工具信息与文件变更，旧内容不进入模型请求", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-file-event-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = { path: "example.txt", content: "新内容" }
  const file = join(root, args.path)
  await writeFile(file, "旧内容标记")
  const requests = mockWriteCall(t, args)
  await writeFile(join(root, "auth.toml"), '[deepseek]\napiKey = "test"')
  const runtime = await AgentRuntime.create(root, root, {
    model: { id: "custom-model", provider: "deepseek" },
  })
  t.after(() => runtime.dispose())
  const results: unknown[] = []
  const global: RuntimeEvent[] = []
  runtime.events$.subscribe((event) => {
    global.push(event)
    if (event.type === "tool_execute_end") {
      results.push({ data: event.data, inMessage: "data" in event.toolResult })
    }
  })
  const run = runtime.createRun("写入")
  const local: RuntimeRunEvent[] = []
  const subscription = run.events$.subscribe((event) => local.push(event))
  assert.equal((await run.start()).finishReason, "completed")
  assert.ok(subscription.closed)
  assert.deepEqual(local, global)
  const start = local.find((event) => event.type === "tool_execute_start")
  assert.equal(start?.info.kind, "edit")
  assert.equal(start?.info.locations?.[0]?.path, file)
  assert.deepEqual(results, [{
    data: {
      type: "file",
      changes: { addedLines: 1, removedLines: 1 },
      diff: { path: file, oldText: "旧内容标记", newText: args.content },
    },
    inMessage: false,
  }])
  assert.equal(requests.length, 2)
  assert.doesNotMatch(requests[1]!, /旧内容标记/)
})

test("AgentRuntime 注入的 Host 可以拒绝写入，修改授权参数不影响模型历史", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-permission-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = { path: "example.txt", content: "原文" }
  await writeFile(join(root, args.path), "未修改")
  const requests = mockWriteCall(t, args)
  const checked: string[] = []
  await writeFile(join(root, "auth.toml"), '[deepseek]\napiKey = "test"')
  const runtime = await AgentRuntime.create(
    root,
    root,
    { model: { id: "custom-model", provider: "deepseek" } },
    {
      requestPermission: async (call) => {
        checked.push(call.id)
        call.arguments.content = "被宿主修改"
        return "reject"
      },
    },
  )
  const events: string[] = []
  const starts: unknown[] = []
  const shared: unknown[] = []
  const other = runtime.events$.subscribe((event) => {
    if (event.type === "tool_execute_start") shared.push(event)
  })
  const subscription = runtime.events$.subscribe((event) => {
    events.push(event.type)
    if (event.type === "tool_execute_start") {
      shared.push(event)
      starts.push({ id: event.toolCall.id, info: event.info, permissions: checked.length })
    }
  })
  assert.equal((await runtime.prompt("写入")).finishReason, "completed")
  subscription.unsubscribe()
  other.unsubscribe()
  assert.equal(shared.length, 2)
  assert.strictEqual(shared[0], shared[1])
  assert.equal(events[0], "run_start")
  assert.equal(events.at(-1), "run_end")
  assert.deepEqual(starts, [
    {
      id: "call-1",
      permissions: 0,
      info: { kind: "edit", title: "Write example.txt", locations: [{ path: join(root, args.path) }] },
    },
  ])
  assert.deepEqual(checked, ["call-1"])
  assert.equal(await readFile(join(root, args.path), "utf8"), "未修改")
  assert.equal(requests.length, 2)
  const messages = JSON.parse(requests[1]!).messages
  assert.deepEqual(JSON.parse(messages.at(-2).tool_calls[0].function.arguments), args)
})

test("文件工具在执行前提供操作分类、标题和绝对路径", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-describe-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = createTools({ workDir: root, configDir: join(root, "config") })
  const path = "src/example.ts"
  const absolute = join(root, path)
  for (const [name, kind, title, args] of [
    ["read", "read", `Read ${path}`, { path }],
    ["write", "edit", `Write ${path}`, { path, content: "new" }],
    ["edit", "edit", `Edit ${absolute}`, { path: absolute, oldText: "old", newText: "new" }],
  ] as const) {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool?.describe, name)
    assert.equal(tool.kind, kind)
    assert.deepEqual(tool.describe(args), { title, locations: [{ path: absolute }] })
  }
  await assert.rejects(readFile(absolute), { code: "ENOENT" })
})

test("write 区分新建与已有空文件，edit 返回完整文件变更", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-diff-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = createTools({ workDir: root, configDir: root })
  const write = tools.find((tool) => tool.name === "write")
  const edit = tools.find((tool) => tool.name === "edit")
  assert.ok(write && edit)
  const context = { onUpdate: async () => {} }
  const path = "nested/file.txt"
  const file = join(root, path)
  const created = await write.execute({ path, content: "" }, context)
  assert.deepEqual(created.data, {
    type: "file",
    changes: { addedLines: 0, removedLines: 0 },
    diff: { path: file, oldText: null, newText: "" },
  })
  const content = "标题\r\n原文\r\n"
  const written = await write.execute({ path, content }, context)
  assert.deepEqual(written.data, {
    type: "file",
    changes: { addedLines: 2, removedLines: 0 },
    diff: { path: file, oldText: "", newText: content },
  })
  const edited = await edit.execute({ path, oldText: "原文", newText: "修改" }, context)
  const updated = "标题\r\n修改\r\n"
  assert.deepEqual(edited.data, {
    type: "file",
    changes: { addedLines: 1, removedLines: 1 },
    diff: { path: file, oldText: content, newText: updated },
  })
  assert.equal(await readFile(file, "utf8"), updated)
})

test("取消 write 和 edit 时保留原文件，后续调用仍可写入", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-write-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = createTools({ workDir: root, configDir: join(root, "config") })
  const write = tools.find((tool) => tool.name === "write")
  const edit = tools.find((tool) => tool.name === "edit")
  assert.ok(write && edit)
  const context = { onUpdate: async () => {} }
  const cancelled = { ...context, signal: AbortSignal.abort() }
  const path = "nested/file.txt"
  const file = join(root, path)
  const args = { path, content: "原始内容" }
  await assert.rejects(write.execute(args, cancelled), { name: "AbortError" })
  await assert.rejects(readFile(join(root, "nested")), { code: "ENOENT" })
  await write.execute(args, context)
  await assert.rejects(write.execute({ path, content: "覆盖" }, cancelled), {
    name: "AbortError",
  })
  assert.equal(await readFile(file, "utf8"), args.content)
  const change = { path, oldText: "原始", newText: "修改" }
  await assert.rejects(edit.execute(change, cancelled), { name: "AbortError" })
  assert.equal(await readFile(file, "utf8"), args.content)
  await edit.execute(change, context)
  assert.equal(await readFile(file, "utf8"), "修改内容")
})

test("Runtime 装配内置工具，并将项目指令和已发现的 skills 提供给 Agent", async (t) => {
  const workDir = await mkdtemp(join(tmpdir(), "nelvo-setup-"))
  t.after(() => rm(workDir, { recursive: true, force: true }))
  const configDir = join(workDir, "config")
  const skillDir = join(workDir, ".nelvo", "skills", "setup-test-skill")
  await mkdir(skillDir, { recursive: true })
  await Promise.all([
    writeFile(join(workDir, "AGENTS.md"), "项目测试指令"),
    writeFile(join(workDir, "fixture.txt"), "工作目录中的测试内容"),
    writeFile(join(skillDir, "SKILL.md"), "---\nname: setup-test-skill\ndescription: 装配测试\n---\n测试技能正文"),
  ])

  const requests: string[] = []
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(init?.body))
    const chunk = { id: "reply", choices: [{ index: 0, finish_reason: "stop", delta: { content: "OK" } }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  })
  await mkdir(configDir, { recursive: true })
  await writeFile(join(configDir, "auth.toml"), '[deepseek]\napiKey = "test"')
  const runtime = await AgentRuntime.create(workDir, configDir, {
    model: { id: "custom-model", provider: "deepseek" },
  })
  await runtime.prompt("测试技能装配")
  assert.equal(requests.length, 1)
  const request = JSON.parse(requests[0]!)
  assert.equal(request.messages[0].role, "system")
  const systemPrompt = request.messages[0].content
  assert.deepEqual(
    request.tools.map((tool: { function: { name: string } }) => tool.function.name).sort(),
    ["edit", "read", "write"],
  )
  assert.match(systemPrompt, /项目测试指令/)
  assert.match(systemPrompt, /<name>setup-test-skill<\/name>/)

  const skillPath = join(skillDir, "SKILL.md")
  assert.ok(systemPrompt.includes(`<location>${skillPath}</location>`))
  assert.doesNotMatch(systemPrompt, /测试技能正文|load-skill/)
  const read = createTools({ workDir, configDir }).find((tool) => tool.name === "read")
  assert.ok(read)
  const context = { onUpdate: async () => {} }
  const cancelled = { ...context, signal: AbortSignal.abort() }
  await assert.rejects(read.execute({ path: "fixture.txt" }, cancelled), {
    name: "AbortError",
  })
  await assert.rejects(read.execute({ path: skillPath }, cancelled), { name: "AbortError" })
  assert.equal((await read.execute({ path: "fixture.txt" }, context)).content, "工作目录中的测试内容")
  assert.equal((await read.execute({ path: skillPath }, context)).content, await readFile(skillPath, "utf8"))
})
