import type { Message } from "@nelvo/llm"
import { randomUUID } from "node:crypto"
import { ignoreElements, lastValueFrom, Subject } from "rxjs"
import { AgentConfigBuilder } from "./agent-config.ts"
import { runAgentLoop } from "./agent-loop.ts"
import type { AgentConfig, AgentEvent, AgentHost, CurrentRun, LoopContext, LoopEvent, RunResult } from "./types.ts"

export class Agent {
  private readonly messages: Message[]
  private readonly host: AgentHost
  private readonly eventSubject = new Subject<AgentEvent>()
  readonly events$ = this.eventSubject.asObservable()
  private _config: AgentConfig
  private currentRun?: CurrentRun
  private disposal?: Promise<void>

  constructor(config: AgentConfig, initialMessages: Message[] = [], host: AgentHost = {}) {
    this._config = config
    this.messages = initialMessages
    this.host = { ...host }
  }

  async prompt(prompt: string): Promise<RunResult> {
    if (this.disposal) {
      throw new Error("Agent is disposed.")
    }
    if (this.currentRun !== undefined) {
      throw new Error("Agent is already running.")
    }
    // Agent is not running, initialize it
    this.initCurrentRun()

    const context: LoopContext = {
      systemPrompt: this._config.systemPrompt,
      messages: [...this.messages],
      tools: [...this._config.tools],
      host: this.host,
    }
    const userMessage = {
      role: "user" as const,
      id: randomUUID() as string,
      content: prompt,
    }
    try {
      return await runAgentLoop(
        userMessage,
        this._config.model,
        context,
        (event) => this.handleLoopEvent(event, this.currentRun!.id),
        this._config.options,
        this.currentRun!.abortController.signal,
      )
    } finally {
      this.clearCurrentRun()
      if (this.disposal) {
        this.eventSubject.complete()
      }
    }
  }

  private handleLoopEvent(event: LoopEvent, runId: string) {
    if (event.type === "message_end") {
      this.messages.push(event.message)
    }
    this.eventSubject.next({ ...event, runId })
  }

  private initCurrentRun() {
    this.currentRun = {
      id: randomUUID(),
      abortController: new AbortController(),
    }
  }

  private clearCurrentRun() {
    this.currentRun = undefined
  }

  get config(): AgentConfig {
    return {
      ...this._config,
      model: structuredClone(this._config.model),
      options: structuredClone(this._config.options),
      tools: [...this._config.tools],
    }
  }

  configure(): AgentConfigBuilder {
    return new AgentConfigBuilder((updates) => {
      if (this.disposal) {
        throw new Error("Agent is disposed.")
      }
      this._config = {
        ...this._config,
        ...updates,
        options: { ...this._config.options, ...updates.options },
      }
      this.eventSubject.next({
        type: "config_update",
        config: this.config,
      })
    })
  }

  cancel() {
    this.currentRun?.abortController.abort()
  }

  dispose(): Promise<void> {
    if (this.disposal) {
      return this.disposal
    }
    this.disposal = lastValueFrom(this.events$.pipe(ignoreElements()), { defaultValue: undefined })
    if (this.currentRun) {
      this.cancel()
    } else {
      this.eventSubject.complete()
    }
    return this.disposal
  }
}
