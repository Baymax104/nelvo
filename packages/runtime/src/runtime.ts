import {
    Agent,
    type AgentConfig,
    type AgentEvent,
    type AgentHost,
    type AgentOptions,
    type EventListener,
    type RunResult,
} from "@nelvo/agent"
import { Value } from "@sinclair/typebox/value"
import { getModel } from "./models.ts"
import { loadSkills } from "./skills.ts"
import { buildSystemPrompt } from "./system-prompt.ts"
import { createTools } from "./tool.ts"
import "./tools/index.ts"
import {
    RuntimeToolDataSchema,
    type Config,
    type RuntimeContext,
    type RuntimeEvent,
    type RuntimeTool,
    type RuntimeToolInfo,
} from "./types.ts"

export class AgentRuntime {
  private readonly agent: Agent
  private readonly tools: readonly RuntimeTool[]
  private currentRun?: Promise<RunResult>
  private disposal?: Promise<void>
  private readonly subscriptions = new Set<() => void>()

  private constructor(agent: Agent, tools: readonly RuntimeTool[]) {
    this.agent = agent
    this.tools = tools
  }

  static async create(workDir: string, configDir: string, config: Config, host?: AgentHost): Promise<AgentRuntime> {
    const { model: modelConfig, runtime: runtimeConfig } = config
    const model = getModel(modelConfig.id, modelConfig.provider)
    const options: AgentOptions = {
      ...(modelConfig.apiKey !== undefined && { apiKey: modelConfig.apiKey }),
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
    return new AgentRuntime(new Agent(agentConfig, [], host), tools)
  }

  async prompt(prompt: string): Promise<RunResult> {
    if (this.disposal) {
      throw new Error("Runtime is disposed.")
    }

    if (this.currentRun) {
      throw new Error("Agent is already running.")
    }

    this.currentRun = this.agent.prompt(prompt)

    try {
      return await this.currentRun
    } finally {
      this.currentRun = undefined
    }
  }

  cancel(): void {
    this.agent.cancel()
  }

  subscribe(listener: EventListener<RuntimeEvent>): () => void {
    if (this.disposal) {
      throw new Error("Runtime is disposed.")
    }
    const unsubscribe = this.agent.subscribe((event) => listener(this.toRuntimeEvent(event)))
    this.subscriptions.add(unsubscribe)

    return () => {
      if (this.subscriptions.delete(unsubscribe)) {
        unsubscribe()
      }
    }
  }

  dispose(): Promise<void> {
    if (this.disposal) {
      return this.disposal
    }
    this.disposal = Promise.resolve().then(async () => {
      try {
        await this.currentRun
      } finally {
        for (const unsubscribe of this.subscriptions) {
          unsubscribe()
        }
        this.subscriptions.clear()
      }
    })
    this.cancel()
    return this.disposal
  }

  private toRuntimeEvent(event: AgentEvent): RuntimeEvent {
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
}
