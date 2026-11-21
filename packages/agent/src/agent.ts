import type { Message } from "@nelvo/llm"
import type { AgentConfig, AgentEvent, LoopContext, LoopEvent } from "./types.ts"
import { EventBus, type EventListener } from "./utils/event-bus.ts"
import { randomUUID } from "node:crypto"
import { runAgentLoop } from "./agent-loop.ts"
import { AgentConfigBuilder } from "./agent-config.ts"


export class Agent {
    private readonly messages: Message[]
    private eventBus = new EventBus<AgentEvent>()
    private _config: AgentConfig
    private currentRunId: string | undefined

    constructor(config: AgentConfig, initialMessages: Message[] = []) {
        this._config = config
        this.messages = initialMessages
    }


    async prompt(prompt: string) {
        if (this.currentRunId !== undefined) {
            throw new Error("Agent is already running.")
        }
        // Agent is not running, initialize run id
        const runId = randomUUID()
        this.currentRunId = runId

        const context: LoopContext = {
            systemPrompt: this._config.systemPrompt,
            messages: [...this.messages],
            tools: [...this._config.tools],
        }
        const userMessage = {role: "user" as const, id: randomUUID() as string, content: prompt}
        try {
            await runAgentLoop(
                userMessage,
                this._config.model,
                context,
                event => this.handleLoopEvent(event, runId),
                this._config.options,
            )
        } finally {
            this.currentRunId = undefined
        }
    }


    private async handleLoopEvent(event: LoopEvent, runId: string): Promise<void> {
        switch (event.type) {
            case "message_end":
                this.messages.push(event.message)
                break
            default:
                break
        }
        await this.eventBus.emit({...event, runId})
    }

    get config(): AgentConfig {
        return {
            ...this._config,
            model: structuredClone(this._config.model),
            options: structuredClone(this._config.options),
            tools: [...this._config.tools],
        }
    }

    subscribe(listener: EventListener<AgentEvent>) {
        return this.eventBus.subscribe(listener)
    }

    configure(): AgentConfigBuilder {
        return new AgentConfigBuilder(async updates => {
            this._config = {
                ...this._config,
                ...updates,
                options: {...this._config.options, ...updates.options},
            }
            await this.eventBus.emit({
                type: "config_update",
                config: this.config,
            })
        })
    }
}
