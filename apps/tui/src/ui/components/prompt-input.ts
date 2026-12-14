import { Editor, type TUI } from "@earendil-works/pi-tui"
import { editorTheme, messagePadding } from "../theme.ts"

interface PromptInputProps {
    tui: TUI
    onSubmit: (text: string) => void
}

export function PromptInput({tui, onSubmit}: PromptInputProps) {
    const editor = new Editor(tui, editorTheme, {paddingX: messagePadding})
    editor.onSubmit = onSubmit
    return editor
}
