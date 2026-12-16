import {
    RequestError,
    type ContentBlock,
    type PromptResponse,
    type SessionConfigOption,
    type SetSessionConfigOptionRequest,
    type SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk"
import { AgentRuntime, loadConfig, requireDirectory } from "@nelvo/runtime"
import { randomUUID } from "node:crypto"
import { isAbsolute, join } from "node:path"
import { AcpHost, type AcpClient } from "./host.ts"
import { AcpRun } from "./run.ts"

const thinkingLevelOptions = [
  { value: "default", name: "Default" },
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra High" },
  { value: "max", name: "Max" },
] as const

export class AcpSession {
  private readonly host: AcpHost
  private readonly runtime: AgentRuntime
  private currentRun?: AcpRun
  private disposal?: Promise<void>

  private constructor(runtime: AgentRuntime, host: AcpHost) {
    this.runtime = runtime
    this.host = host
  }

  static async create(cwd: string, configDir: string, client: AcpClient): Promise<AcpSession> {
    if (!isAbsolute(cwd)) {
      throw RequestError.invalidParams(undefined, "Session cwd must be an absolute path.")
    }

    const workDir = await requireDirectory(cwd).catch(() => {
      throw RequestError.invalidParams(undefined, "Session cwd must be an accessible directory.")
    })
    const config = await loadConfig(join(configDir, "config.toml"))
    const host = new AcpHost(client, randomUUID())
    const runtime = await AgentRuntime.create(workDir, configDir, config, host)
    return new AcpSession(runtime, host)
  }

  async prompt(prompt: ContentBlock[]): Promise<PromptResponse> {
    if (this.disposal) {
      throw new Error("Session is disposed.")
    }

    if (this.currentRun) {
      throw new Error("Session is already running.")
    }

    const run = AcpRun.start(this.runtime, this.host, prompt)
    this.currentRun = run

    try {
      return await run.result
    } finally {
      this.currentRun = undefined
    }
  }

  cancel(): void {
    this.currentRun?.cancel()
  }

  async dispose(): Promise<void> {
    return (this.disposal ??= this.close())
  }

  private async close(): Promise<void> {
    const run = this.currentRun
    if (run) {
      run.cancel()
      await Promise.allSettled([run.result])
    }
    await this.runtime.dispose()
  }

  get id(): string {
    return this.host.sessionId
  }

  get configOptions(): SessionConfigOption[] {
    return [
      {
        id: "thinking_level",
        name: "Thinking Level",
        category: "thought_level",
        type: "select",
        currentValue: this.runtime.thinkingLevel ?? "default",
        options: [...thinkingLevelOptions],
      },
    ]
  }

  async setConfigOption({ configId, value }: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    if (this.disposal) {
      throw new Error("Session is disposed.")
    }

    switch (configId) {
      case "thinking_level": {
        const option = thinkingLevelOptions.find((it) => it.value === value)
        if (!option) {
          throw RequestError.invalidParams(undefined, "Invalid thinking level.")
        }
        await this.runtime.setThinkingLevel(option.value === "default" ? undefined : option.value)
        break
      }
      default:
        throw RequestError.invalidParams(undefined, `Unknown config option: ${configId}`)
    }

    return { configOptions: this.configOptions }
  }
}
