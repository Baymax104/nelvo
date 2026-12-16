import {
    Agent,
    type AgentConfig,
    type AgentHost,
    type AgentOptions,
    type AgentRunEvent,
    type RunResult,
} from "@nelvo/agent"
import { Value } from "@sinclair/typebox/value"
import { map, share, type Observable } from "rxjs"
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
    type RuntimeRun,
    type RuntimeRunEvent,
    type RuntimeTool,
    type RuntimeToolInfo,
} from "./types.ts"

export class AgentRuntime {
  private readonly agent: Agent
  private readonly tools: readonly RuntimeTool[]
  readonly events$: Observable<RuntimeEvent>

  private constructor(agent: Agent, tools: readonly RuntimeTool[]) {
    this.agent = agent
    this.tools = tools
    this.events$ = agent.events$.pipe(
      map((event) => ("runId" in event ? this.toRuntimeRunEvent(event) : event)),
      share(),
    )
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

  get thinkingLevel(): AgentOptions["thinkingLevel"] {
    return this.agent.config.options.thinkingLevel
  }

  setThinkingLevel(level: AgentOptions["thinkingLevel"]): Promise<void> {
    return this.agent.configure().setOptions({ thinkingLevel: level }).apply()
  }
}
