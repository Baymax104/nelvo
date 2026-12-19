import {
    Agent,
    type AgentConfig,
    type AgentHost,
    type AgentOptions,
    type AgentRunEvent,
    type RunResult,
} from "@nelvo/agent"
import {
    createStream,
    ThinkingLevels,
    type AuthProvider,
    type ModelDefinition,
    type ModelRef,
    type ModelRegistry,
    type ThinkingLevel,
} from "@nelvo/llm"
import { Value } from "@sinclair/typebox/value"
import { join } from "node:path"
import { map, share, type Observable } from "rxjs"
import { loadAuthStorage } from "./config/auth.ts"
import { loadModelRegistry } from "./config/models.ts"
import type { Config } from "./config/types.ts"
import { loadSkills } from "./skills.ts"
import { buildSystemPrompt } from "./system-prompt.ts"
import { createTools } from "./tool.ts"
import "./tools/index.ts"
import {
    RuntimeToolDataSchema,
    type RuntimeContext,
    type RuntimeEvent,
    type RuntimeRun,
    type RuntimeRunEvent,
    type RuntimeTool,
    type RuntimeToolInfo,
} from "./types.ts"

export class AgentRuntime {
  private readonly agent: Agent
  private readonly modelRegistry: ModelRegistry
  private readonly auth: AuthProvider
  private readonly tools: readonly RuntimeTool[]
  readonly events$: Observable<RuntimeEvent>

  private constructor(agent: Agent, modelRegistry: ModelRegistry, auth: AuthProvider, tools: readonly RuntimeTool[]) {
    this.agent = agent
    this.tools = tools
    this.modelRegistry = modelRegistry
    this.auth = auth
    this.events$ = agent.events$.pipe(
      map((event) => ("runId" in event ? this.toRuntimeRunEvent(event) : event)),
      share(),
    )
  }

  static async create(workDir: string, configDir: string, config: Config, host?: AgentHost): Promise<AgentRuntime> {
    const { model: modelConfig, runtime: runtimeConfig } = config
    const defaultModel: ModelRef = {
      provider: modelConfig.provider,
      id: modelConfig.id,
    }
    const modelRegistry = await loadModelRegistry(join(configDir, "models.toml"), defaultModel)
    const model = modelRegistry.resolveModel(defaultModel)
    if (
      modelConfig.thinkingLevel !== undefined &&
      !(model.thinkingLevels ?? ThinkingLevels).includes(modelConfig.thinkingLevel)
    ) {
      throw new Error(
        `Unsupported thinking level "${modelConfig.thinkingLevel}" for model "${model.provider}/${model.id}".`,
      )
    }

    const auth = await loadAuthStorage(join(configDir, "auth.toml"))
    const stream = createStream({ auth })
    const options: AgentOptions = {
      ...(modelConfig.thinkingLevel !== undefined && {
        thinkingLevel: modelConfig.thinkingLevel,
      }),
      ...(runtimeConfig?.maxTurns !== undefined && {
        maxTurns: runtimeConfig.maxTurns,
      }),
    }
    const skills = await loadSkills(workDir, configDir)
    const context: RuntimeContext = { workDir, configDir }
    const tools = createTools(context)
    const systemPrompt = await buildSystemPrompt(context, tools, skills)
    const agentConfig: AgentConfig = { systemPrompt, model, tools, options }
    return new AgentRuntime(new Agent(agentConfig, stream, [], host), modelRegistry, auth, tools)
  }

  createRun(prompt: string): RuntimeRun {
    const run = this.agent.createRun(prompt)
    return {
      id: run.id,
      events$: run.events$.pipe(
        map((event) => this.toRuntimeRunEvent(event)),
        share(),
      ),
      start: () => run.start(),
      cancel: () => run.cancel(),
    }
  }

  prompt(prompt: string): Promise<RunResult> {
    return this.agent.prompt(prompt)
  }

  cancel(): void {
    this.agent.cancel()
  }

  dispose(): Promise<void> {
    return this.agent.dispose()
  }

  private toRuntimeRunEvent(event: AgentRunEvent): RuntimeRunEvent {
    switch (event.type) {
      case "tool_execute_start": {
        // inject tool runtime info into tool_execute_start event
        const { name, arguments: args } = event.toolCall
        const tool = this.tools.find((it) => it.name === name)
        const info: RuntimeToolInfo = {
          kind: tool?.kind ?? "other",
          title: name,
        }

        if (tool?.describe) {
          try {
            const input = structuredClone(args)
            if (Value.Check(tool.parameters, input)) {
              const description = tool.describe(input)
              info.title = description.title ?? name
              info.locations = description.locations
            }
          } catch {
            // quiet
          }
        }
        return { ...event, info }
      }
      case "tool_execute_end": {
        const { data, ...end } = event
        return Value.Check(RuntimeToolDataSchema, data) ? { ...end, data } : end
      }
      default:
        return event
    }
  }

  get currentThinkingLevel(): ThinkingLevel | undefined {
    return this.agent.config.options.thinkingLevel
  }

  async setThinkingLevel(level: ThinkingLevel | undefined): Promise<void> {
    if (level !== undefined && !this.supportedThinkingLevels.includes(level)) {
      throw new Error(`Unsupported thinking level "${level}" for the current model.`)
    }
    return this.agent.configure().setOptions({ thinkingLevel: level }).apply()
  }

  get supportedThinkingLevels(): readonly ThinkingLevel[] {
    return this.agent.config.model.thinkingLevels ?? [...ThinkingLevels]
  }

  get currentModel(): ModelRef {
    const { provider, id } = this.agent.config.model
    return { provider, id }
  }

  async setModel(ref: ModelRef): Promise<void> {
    if (!this.modelRegistry.findModel(ref)) {
      throw new Error(`Unknown model "${ref.provider}/${ref.id}".`)
    }
    const model = this.modelRegistry.resolveModel(ref)
    const currentLevel = this.currentThinkingLevel
    const levels = model.thinkingLevels ?? ThinkingLevels
    const thinkingLevel = currentLevel !== undefined && levels.includes(currentLevel) ? currentLevel : undefined
    await this.agent.configure().setModel(model).setOptions({ thinkingLevel }).apply()
  }

  listModels(): readonly ModelDefinition[] {
    return this.modelRegistry.listModels()
  }

  async listAvailableModels(): Promise<readonly ModelDefinition[]> {
    const models = this.listModels()
    const providers = new Set(models.map((it) => it.provider))
    const available = new Set<string>()
    const tasks = [...providers].map(async (provider) => {
      if ((await this.auth.getApiKey(provider))?.trim()) {
        available.add(provider)
      }
    })
    await Promise.all(tasks)
    return models.filter((it) => available.has(it.provider))
  }
}
