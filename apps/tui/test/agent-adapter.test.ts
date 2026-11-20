import assert from "node:assert/strict"
import {test, type TestContext} from "node:test"
import {stripTerminalSequences, type Terminal, TuiMainScreen, visibleWidth} from "@earendil-works/pi-tui"
import type {Agent, LoopEvent} from "@nelvo/agent"
import {attachAgent} from "../src/agent-adapter.ts"

function createHarness(t: TestContext) {
    let onInput: ((data: string) => void) | undefined
    let listener: Parameters<Agent["subscribe"]>[0] | undefined
    let resolvePrompt: (() => void) | undefined
    let rejectPrompt: ((error: Error) => void) | undefined
    const prompts: string[] = []
    const noop = () => {}
    const terminal: Terminal = {
        columns: 100,
        rows: 30,
        kittyProtocolActive: false,
        start: input => { onInput = input },
        stop: noop,
        drainInput: async () => {},
        write: noop,
        moveBy: noop,
        hideCursor: noop,
        showCursor: noop,
        clearLine: noop,
        clearFromCursor: noop,
        clearScreen: noop,
        setTitle: noop,
        setProgress: noop,
        setProgramStatus: noop,
    }
    const tui = new TuiMainScreen(terminal)
    const detach = attachAgent(tui, {
        subscribe(next) {
            listener = next
            return () => { listener = undefined }
        },
        prompt(text) {
            prompts.push(text)
            return new Promise<void>((resolve, reject) => {
                resolvePrompt = resolve
                rejectPrompt = reject
            })
        },
    }, {cwd: "E:\\projects\\nelvo", modelId: "glm-5.3"})
    tui.start()
    t.after(() => {
        detach()
        tui.stop()
    })
    return {
        prompts,
        detach,
        input(data: string) {
            assert.ok(onInput)
            onInput(data)
        },
        render: (width = 100) => tui.render(width).map(stripTerminalSequences).join("\n"),
        renderAnsi: (width = 100) => tui.render(width),
        emit(event: LoopEvent) {
            listener?.({...event, runId: "run-1"})
        },
        resolve() {
            assert.ok(resolvePrompt)
            resolvePrompt()
        },
        reject(error: Error) {
            assert.ok(rejectPrompt)
            rejectPrompt(error)
        },
    }
}

test("页眉、输入框和页脚按顺序渲染，窄终端优先保留模型名", t => {
    const {render} = createHarness(t)
    for (const width of [8, 18, 40, 80]) {
        const lines = render(width).split("\n")
        assert.equal(lines[0]?.trim(), "Nelvo")
        assert.match(lines.at(-4)!, /^─/)
        assert.match(lines.at(-2)!, /^─/)
        const footer = lines.at(-1)!
        assert.equal(visibleWidth(footer), width)
        assert.ok(footer.trimEnd().endsWith("glm-5.3"))
        assert.ok(lines.every(line => visibleWidth(line) <= width))
        if (width === 18) assert.match(footer, /…/)
        if (width >= 40) {
            assert.ok(footer.startsWith(" E:\\projects\\nelvo "))
            assert.match(lines[1]!, /Enter 发送\s+Ctrl\+J 换行\s+Ctrl\+C 退出/)
        }
    }
})

test("用户消息带底色并保留原文，与助手回复之间各留一空行", t => {
    const {renderAnsi, emit} = createHarness(t)
    emit({type: "message_end", message: {id: "u", role: "user", content: "**用户正文**"}})
    emit({type: "message_end", message: {id: "a", role: "assistant", content: [{type: "text", text: "**助手正文**\n\n末段"}]}})
    emit({type: "message_end", message: {id: "u-2", role: "user", content: "下一问"}})
    const lines = renderAnsi()
    const plainLines = lines.map(line => stripTerminalSequences(line).trimEnd())
    const prompt = plainLines.indexOf(" **用户正文**")
    const answer = plainLines.indexOf(" 助手正文")
    const lastParagraph = plainLines.indexOf(" 末段")
    const followUp = plainLines.indexOf(" 下一问")
    assert.ok(prompt >= 0 && prompt < answer && answer < lastParagraph && lastParagraph < followUp)
    const hasBackground = (line: string) => line.includes("\x1b[48;")
    assert.ok(hasBackground(lines[prompt]!))
    assert.ok(!hasBackground(lines[answer]!))
    assert.deepEqual(plainLines.slice(prompt + 1, answer), ["", ""])
    assert.deepEqual(lines.slice(prompt + 1, answer).map(hasBackground), [true, false])
    assert.deepEqual(plainLines.slice(lastParagraph + 1, followUp), ["", ""])
    assert.deepEqual(lines.slice(lastParagraph + 1, followUp).map(hasBackground), [false, true])
})

test("已移除的模型预览命令按普通文本提交", t => {
    const {input, prompts, resolve} = createHarness(t)
    input("/model")
    input("\r")
    assert.deepEqual(prompts, ["/model"])
    resolve()
})

test("中文多行粘贴后可移动光标、删除整个 emoji 和插入换行", t => {
    const {input, render, prompts, resolve} = createHarness(t)
    input("\x1b[200~第一行\r\n第二行👩‍💻\x1b[201~")
    input("\x7f")
    input("\x1b[D")
    input("新")
    input("\x1b[C")
    input("\x0a")
    input("第三行")
    const lines = render(8).split("\n")
    assert.ok(lines.every(line => visibleWidth(line) <= 8))
    const editorStart = lines.findIndex(line => line.startsWith("─"))
    assert.equal(lines.slice(editorStart + 1, -2).map(line => line.trim()).join(""), "第一行第二新行第三行")
    assert.deepEqual(prompts, [])
    input("\r")
    assert.deepEqual(prompts, ["第一行\n第二新行\n第三行"])
    resolve()
})

test("加载动画逐帧更新，正常完成后回复和输入框之间只留一空行", t => {
    t.mock.timers.enable({apis: ["setInterval"]})
    const {render, emit} = createHarness(t)
    emit({type: "run_start"})
    emit({type: "message_end", message: {id: "u", role: "user", content: "问题"}})
    const workingLine = () => render().split("\n").find(line => line.includes("Working..."))
    const first = workingLine()
    assert.ok(first)
    t.mock.timers.tick(80)
    assert.notEqual(workingLine(), first)
    emit({type: "message_end", message: {id: "a", role: "assistant", content: [{type: "text", text: "回答"}]}})
    emit({type: "run_end", finishReason: "completed"})
    assert.equal(workingLine(), undefined)
    const lines = render().split("\n").map(line => line.trim())
    const index = lines.indexOf("回答")
    assert.ok(index >= 0)
    assert.equal(lines[index + 1], "")
    assert.match(lines[index + 2]!, /^─/)
})

test("提交只显示一次，流式回复按内容索引排列，重试只清除草稿", async t => {
    const {input, render, prompts, emit, resolve} = createHarness(t)
    input("\r")
    input("first prompt")
    input("\r")
    assert.deepEqual(prompts, ["first prompt"])
    assert.doesNotMatch(render(), /first prompt/)

    emit({type: "message_end", message: {id: "user-1", role: "user", content: "first prompt"}})
    assert.equal(render().match(/first prompt/g)?.length, 1)
    emit({type: "message_update", event: {type: "text_delta", contentIndex: 2, delta: "later"}})
    emit({type: "message_update", event: {type: "text_delta", contentIndex: 0, delta: "earlier"}})
    assert.match(render(), /earlier[\s\S]*later/)
    emit({
        type: "message_end",
        message: {id: "assistant-1", role: "assistant", content: [{type: "text", text: "**final answer**"}]},
    })
    assert.doesNotMatch(render(), /earlier|later/)
    assert.equal(render().match(/final answer/g)?.length, 1)

    emit({type: "message_update", event: {type: "text_delta", contentIndex: 0, delta: "discarded draft"}})
    assert.match(render(), /discarded draft/)
    emit({type: "turn_retry", retry: 1})
    emit({type: "turn_start"})
    assert.doesNotMatch(render(), /discarded draft/)
    assert.match(render(), /final answer/)
    assert.match(render(), /第 1 次重试/)

    input("second prompt")
    emit({type: "run_end", finishReason: "completed"})
    input("\r")
    assert.deepEqual(prompts, ["first prompt"])
    resolve()
    await Promise.resolve()
    input("\r")
    assert.deepEqual(prompts, ["first prompt", "second prompt"])
    resolve()
})

test("并行工具各自更新，错误清除草稿，解除订阅后停止提交", async t => {
    const {input, render, prompts, emit, resolve, reject, detach} = createHarness(t)
    input("with tools")
    input("\r")
    const first = {id: "tool-a", name: "first-tool", arguments: {}}
    const second = {id: "tool-b", name: "second-tool", arguments: {}}
    emit({type: "tool_execute_start", toolCall: first})
    emit({type: "tool_execute_start", toolCall: second})
    emit({type: "tool_execute_update", toolCall: second, progress: 50})
    assert.match(render(), /first-tool · 执行中/)
    assert.match(render(), /second-tool · 进度 50/)

    const result = {role: "tool" as const, toolCallId: second.id, content: "tool failed", isError: true}
    emit({type: "tool_execute_end", toolCall: second, toolResult: result})
    emit({type: "message_end", message: result})
    emit({type: "tool_execute_end", toolCall: first, toolResult: {
        role: "tool", toolCallId: first.id, content: "tool succeeded",
    }})
    assert.match(render(), /first-tool · 完成/)
    assert.match(render(), /second-tool · 失败/)
    assert.equal(render().match(/tool failed/g)?.length, 1)

    emit({type: "message_update", event: {type: "text_delta", contentIndex: 0, delta: "partial reply"}})
    emit({type: "error", error: new Error("model failed")})
    assert.doesNotMatch(render(), /partial reply/)
    assert.match(render(), /运行失败 · model failed/)
    resolve()
    await Promise.resolve()
    input("retry manually")
    input("\r")
    assert.deepEqual(prompts, ["with tools", "retry manually"])
    reject(new Error("prompt rejected"))
    await Promise.resolve()
    assert.match(render(), /运行失败 · prompt rejected/)

    detach()
    emit({type: "run_end", finishReason: "completed"})
    assert.match(render(), /运行失败 · prompt rejected/)
    input("after detach")
    input("\r")
    assert.deepEqual(prompts, ["with tools", "retry manually"])
})
