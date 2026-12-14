import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { accent, failure, muted, success } from "../../theme.ts"
import { terminalText } from "../../utils/text.ts"

const toolFrames = ["◐", "◓", "◑", "◒"].map(accent)
const toolSucceeded = success("✓")
const toolFailed = failure("✗")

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

export interface ToolCallProps {
    name: string
    arguments: Record<string, unknown>
}

export class ToolCall implements Component {
    private readonly label: string
    private readonly titleWidth: number
    private readonly fileChange: boolean
    private icon?: string
    private changes?: string
    frame = 0

    constructor({name, arguments: args}: ToolCallProps) {
        const isFileTool = name === "read" || name === "write" || name === "edit"
        const symbol = name === "read" ? "🕮" : isFileTool ? "✎" : "🔧︎"
        const parameters = isFileTool ? (typeof args.path === "string" ? args.path : "") : JSON.stringify(args)
        const title = `${muted(symbol)}  ${terminalText(name).replaceAll("\n", " ")}`
        this.titleWidth = visibleWidth(title)
        this.label = parameters ? `${title} ${muted(terminalText(parameters).replaceAll("\n", " "))}` : title
        this.fileChange = name === "write" || name === "edit"
    }

    complete({isError, data}: {isError?: boolean; data?: unknown}) {
        this.icon = isError ? toolFailed : toolSucceeded
        if (!isError && this.fileChange) {
            this.changes = formatLineChanges(data)
        }
    }

    render(width: number): string[] {
        const icon = this.icon ?? toolFrames[this.frame % toolFrames.length]!
        const changes = this.changes
        const showChanges = changes && width >= this.titleWidth + visibleWidth(changes) + visibleWidth(icon) + 3
        const suffix = showChanges ? `${changes} ${icon}` : icon
        const suffixWidth = visibleWidth(suffix) + 1
        const rowWidth = Math.min(width, Math.max(Math.floor(width / 2), this.titleWidth + suffixWidth + 3))
        const text = truncateToWidth(this.label, rowWidth - suffixWidth, "…")
        return [text ? `${text} ${suffix}` : suffix]
    }

    invalidate() {}
}
