import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui"
export function terminalText(text: string): string {
    return stripTerminalSequences(text)
        .replaceAll("\r\n", "\n")
        .replaceAll("\t", "    ")
        .split("\n")
        .map(replaceControlCharacters)
        .join("\n")
}
