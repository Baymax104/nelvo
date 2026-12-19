import {
    backgroundAnsi,
    foregroundAnsi,
    getTerminalColorMode,
    parseColor,
    stripTerminalSequences,
    type Terminal,
    TuiAltScreen,
    TuiMainScreen,
    visibleWidth,
} from "@earendil-works/pi-tui"
import type { RunResult } from "@nelvo/agent"
import type { RuntimeEvent, RuntimeRunEvent } from "@nelvo/runtime"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { attachAgent } from "../src/agent-adapter.ts"

type WithoutRunId<T> = T extends {runId: string} ? Omit<T, "runId"> : never

function createHarness(t: TestContext, fullscreen = true) {
    let onInput: ((data: string) => void) | undefined
    let listener: ((event: RuntimeEvent) => void) | undefined
    let resolvePrompt: ((result: RunResult) => void) | undefined
    let rejectPrompt: ((error: Error) => void) | undefined
    const prompts: string[] = []
    const writes: string[] = []
    const noop = () => {}
    const terminal = {
        columns: 100,
        rows: 30,
        kittyProtocolActive: false,
        start: input => { onInput = input },
        stop: noop,
        drainInput: async () => {},
        write: data => { writes.push(data) },
        moveBy: noop,
        hideCursor: noop,
        showCursor: noop,
        clearLine: noop,
        clearFromCursor: noop,
        clearScreen: noop,
        setTitle: noop,
        setProgress: noop,
        setProgramStatus: noop,
    } satisfies Terminal
    const tui = fullscreen ? new TuiAltScreen(terminal) : new TuiMainScreen(terminal)
    const detach = attachAgent(tui, {
        events$: {
            subscribe(next) {
                listener = next
                return {unsubscribe() { listener = undefined }}
            },
        },
        prompt(text) {
            prompts.push(text)
            return new Promise<RunResult>((resolve, reject) => {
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
        tui,
        terminal,
        writes,
        prompts,
        detach,
        input(data: string) {
            assert.ok(onInput)
            onInput(data)
        },
        render: (width = 100) => tui.render(width).map(stripTerminalSequences).join("\n"),
        renderAnsi: (width = 100) => tui.render(width),
        screen() {
            assert.ok(tui instanceof TuiAltScreen)
            tui.renderNow()
            return tui.getScreenLines().map(stripTerminalSequences)
        },
        emit(event: WithoutRunId<RuntimeRunEvent>) {
            listener?.({...event, runId: "run-1"})
        },
        resolve(result: RunResult = {finishReason: "completed"}) {
            assert.ok(resolvePrompt)
            resolvePrompt(result)
        },
        reject(error: Error) {
            assert.ok(rejectPrompt)
            rejectPrompt(error)
        },
    }
}

test("全屏占满终端，空会话和窗口缩放时输入框、页脚固定在底部", t => {
    const {tui, terminal, screen, input, writes} = createHarness(t)
    assert.equal(tui.mode, "fullscreen")
    assert.ok(writes.join("").includes("\x1b[?1049h"))
    input("输入内容")
    for (const [columns, rows] of [[100, 30], [40, 12], [18, 8]] as const) {
        terminal.columns = columns
        terminal.rows = rows
        const lines = screen()
        assert.equal(lines.length, rows)
        assert.equal(lines[0]?.trim(), "Nelvo")
        assert.match(lines.at(-4)!, /^─/)
        assert.match(lines.at(-3)!, /输入内容/)
        assert.match(lines.at(-2)!, /^─/)
        assert.ok(lines.at(-1)!.trimEnd().endsWith("glm-5.3"))
        assert.ok(lines.every(line => visibleWidth(line) <= columns))
    }
})

test("长会话自动跟随输出，翻页和鼠标滚动不移动输入区，返回底部恢复跟随", t => {
    const {tui, screen, input, emit} = createHarness(t)
    assert.ok(tui instanceof TuiAltScreen)
    emit({type: "message_end", message: {
        id: "long", role: "assistant",
        content: [{type: "text", text: Array.from({length: 80}, (_, i) => `消息行 ${i + 1}`).join("\n")}],
    }})
    input("保留输入")
    const bottom = screen()
    const controls = bottom.slice(-4)
    assert.match(bottom.join("\n"), /消息行 80/)
    assert.equal(tui.isFollowingOutput, true)
    const bottomTop = tui.viewportTop

    input("\x1b[5~")
    const earlier = screen()
    assert.ok(tui.viewportTop < bottomTop)
    assert.equal(tui.isFollowingOutput, false)
    assert.deepEqual(earlier.slice(-4), controls)
    assert.doesNotMatch(earlier.join("\n"), /消息行 80/)
    const pausedTop = tui.viewportTop
    emit({type: "message_update", event: {type: "text_delta", contentIndex: 0, delta: "新增回复"}})
    assert.doesNotMatch(screen().join("\n"), /新增回复/)
    assert.equal(tui.viewportTop, pausedTop)

    input("\x1b[1;5F")
    assert.match(screen().join("\n"), /新增回复/)
    assert.equal(tui.isFollowingOutput, true)
    assert.deepEqual(screen().slice(-4), controls)
    input("\x1b[<64;10;5M")
    screen()
    assert.equal(tui.isFollowingOutput, false)
    input("\x1b[1;5H")
    assert.match(screen().join("\n"), /消息行 1\s*\n/)
    assert.deepEqual(screen().slice(-4), controls)
})

test("矮终端中的多行输入保留光标所在行和模型页脚", t => {
    const {terminal, screen, input} = createHarness(t)
    terminal.rows = 8
    terminal.columns = 40
    for (let index = 1; index <= 12; index++) {
        if (index > 1) input("\n")
        input(`输入行 ${index}`)
    }
    const lines = screen()
    assert.equal(lines.length, 8)
    assert.match(lines.join("\n"), /输入行 12/)
    assert.ok(lines.at(-1)!.trimEnd().endsWith("glm-5.3"))
})

test("退出全屏恢复主屏幕并输出完整历史，兼容普通屏幕渲染", t => {
    const {tui, emit, screen, writes, detach} = createHarness(t)
    for (const content of ["首条消息", ...Array.from({length: 40}, (_, i) => `历史 ${i}`), "末条消息"]) {
        emit({type: "message_end", message: {id: content, role: "user", content}})
    }
    screen()
    detach()
    writes.length = 0
    tui.stop()
    const output = writes.join("")
    assert.ok(output.includes("\x1b[?1049l"))
    assert.match(output, /首条消息/)
    assert.match(output, /末条消息/)
    assert.ok(output.indexOf("首条消息") < output.indexOf("末条消息"))

    const regular = createHarness(t, false)
    regular.emit({type: "message_end", message: {id: "regular", role: "user", content: "普通屏幕"}})
    assert.match(regular.render(), /普通屏幕/)
})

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
        if (width === 18) {
            assert.match(footer, /…/)
        }
        if (width >= 40) {
            assert.ok(footer.startsWith(" E:\\projects\\nelvo "))
            assert.match(lines[1]!, /Enter 发送\s+Ctrl\+J 换行\s+Ctrl\+C 退出/)
        }
    }
})

test("标题和编辑器边框使用绿蓝渐变，用户消息使用深青蓝底色", t => {
    const {renderAnsi, emit} = createHarness(t)
    emit({type: "message_end", message: {id: "u", role: "user", content: "主题预览"}})
    const lines = renderAnsi(80)
    const mode = getTerminalColorMode()
    const mint = foregroundAnsi(parseColor("#41cca2"), mode)
    const blue = foregroundAnsi(parseColor("#62aaf2"), mode)
    for (const line of [lines[0]!, lines.at(-4)!, lines.at(-2)!]) {
        assert.ok(line.includes(mint) && line.indexOf(blue) > line.indexOf(mint))
    }
    const userLine = lines.find(line => line.includes("主题预览"))
    assert.ok(userLine?.includes(backgroundAnsi(parseColor("#173946"), mode)))
    assert.ok(lines.at(-1)!.includes(`${blue}glm-5.3`))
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

test("并行工具用单行显示参数和状态，隐藏工具返回内容", t => {
    t.mock.timers.enable({apis: ["setInterval"]})
    const {render, emit} = createHarness(t)
    const first = {id: "tool-a", name: "first-tool", arguments: {path: "README.md"}}
    const second = {id: "tool-b", name: "second-tool", arguments: {path: "missing\nfile.txt"}}
    const toolLine = (name: string, width?: number) => render(width).split("\n").find(line => line.includes(name))?.trimEnd()
    emit({type: "tool_execute_start", toolCall: first, info: {kind: "other", title: first.name}})
    emit({type: "tool_execute_start", toolCall: second, info: {kind: "other", title: second.name}})
    emit({type: "tool_execute_update", toolCall: second, progress: 50})
    assert.equal(toolLine(first.name)?.trim(), '🔧︎  first-tool {"path":"README.md"} ◐')
    assert.equal(toolLine(second.name)?.trim(), '🔧︎  second-tool {"path":"missing\\nfile.txt"} ◐')
    t.mock.timers.tick(80)
    assert.match(toolLine(first.name)!, / ◓$/)

    const failed = {role: "tool" as const, toolCallId: second.id, content: "tool failed", isError: true}
    emit({type: "tool_execute_end", toolCall: second, toolResult: failed})
    emit({type: "message_end", message: failed})
    t.mock.timers.tick(80)
    assert.match(toolLine(first.name)!, / ◑$/)
    assert.match(toolLine(second.name)!, / ✗$/)

    const succeeded = {role: "tool" as const, toolCallId: first.id, content: "tool succeeded"}
    emit({type: "tool_execute_end", toolCall: first, toolResult: succeeded})
    emit({type: "message_end", message: succeeded})
    assert.equal(toolLine(first.name)?.trim(), '🔧︎  first-tool {"path":"README.md"} ✓')
    const halfWidth = toolLine(first.name, 48)!
    assert.match(halfWidth, /… ✓$/)
    assert.equal(visibleWidth(halfWidth), 24)
    const narrow = toolLine(first.name, 22)!
    assert.match(narrow, /… ✓$/)
    assert.ok(visibleWidth(narrow) <= 22)
    assert.doesNotMatch(render(), /tool failed|tool succeeded/)
})

test("内置文件工具显示路径，写入和编辑完成后显示增删行数", t => {
    const {render, emit} = createHarness(t)
    const read = {id: "read", name: "read", arguments: {path: "E:\\projects\\nelvo\\README.md"}}
    const write = {id: "write", name: "write", arguments: {path: "new.txt", content: "写入正文"}}
    const longPath = `docs/${"文件名".repeat(20)}.txt`
    const edit = {id: "edit", name: "edit", arguments: {path: longPath, oldText: "被替换正文", newText: "编辑正文"}}
    for (const toolCall of [read, write, edit]) emit({type: "tool_execute_start", toolCall: toolCall, info: {kind: "other", title: toolCall.name}})
    const toolResult = (toolCallId: string) => ({role: "tool" as const, toolCallId, content: "工具结果正文"})
    emit({type: "tool_execute_end", toolCall: read, toolResult: toolResult(read.id)})
    emit({
        type: "tool_execute_end", toolCall: write, toolResult: toolResult(write.id),
        data: {type: "file", changes: {addedLines: 3, removedLines: 0},
            diff: {path: write.arguments.path, oldText: null, newText: write.arguments.content}},
    })
    emit({
        type: "tool_execute_end", toolCall: edit, toolResult: toolResult(edit.id),
        data: {type: "file", changes: {addedLines: 10, removedLines: 1},
            diff: {path: edit.arguments.path, oldText: edit.arguments.oldText, newText: edit.arguments.newText}},
    })

    const frame = render(120)
    const lines = frame.split("\n").map(line => line.trim())
    assert.ok(lines.includes(`🕮  read ${read.arguments.path} ✓`))
    assert.ok(lines.includes("✎  write new.txt +3 -0 ✓"))
    const editLine = lines.find(line => line.startsWith("✎  edit docs/"))
    assert.ok(editLine)
    assert.match(editLine, /… \+10 -1 ✓$/)
    assert.ok(visibleWidth(editLine) <= 60)
    assert.doesNotMatch(frame, /写入正文|被替换正文|编辑正文|工具结果正文/)
})

test("只有工具的回复也有上下内边距，连续工具行保持紧凑", t => {
    const {render, emit} = createHarness(t)
    emit({type: "message_end", message: {id: "u", role: "user", content: "读取文件"}})
    for (const path of ["README.md", "notes.md"]) {
        const toolCall = {id: path, name: "read", arguments: {path}}
        emit({type: "message_end", message: {id: `a-${path}`, role: "assistant", content: [{type: "toolCall", ...toolCall}]}})
        emit({type: "tool_execute_start", toolCall: toolCall, info: {kind: "other", title: toolCall.name}})
        emit({type: "tool_execute_end", toolCall, toolResult: {role: "tool", toolCallId: path, content: "文件正文"}})
    }
    emit({type: "run_end", finishReason: "completed"})
    const lines = render(80).split("\n").map(line => line.trimEnd())
    const user = lines.indexOf(" 读取文件")
    assert.ok(user >= 0)
    assert.deepEqual(lines.slice(user + 1, user + 6), ["", "", " 🕮  read README.md ✓", " 🕮  read notes.md ✓", ""])
    assert.match(lines[user + 6]!, /^─/)
})

test("取消运行后清除草稿并允许再次提交", async t => {
    const {input, render, prompts, emit, resolve} = createHarness(t)
    input("first")
    input("\r")
    emit({type: "message_update", event: {type: "text_delta", contentIndex: 0, delta: "partial reply"}})
    emit({type: "run_end", finishReason: "cancelled"})
    resolve({finishReason: "cancelled"})
    await Promise.resolve()
    assert.doesNotMatch(render(), /partial reply/)
    assert.match(render(), /已取消/)
    input("second")
    input("\r")
    assert.deepEqual(prompts, ["first", "second"])
    resolve()
})

test("错误结束待处理工具并清除草稿，解除订阅后停止提交", async t => {
    const {input, render, prompts, emit, resolve, reject, detach} = createHarness(t)
    input("with tools")
    input("\r")
    const pending = {id: "tool-a", name: "pending-tool", arguments: {}}
    emit({type: "tool_execute_start", toolCall: pending, info: {kind: "other", title: pending.name}})
    emit({type: "message_update", event: {type: "text_delta", contentIndex: 0, delta: "partial reply"}})
    const error = new Error("model failed")
    emit({type: "run_end", finishReason: "error", error})
    assert.match(render(), /pending-tool \{\} ✗/)
    assert.doesNotMatch(render(), /partial reply/)
    assert.match(render(), /运行失败 · model failed/)
    resolve({finishReason: "error", error})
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
