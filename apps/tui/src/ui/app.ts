import { isViewportTUI, ScrollView, type TUI, VStack } from "@earendil-works/pi-tui"
import { Footer } from "./components/footer.ts"
import { Header } from "./components/header.ts"
import { MessageList } from "./components/messages/message-list.ts"
import { PromptInput } from "./components/prompt-input.ts"
import { StatusBar } from "./components/status-bar.ts"

interface AppProps {
    tui: TUI
    cwd: string
    modelId: string
    onSubmit: (text: string) => void
}

export function App({tui, cwd, modelId, onSubmit}: AppProps) {
    const messages = new MessageList(tui)
    const status = new StatusBar(tui)
    const editor = PromptInput({tui, onSubmit})
    const history = new VStack([Header(), messages])
    const controls = new VStack([
        status,
        {component: editor, minSize: 3},
        {component: Footer({cwd, modelId}), shrink: 0},
    ])
    if (isViewportTUI(tui)) {
        const layout = new VStack([
            {component: new ScrollView(history, {follow: "end", primary: true}), basis: 0, grow: 1, minSize: 1},
            {component: controls, minSize: 4},
        ])
        // 退出全屏时输出完整会话，避免 basis: 0 截断非视口渲染的历史。
        layout.render = width => [...history.render(width), ...controls.render(width)]
        tui.setLayoutRoot(layout)
    } else {
        tui.addChild(history)
        tui.addChild(controls)
    }
    tui.setFocus(editor)

    return {
        messages,
        status,
        editor,
        dispose() {
            status.dispose()
            messages.failPendingTools()
            editor.onSubmit = undefined
        },
    }
}
