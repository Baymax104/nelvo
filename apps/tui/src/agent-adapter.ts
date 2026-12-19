import { type TUI } from "@earendil-works/pi-tui"
import type { AgentRuntime, RuntimeEvent } from "@nelvo/runtime"
import { App } from "./app.ts"
import { terminalText } from "./utils/text.ts"

// 调用方负责 TUI 的启动和停止。返回的函数解除 Agent 订阅和输入回调。
export function attachAgent(
    tui: TUI,
    agent: Pick<AgentRuntime, "prompt"> & {
        events$: { subscribe(next: (event: RuntimeEvent) => void): { unsubscribe(): void } }
    },
    {cwd, modelId}: {cwd: string; modelId: string},
): () => void {
    let disposed = false
    const {messages, status, editor, dispose} = App({
        tui, cwd, modelId,
        onSubmit: text => { void submit(text) },
    })

    function showError(error: unknown): void {
        messages.discardDraft()
        messages.failPendingTools()
        const message = error instanceof Error ? error.message : String(error)
        status.showStatus(`运行失败 · ${terminalText(message)}`, messages.hasReply, true)
    }

    function handleEvent(event: RuntimeEvent): void {
        if (disposed) {
            return
        }
        switch (event.type) {
            case "run_start":
            case "turn_end":
                status.showWorking()
                break
            case "message_update": {
                if (event.event.type !== "text_delta") {
                    return
                }
                const {contentIndex, delta} = event.event
                messages.appendText(contentIndex, delta)
                break
            }
            case "message_end": {
                const message = event.message
                if (message.role === "user") {
                    messages.addUserMessage(message.content)
                } else if (message.role === "assistant") {
                    const text = message.content.filter(part => part.type === "text")
                        .map(part => part.text).join("\n\n")
                    messages.finishText(text)
                } else {
                    return
                }
                break
            }
            case "turn_retry":
                messages.discardDraft()
                messages.failPendingTools()
                status.showStatus(`第 ${event.retry} 次重试`, messages.hasReply)
                break
            case "tool_execute_start":
                messages.startTool(event.toolCall)
                break
            case "tool_execute_end":
                messages.finishTool(event.toolCall.id, {...event.toolResult, data: event.data?.changes})
                break
            case "run_end": {
                if (event.finishReason === "error") {
                    showError(event.error)
                    break
                }
                const labels = {completed: "", maxTurns: "已达到最大轮数", cancelled: "已取消"}
                messages.discardDraft()
                messages.failPendingTools()
                status.showStatus(labels[event.finishReason], messages.hasReply)
                break
            }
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
        status.showWorking()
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

    const subscription = agent.events$.subscribe(handleEvent)
    return () => {
        if (disposed) {
            return
        }
        disposed = true
        dispose()
        subscription.unsubscribe()
    }
}
