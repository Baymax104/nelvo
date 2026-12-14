import { Text } from "@earendil-works/pi-tui"
import { messagePadding, promptBackground, promptText } from "../../theme.ts"
import { terminalText } from "../../utils/text.ts"

export function UserMessage({text}: {text: string}) {
    return new Text(promptText(terminalText(text)), messagePadding, 1, promptBackground)
}
