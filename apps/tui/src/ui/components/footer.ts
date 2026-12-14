import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { blue, muted } from "../theme.ts"
import { terminalText } from "../utils/text.ts"

export function Footer({cwd, modelId}: {cwd: string; modelId: string}): Component {
    const directory = terminalText(cwd).replaceAll("\n", " ")
    const model = terminalText(modelId).replaceAll("\n", " ")
    const modelWidth = visibleWidth(model)

    return {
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
}
