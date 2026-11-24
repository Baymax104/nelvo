import {
    Box,
    type Component,
    Container,
    Editor,
    type EditorTheme,
    getTerminalColorMode,
    isViewportTUI,
    Loader,
    Markdown,
    type MarkdownTheme,
    mixColors,
    parseColor,
    replaceControlCharacters,
    ScrollView,
    Spacer,
    stripTerminalSequences,
    styleText,
    Text,
    TruncatedText,
    truncateToWidth,
    type TUI,
    visibleWidth,
    VStack,
} from "@earendil-works/pi-tui"
import type { Agent, AgentEvent } from "@nelvo/agent"

const messagePadding = 1
const colorMode = getTerminalColorMode()
const palette = {
    mint: parseColor("#41cca2"),
    blue: parseColor("#62aaf2"),
    muted: parseColor("#95adb7"),
    promptBackground: parseColor("#173946"),
    promptText: parseColor("#e5f3f7"),
    green: parseColor("#81dca7"),
    red: parseColor("#f1949f"),
}
const accent = (text: string) => styleText(text, {fg: palette.mint}, colorMode)
const blue = (text: string) => styleText(text, {fg: palette.blue}, colorMode)
const muted = (text: string) => styleText(text, {fg: palette.muted}, colorMode)
const success = (text: string) => styleText(text, {fg: palette.green}, colorMode)
const failure = (text: string) => styleText(text, {fg: palette.red}, colorMode)
const gradientSteps = 24
const gradientStops = Array.from({length: gradientSteps}, (_, index) =>
    mixColors(palette.mint, palette.blue, index / (gradientSteps - 1), "srgb"),
)

function brandGradient(text: string): string {
    const characters = Array.from(text)
    const segments = Math.min(characters.length, gradientStops.length)
    if (segments < 2) {
        return accent(text)
    }

    return Array.from({length: segments}, (_, index) => {
        const start = Math.floor(index * characters.length / segments)
        const end = Math.floor((index + 1) * characters.length / segments)
        const colorIndex = Math.round(index * (gradientStops.length - 1) / (segments - 1))
        return styleText(characters.slice(start, end).join(""), {fg: gradientStops[colorIndex]!}, colorMode)
    }).join("")
}

const toolFrames = ["◐", "◓", "◑", "◒"].map(accent)
const toolSucceeded = success("✓")
const toolFailed = failure("✗")
const bold = (text: string) => styleText(text, {bold: true}, colorMode)
const underline = (text: string) => styleText(text, {underline: true}, colorMode)
const promptBackground = (text: string) => styleText(text, {bg: palette.promptBackground}, colorMode)
const markdownTheme: MarkdownTheme = {
    heading: text => bold(accent(text)),
    link: text => underline(blue(text)),
    linkUrl: muted,
    code: blue,
    codeBlock: accent,
    codeBlockBorder: muted,
    quote: muted,
    quoteBorder: muted,
    hr: muted,
    listBullet: accent,
    bold,
    italic: text => styleText(text, {italic: true}, colorMode),
    strikethrough: text => styleText(text, {strikethrough: true}, colorMode),
    underline,
}
const editorTheme: EditorTheme = {
    borderColor: brandGradient,
    selectList: {
        selectedPrefix: accent,
        selectedText: accent,
        description: muted,
        scrollInfo: muted,
        noMatch: muted,
    },
}

function terminalText(text: string): string {
    return stripTerminalSequences(text)
        .replaceAll("\r\n", "\n")
        .replaceAll("\t", "    ")
        .split("\n")
        .map(replaceControlCharacters)
        .join("\n")
}

function formatLineChanges(data: unknown): string | undefined {
    if (typeof data !== "object" || data === null || !("addedLines" in data) || !("removedLines" in data)) {
        return
    }
    const {addedLines, removedLines} = data
    if (typeof addedLines !== "number" || typeof removedLines !== "number") {
        return
    }
    return `${success(`+${addedLines}`)} ${failure(`-${removedLines}`)}`
}

// 调用方负责 TUI 的启动和停止。返回的函数解除 Agent 订阅和输入回调。
export function attachAgent(
    tui: TUI,
    agent: Pick<Agent, "prompt" | "subscribe">,
    {cwd, modelId}: {cwd: string; modelId: string},
): () => void {
    const transcript = new Container()
    const status = new Container()
    let loader: Loader | undefined
    const editor = new Editor(tui, editorTheme, {paddingX: messagePadding})
    const tools = new Map<string, {icon?: string; changes?: string}>()
    let toolFrame = 0
    let toolTimer: ReturnType<typeof setInterval> | undefined
    const textParts = new Map<number, string>()
    let assistantReply: Box | undefined
    let draft: { row: Container; markdown: Markdown } | undefined
    let disposed = false
    const directory = terminalText(cwd).replaceAll("\n", " ")
    const model = terminalText(modelId).replaceAll("\n", " ")
    const modelWidth = visibleWidth(model)

    const history = new VStack([
        new TruncatedText(` ${bold(brandGradient("Nelvo"))}`),
        new TruncatedText(muted(" Enter 发送   Ctrl+J 换行   Ctrl+C 退出")),
        new Spacer(1),
        transcript,
    ])
    const footer: Component = {
        render(width) {
            const margin = width >= modelWidth + 2 ? " " : ""
            const contentWidth = width - margin.length * 2
            const modelLabel = truncateToWidth(model, contentWidth, "…")
            const remaining = contentWidth - visibleWidth(modelLabel)
            const pathLabel = truncateToWidth(directory, Math.max(0, remaining - 2), "…")
            const gap = " ".repeat(remaining - visibleWidth(pathLabel))
            return [margin + muted(pathLabel) + gap + blue(modelLabel) + margin]
        },
        invalidate() {},
    }
    const controls = new VStack([
        status,
        {component: editor, minSize: 3},
        {component: footer, shrink: 0},
    ])
    if (isViewportTUI(tui)) {
        const layout = new VStack([
            {component: new ScrollView(history, {follow: "end", primary: true}), basis: 0, grow: 1, minSize: 1},
            {component: controls, minSize: 4},
        ])
        // 退出全屏时输出完整会话，避免 basis: 0 截断非视口渲染的历史。
        layout.render = width => [...history.render(width), ...controls.render(width)]
        tui.setLayoutRoot(layout)
    } else {
        tui.addChild(history)
        tui.addChild(controls)
    }
    tui.setFocus(editor)

    function showWorking(): void {
        if (loader) {
            return
        }
        status.clear()
        loader = new Loader(tui, accent, muted, "Working...")
        status.addChild(loader)
    }

    function showStatus(message: string, color = muted): void {
        loader?.stop()
        loader = undefined
        status.clear()
        if (!assistantReply) {
            status.addChild(new Spacer(1))
        }
        if (message) {
            status.addChild(new Text(color(message), messagePadding, 0))
        }
    }

    function stopToolAnimation(): void {
        clearInterval(toolTimer)
        toolTimer = undefined
    }

    function failPendingTools(): void {
        for (const tool of tools.values()) tool.icon = toolFailed
        tools.clear()
        stopToolAnimation()
    }

    function getAssistantReply(): Box {
        if (!assistantReply) {
            assistantReply = new Box(messagePadding, 1)
            transcript.addChild(assistantReply)
        }
        return assistantReply
    }

    function showAssistant(text: string): void {
        if (!draft) {
            const reply = getAssistantReply()
            const row = new Container()
            const markdown = new Markdown("", 0, 0, markdownTheme)
            if (reply.children.length) {
                row.addChild(new Spacer(1))
            }
            row.addChild(markdown)
            reply.addChild(row)
            draft = {row, markdown}
        }
        draft.markdown.setText(terminalText(text))
    }

    function discardDraft(): void {
        if (draft && assistantReply) {
            assistantReply.removeChild(draft.row)
            if (!assistantReply.children.length) {
                transcript.removeChild(assistantReply)
                assistantReply = undefined
            }
        }
        draft = undefined
        textParts.clear()
    }

    function showError(error: unknown): void {
        discardDraft()
        failPendingTools()
        const message = error instanceof Error ? error.message : String(error)
        showStatus(`运行失败 · ${terminalText(message)}`, failure)
    }

    function handleEvent(event: AgentEvent): void {
        if (disposed) {
            return
        }
        switch (event.type) {
            case "run_start":
            case "turn_end":
                showWorking()
                break
            case "message_update": {
                if (event.event.type !== "text_delta") {
                    return
                }
                const {contentIndex, delta} = event.event
                textParts.set(contentIndex, (textParts.get(contentIndex) ?? "") + delta)
                const text = [...textParts.entries()].sort(([a], [b]) => a - b)
                    .map(([, content]) => content).join("\n\n")
                if (text.trim()) {
                    showAssistant(text)
                }
                break
            }
            case "message_end": {
                const message = event.message
                if (message.role === "user") {
                    const text = styleText(terminalText(message.content), {fg: palette.promptText}, colorMode)
                    if (!assistantReply && transcript.children.length) {
                        transcript.addChild(new Spacer(1))
                    }
                    assistantReply = undefined
                    transcript.addChild(new Text(text, messagePadding, 1, promptBackground))
                } else if (message.role === "assistant") {
                    const text = message.content.filter(part => part.type === "text")
                        .map(part => part.text).join("\n\n")
                    if (text.trim()) {
                        showAssistant(text)
                        draft = undefined
                        textParts.clear()
                    } else {
                        discardDraft()
                    }
                } else {
                    return
                }
                break
            }
            case "turn_retry":
                discardDraft()
                failPendingTools()
                showStatus(`第 ${event.retry} 次重试`)
                break
            case "tool_execute_start": {
                const {id, name, arguments: args} = event.toolCall
                if (tools.has(id)) {
                    return
                }
                const tool: {icon?: string; changes?: string} = {}
                const isFileTool = name === "read" || name === "write" || name === "edit"
                const symbol = name === "read" ? "🕮" : isFileTool ? "✎" : "🔧︎"
                const parameters = isFileTool ? (typeof args.path === "string" ? args.path : "") : JSON.stringify(args)
                const title = `${muted(symbol)}  ${terminalText(name).replaceAll("\n", " ")}`
                const titleWidth = visibleWidth(title)
                const label = parameters ? `${title} ${muted(terminalText(parameters).replaceAll("\n", " "))}` : title
                tools.set(id, tool)
                getAssistantReply().addChild({
                    render(width) {
                        const icon = tool.icon ?? toolFrames[toolFrame]!
                        const changes = tool.changes
                        const showChanges = changes && width >= titleWidth + visibleWidth(changes) + visibleWidth(icon) + 3
                        const suffix = showChanges ? `${changes} ${icon}` : icon
                        const suffixWidth = visibleWidth(suffix) + 1
                        const rowWidth = Math.min(width, Math.max(Math.floor(width / 2), titleWidth + suffixWidth + 3))
                        const text = truncateToWidth(label, rowWidth - suffixWidth, "…")
                        return [text ? `${text} ${suffix}` : suffix]
                    },
                    invalidate() {},
                })
                if (!toolTimer) {
                    toolFrame = 0
                    toolTimer = setInterval(() => {
                        toolFrame = (toolFrame + 1) % toolFrames.length
                        tui.requestRender()
                    }, 80)
                }
                break
            }
            case "tool_execute_end": {
                const {id, name} = event.toolCall
                const {data, isError} = event.toolResult
                const tool = tools.get(id)
                if (!tool) {
                    return
                }
                tool.icon = isError ? toolFailed : toolSucceeded
                if (!isError && (name === "write" || name === "edit")) {
                    tool.changes = formatLineChanges(data)
                }
                tools.delete(id)
                if (tools.size === 0) {
                    stopToolAnimation()
                }
                break
            }
            case "run_end": {
                const labels = {completed: "", maxTurns: "已达到最大轮数", error: "运行失败"}
                discardDraft()
                failPendingTools()
                showStatus(labels[event.finishReason])
                break
            }
            case "error":
                showError(event.error)
                break
            default:
                return
        }
        tui.requestRender()
    }

    async function submit(text: string): Promise<void> {
        if (disposed || editor.disableSubmit || !text.trim()) {
            return
        }
        editor.disableSubmit = true
        showWorking()
        tui.requestRender()
        try {
            await agent.prompt(text)
        } catch (error) {
            if (!disposed) {
                showError(error)
            }
        } finally {
            if (!disposed) {
                editor.disableSubmit = false
                tui.requestRender()
            }
        }
    }

    const unsubscribe = agent.subscribe(handleEvent)
    editor.onSubmit = text => { void submit(text) }
    return () => {
        if (disposed) {
            return
        }
        disposed = true
        loader?.stop()
        failPendingTools()
        unsubscribe()
        editor.onSubmit = undefined
    }
}
