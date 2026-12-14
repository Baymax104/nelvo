import { Container, Spacer, type TUI } from "@earendil-works/pi-tui"
import { AssistantMessage } from "./assistant-message.ts"
import { ToolCall, type ToolCallProps } from "./tool-call.ts"
import { UserMessage } from "./user-message.ts"

export class MessageList extends Container {
    private reply?: AssistantMessage
    private readonly tools = new Map<string, ToolCall>()
    private timer?: ReturnType<typeof setInterval>
    private frame = 0
    private readonly tui: TUI

    constructor(tui: TUI) {
        super()
        this.tui = tui
    }

    get hasReply() {
        return !!this.reply?.children.length
    }

    addUserMessage(text: string) {
        if (!this.hasReply && this.children.length) {
            this.addChild(new Spacer(1))
        }
        this.reply = undefined
        this.addChild(UserMessage({text}))
    }

    private currentReply() {
        if (!this.reply) {
            this.reply = new AssistantMessage()
            this.addChild(this.reply)
        }
        return this.reply
    }

    appendText(index: number, delta: string) {
        this.currentReply().appendText(index, delta)
    }

    finishText(text: string) {
        if (text.trim()) {
            this.currentReply().finishText(text)
        } else {
            this.discardDraft()
        }
    }

    discardDraft() {
        this.reply?.discardDraft()
        if (this.reply && !this.hasReply) {
            this.removeChild(this.reply)
            this.reply = undefined
        }
    }

    startTool(props: ToolCallProps & {id: string}) {
        const {id} = props
        if (this.tools.has(id)) return
        const tool = new ToolCall(props)
        this.tools.set(id, tool)
        this.currentReply().addChild(tool)
        if (!this.timer) {
            this.frame = 0
            this.timer = setInterval(() => {
                this.frame++
                for (const pending of this.tools.values()) pending.frame = this.frame
                this.tui.requestRender()
            }, 80)
        }
        tool.frame = this.frame
    }

    finishTool(id: string, result: {isError?: boolean; data?: unknown}) {
        this.tools.get(id)?.complete(result)
        this.tools.delete(id)
        if (!this.tools.size) this.stopAnimation()
    }

    failPendingTools() {
        for (const tool of this.tools.values()) tool.complete({isError: true})
        this.tools.clear()
        this.stopAnimation()
    }

    private stopAnimation() {
        clearInterval(this.timer)
        this.timer = undefined
    }
}
