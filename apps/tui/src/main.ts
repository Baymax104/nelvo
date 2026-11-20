import { matchesKey, ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui"
import { AgentRuntime } from "@nelvo/runtime"
import { attachAgent } from "./agent-adapter.ts"

async function main(): Promise<void> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error("请在交互式终端中启动 Nelvo TUI。")
    }
    const runtime = new AgentRuntime(process.env.INIT_CWD ?? process.cwd())
    const {agent, modelId, workDir} = await runtime.init()
    const tui = new TuiMainScreen(new ProcessTerminal())
    const detach = attachAgent(tui, agent, {cwd: workDir, modelId})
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

try {
    await main()
} catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`Nelvo 启动失败 · ${message}`)
    process.exitCode = 1
}
