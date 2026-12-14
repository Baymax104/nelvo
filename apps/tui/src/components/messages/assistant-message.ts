import { Box, Container, Markdown, Spacer } from "@earendil-works/pi-tui"
import { markdownTheme, messagePadding } from "../../theme.ts"
import { terminalText } from "../../utils/text.ts"

export class AssistantMessage extends Box {
    private readonly textParts = new Map<number, string>()
    private draft?: {row: Container; markdown: Markdown}

    constructor() {
        super(messagePadding, 1)
    }

    appendText(contentIndex: number, delta: string) {
        this.textParts.set(contentIndex, (this.textParts.get(contentIndex) ?? "") + delta)
        const text = [...this.textParts.entries()].sort(([a], [b]) => a - b)
            .map(([, content]) => content).join("\n\n")
        if (text.trim()) {
            this.showText(text)
        }
    }

    finishText(text: string) {
        this.showText(text)
        this.draft = undefined
        this.textParts.clear()
    }

    private showText(text: string): void {
        if (!this.draft) {
            const row = new Container()
            const markdown = new Markdown("", 0, 0, markdownTheme)
            if (this.children.length) {
                row.addChild(new Spacer(1))
            }
            row.addChild(markdown)
            this.addChild(row)
            this.draft = {row, markdown}
        }
        this.draft.markdown.setText(terminalText(text))
    }

    discardDraft() {
        if (this.draft) {
            this.removeChild(this.draft.row)
            this.draft = undefined
        }
        this.textParts.clear()
    }
}
