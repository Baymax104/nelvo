import {
    Container,
    Editor,
    type EditorTheme,
    getTerminalColorMode,
    Loader,
    Markdown,
    type MarkdownTheme,
    parseColor,
    replaceControlCharacters,
    Spacer,
    stripTerminalSequences,
    styleText,
    Text,
    TruncatedText,
    truncateToWidth,
    type TUI,
    visibleWidth,
} from "@earendil-works/pi-tui"
import type { Agent, AgentEvent } from "@nelvo/agent"

const messagePadding = 1
const colorMode = getTerminalColorMode()
const palette = {
    violet: parseColor("#b7a0e4"),
    muted: parseColor("#949dac"),
    promptBackground: parseColor("#253348"),
    promptText: parseColor("#e8ebf2"),
    green: parseColor("#a0c9ad"),
    red: parseColor("#ea9297"),
}
const accent = (text: string) => styleText(text, {fg: palette.violet}, colorMode)
const muted = (text: string) => styleText(text, {fg: palette.muted}, colorMode)
const failure = (text: string) => styleText(text, {fg: palette.red}, colorMode)
const bold = (text: string) => styleText(text, {bold: true}, colorMode)
const underline = (text: string) => styleText(text, {underline: true}, colorMode)
const promptBackground = (text: string) => styleText(text, {bg: palette.promptBackground}, colorMode)
const markdownTheme: MarkdownTheme = {
    heading: text => bold(accent(text)),
    link: text => underline(accent(text)),
    linkUrl: muted,
    code: accent,
    codeBlock: text => styleText(text, {fg: palette.green}, colorMode),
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
    borderColor: accent,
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
    const tools = new Map<string, Text>()
    const textParts = new Map<number, string>()
    let draft: { row: Container; markdown: Markdown } | undefined
    let disposed = false
    const directory = terminalText(cwd).replaceAll("\n", " ")
    const model = terminalText(modelId).replaceAll("\n", " ")
    const modelWidth = visibleWidth(model)

    tui.addChild(new TruncatedText(bold(accent(" Nelvo"))))
    tui.addChild(new TruncatedText(muted(" Enter 发送   Ctrl+J 换行   Ctrl+C 退出")))
    tui.addChild(new Spacer(1))
    tui.addChild(transcript)
    tui.addChild(status)
    tui.addChild(editor)
    tui.addChild({
        render(width) {
            const margin = width >= modelWidth + 2 ? " " : ""
            const contentWidth = width - margin.length * 2
            const modelLabel = truncateToWidth(model, contentWidth, "…")
            const remaining = contentWidth - visibleWidth(modelLabel)
            const pathLabel = truncateToWidth(directory, Math.max(0, remaining - 2), "…")
            const gap = " ".repeat(remaining - visibleWidth(pathLabel))
            return [margin + muted(pathLabel + gap + modelLabel) + margin]
        },
        invalidate() {},
    })
    tui.setFocus(editor)

    function showWorking(): void {
        if (loader) return
        status.clear()
        loader = new Loader(tui, accent, muted, "Working...")
        status.addChild(loader)
    }

    function showStatus(message: string, color = muted): void {
        loader?.stop()
        loader = undefined
        status.clear()
        status.addChild(new Spacer(1))
        if (message) status.addChild(new Text(color(message), messagePadding, 0))
    }

    function showAssistant(text: string): void {
        if (!draft) {
            const row = new Container()
            const markdown = new Markdown("", messagePadding, 0, markdownTheme)
            if (transcript.children.length) row.addChild(new Spacer(1))
            row.addChild(markdown)
            transcript.addChild(row)
            draft = {row, markdown}
        }
        draft.markdown.setText(terminalText(text))
    }

    function discardDraft(): void {
        if (draft) transcript.removeChild(draft.row)
        draft = undefined
        textParts.clear()
    }

    function showError(error: unknown): void {
        discardDraft()
        tools.clear()
        const message = error instanceof Error ? error.message : String(error)
        showStatus(`运行失败 · ${terminalText(message)}`, failure)
    }

    function handleEvent(event: AgentEvent): void {
        if (disposed) return
        switch (event.type) {
            case "run_start":
            case "turn_end":
                showWorking()
                break
            case "message_update": {
                if (event.event.type !== "text_delta") return
                const {contentIndex, delta} = event.event
                textParts.set(contentIndex, (textParts.get(contentIndex) ?? "") + delta)
                const text = [...textParts.entries()].sort(([a], [b]) => a - b)
                    .map(([, content]) => content).join("\n\n")
                if (text.trim()) showAssistant(text)
                break
            }
            case "message_end": {
                const message = event.message
                if (message.role === "user") {
                    const text = styleText(terminalText(message.content), {fg: palette.promptText}, colorMode)
                    if (transcript.children.length) transcript.addChild(new Spacer(1))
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
                showStatus(`第 ${event.retry} 次重试`)
                break
            case "tool_execute_start": {
                const row = new Text(`工具 ${terminalText(event.toolCall.name)} · 执行中`)
                transcript.addChild(row)
                tools.set(event.toolCall.id, row)
                break
            }
            case "tool_execute_update":
                tools.get(event.toolCall.id)?.setText(
                    `工具 ${terminalText(event.toolCall.name)} · 进度 ${event.progress}`,
                )
                break
            case "tool_execute_end": {
                const label = event.toolResult.isError ? "失败" : "完成"
                const content = terminalText(event.toolResult.content)
                const title = `工具 ${terminalText(event.toolCall.name)} · ${label}`
                tools.get(event.toolCall.id)?.setText(content ? `${title}\n${content}` : title)
                tools.delete(event.toolCall.id)
                break
            }
            case "run_end": {
                const labels = {completed: "", maxTurns: "已达到最大轮数", error: "运行失败"}
                discardDraft()
                tools.clear()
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
        if (disposed || editor.disableSubmit || !text.trim()) return
        editor.disableSubmit = true
        showWorking()
        tui.requestRender()
        try {
            await agent.prompt(text)
        } catch (error) {
            if (!disposed) showError(error)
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
        if (disposed) return
        disposed = true
        loader?.stop()
        unsubscribe()
        editor.onSubmit = undefined
    }
}
