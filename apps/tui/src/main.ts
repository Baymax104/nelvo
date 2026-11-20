import { matchesKey, ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui"
import { Agent } from "@nelvo/agent"
import { attachAgent } from "./agent-adapter.ts"

const apiKey = process.env.ZHIPU_API_KEY?.trim()

if (!apiKey) {
    console.error("请在项目根目录的 .env 中设置 ZHIPU_API_KEY。")
    process.exitCode = 1
} else if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("请在交互式终端中启动 Nelvo TUI。")
    process.exitCode = 1
} else {
    const modelId = "glm-5.3"
    const agent = new Agent({
        model: {
            id: modelId,
            provider: "zhipu",
            api: "openai-completions",
            baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
        },
        systemPrompt: "",
        tools: [],
        options: {apiKey},
    })
    const tui = new TuiMainScreen(new ProcessTerminal())
    const detach = attachAgent(tui, agent, {cwd: process.env.INIT_CWD ?? process.cwd(), modelId})
    tui.addInputListener(data => {
        if (!matchesKey(data, "ctrl+c")) return
        detach()
        tui.stop()
        process.stdout.write("", () => process.exit(0))
        return {consume: true}
    })
    tui.terminal.clearScreen()
    tui.start()
}
