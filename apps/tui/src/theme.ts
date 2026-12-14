import { type EditorTheme, getTerminalColorMode, type MarkdownTheme, mixColors, parseColor, styleText } from "@earendil-works/pi-tui"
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

export { accent, blue, bold, brandGradient, editorTheme, failure, markdownTheme, messagePadding, muted, promptBackground, success }
export const promptText = (text: string) => styleText(text, {fg: palette.promptText}, colorMode)
