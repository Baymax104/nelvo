import { Spacer, TruncatedText, VStack } from "@earendil-works/pi-tui"
import { bold, brandGradient, muted } from "../theme.ts"

export function Header() {
    return new VStack([
        new TruncatedText(` ${bold(brandGradient("Nelvo"))}`),
        new TruncatedText(muted(" Enter 发送   Ctrl+J 换行   Ctrl+C 退出")),
        new Spacer(1),
    ])
}
