import {
    RequestError,
    type ContentBlock,
    type PromptResponse,
    type SessionConfigOption,
    type SessionConfigSelectGroup,
    type SetSessionConfigOptionRequest,
    type SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk"
import { AgentRuntime, loadConfig, requireDirectory, type ModelDefinition, type ModelRef } from "@nelvo/runtime"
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

function toModelValue(model: ModelRef): string {
  return `${encodeURIComponent(model.provider)}/${model.id}`
}

export class AcpSession {
  private readonly host: AcpHost
  private readonly runtime: AgentRuntime
  private readonly availableModels: readonly ModelDefinition[]
  private currentRun?: AcpRun
  private disposal?: Promise<void>

  private constructor(runtime: AgentRuntime, host: AcpHost, availableModels: readonly ModelDefinition[]) {
    this.runtime = runtime
    this.host = host
    this.availableModels = availableModels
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
    try {
      const availableModels = await runtime.listAvailableModels()
      return new AcpSession(runtime, host, availableModels)
    } catch (error) {
      await runtime.dispose()
      throw error
    }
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

  buildConfigOptions(): SessionConfigOption[] {
    const options: SessionConfigOption[] = []
    const models = this.buildModelOptions()
    if (models.length > 0) {
      options.push({
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: toModelValue(this.runtime.currentModel),
        options: models,
      })
    }

    const thinkingLevels = this.buildThinkingLevelOptions()
    if (thinkingLevels.length > 0) {
      options.push({
        id: "thinking_level",
        name: "Thinking Level",
        category: "thought_level",
        type: "select",
        currentValue: this.runtime.currentThinkingLevel ?? "default",
        options: thinkingLevels,
      })
    }
    return options
  }

  async setConfigOption({ configId, value }: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    if (this.disposal) {
      throw new Error("Session is disposed.")
    }

    switch (configId) {
      case "thinking_level": {
        const option = this.buildThinkingLevelOptions().find((it) => it.value === value)
        if (!option) {
          throw RequestError.invalidParams(undefined, "Invalid thinking level.")
        }
        await this.runtime.setThinkingLevel(option.value === "default" ? undefined : option.value)
        break
      }
      case "model": {
        const model = this.availableModels.find((it) => toModelValue(it) === value)
        if (!model) {
          throw RequestError.invalidParams(undefined, "Invalid model.")
        }
        await this.runtime.setModel(model)
        break
      }
      default:
        throw RequestError.invalidParams(undefined, `Unknown config option: ${configId}`)
    }

    return { configOptions: this.buildConfigOptions() }
  }

  private buildThinkingLevelOptions() {
    const levels = this.runtime.supportedThinkingLevels
    if (levels.length === 0) {
      return []
    }
    return thinkingLevelOptions.filter((option) => option.value === "default" || levels.includes(option.value))
  }

  private buildModelOptions(): SessionConfigSelectGroup[] {
    if (this.availableModels.length === 0) {
      return []
    }
    const groups = new Map<string, SessionConfigSelectGroup>()
    for (const model of this.availableModels) {
      let group = groups.get(model.provider)
      if (!group) {
        group = {
          group: model.provider,
          name: model.provider,
          options: [],
        }
        groups.set(model.provider, group)
      }
      group.options.push({
        value: toModelValue(model),
        name: model.name ?? model.id,
      })
    }
    const currentModel = this.runtime.currentModel
    const currentModelValue = toModelValue(currentModel)
    if (!this.availableModels.some((it) => toModelValue(it) === currentModelValue)) {
      groups.set(currentModel.provider, {
        group: currentModel.provider,
        name: currentModel.provider,
        options: [
          {
            value: currentModelValue,
            name: `${currentModel.id} (No API Key)`,
          },
        ],
      })
    }
    return [...groups.values()]
  }
}
