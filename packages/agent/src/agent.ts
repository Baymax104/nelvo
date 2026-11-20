import type { Message } from "@nelvo/llm"
import type { AgentConfig, AgentEvent, LoopContext, LoopEvent } from "./types.ts"
import { EventBus, type EventListener } from "./utils/event-bus.ts"
import { randomUUID } from "node:crypto"
import { runAgentLoop } from "./agent-loop.ts"
import { AgentConfigBuilder } from "./agent-config.ts"


export class Agent {
    private readonly messages: Message[]
    private eventBus = new EventBus<AgentEvent>()
    private config: AgentConfig
    private currentRunId: string | undefined

    constructor(config: AgentConfig, initialMessages: Message[] = []) {
        this.config = config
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
            systemPrompt: this.config.systemPrompt,
            messages: [...this.messages],
            tools: [...this.config.tools],
        }
        const userMessage = {role: "user" as const, id: randomUUID() as string, content: prompt}
        try {
            await runAgentLoop(
                userMessage,
                this.config.model,
                context,
                event => this.handleLoopEvent(event, runId),
                this.config.options,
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

    subscribe(listener: EventListener<AgentEvent>) {
        return this.eventBus.subscribe(listener)
    }

    configure(): AgentConfigBuilder {
        return new AgentConfigBuilder(async updates => {
            this.config = {
                ...this.config,
                ...updates,
                options: {...this.config.options, ...updates.options},
            }
            await this.eventBus.emit({
                type: "config_update",
                config: {
                    ...this.config,
                    model: structuredClone(this.config.model),
                    options: structuredClone(this.config.options),
                    tools: [...this.config.tools],
                },
            })
        })
    }
}
