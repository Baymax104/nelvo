import { matchesKey, ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui"
import { AgentRuntime, ensureDirectory, loadConfig, requireDirectory, resolvePath } from "@nelvo/runtime"
import { homedir } from "node:os"
import { join } from "node:path"
import { attachAgent } from "./agent-adapter.ts"


async function main(): Promise<void> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error("请在交互式终端中启动 Nelvo TUI。")
    }
    const workDir = resolvePath(process.env.INIT_CWD ?? process.cwd())
    await requireDirectory(workDir)

    const configDir = resolvePath(join(homedir(), ".nelvo"))
    const config = await loadConfig(join(configDir, "config.toml"))
    await ensureDirectory(configDir)

    const agent = await AgentRuntime.create(workDir, configDir, config)
    const tui = new TuiAltScreen(new ProcessTerminal())
    const detach = attachAgent(tui, agent, {cwd: workDir, modelId: config.model.id})
    tui.addInputListener(data => {
        if (!matchesKey(data, "ctrl+c")) {
            return
        }
        detach()
        tui.stop()
        void agent.dispose().catch(error => {
            console.error(error)
            process.exitCode = 1
        })
        return {consume: true}
    })
    tui.start()
}

try {
    await main()
} catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`Nelvo 启动失败 · ${message}`)
    process.exitCode = 1
}
