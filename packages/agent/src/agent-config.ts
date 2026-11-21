import type { Model } from "@nelvo/llm"
import type { AgentConfig, AgentOptions } from "./types.ts"

export class AgentConfigBuilder {
    private updates: Partial<AgentConfig> = {}
    private applying = false
    private applied = false
    private readonly applyUpdates: (updates: Partial<AgentConfig>) => void | Promise<void>

    constructor(applyUpdates: (updates: Partial<AgentConfig>) => void | Promise<void>) {
        this.applyUpdates = applyUpdates
    }

    setModel(model: Model): this {
        this.assertEditable()
        this.updates.model = {...model}
        return this
    }

    setSystemPrompt(systemPrompt: string): this {
        this.assertEditable()
        this.updates.systemPrompt = systemPrompt
        return this
    }

    setTools(tools: AgentConfig["tools"]): this {
        this.assertEditable()
        this.updates.tools = [...tools]
        return this
    }

    setOptions(options: AgentOptions): this {
        this.assertEditable()
        this.updates.options = {...this.updates.options, ...options}
        return this
    }

    setApiKey(apiKey: AgentOptions["apiKey"]): this {
        return this.setOptions({apiKey})
    }

    setMaxTurns(maxTurns: AgentOptions["maxTurns"]): this {
        return this.setOptions({maxTurns})
    }

    async apply(): Promise<void> {
        this.assertEditable()
        this.applying = true
        try {
            const updates = {...this.updates}
            if (updates.model) {
                updates.model = {...updates.model}
            }
            if (updates.tools) {
                updates.tools = [...updates.tools]
            }
            if (updates.options) {
                updates.options = {...updates.options}
            }
            await this.applyUpdates(updates)
            this.applied = true
        } finally {
            this.applying = false
        }
    }

    private assertEditable(): void {
        if (this.applying || this.applied) {
            throw new Error("Agent config builder is applying or has already been applied.")
        }
    }
}
