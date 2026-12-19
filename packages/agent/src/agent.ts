import type { Message, StreamFunction } from "@nelvo/llm"
import { ignoreElements, lastValueFrom, Subject } from "rxjs"
import { AgentConfigBuilder } from "./config.ts"
import { AgentRun } from "./run.ts"
import type { AgentConfig, AgentEvent, AgentHost, AgentRunEvent, RunContext, RunResult } from "./types.ts"

export class Agent {
  private readonly messages: Message[]
  private readonly host: AgentHost
  private readonly stream: StreamFunction
  private readonly eventSubject = new Subject<AgentEvent>()
  readonly events$ = this.eventSubject.asObservable()
  private _config: AgentConfig
  private currentRun?: AgentRun
  private disposal?: Promise<void>

  constructor(config: AgentConfig, stream: StreamFunction, initialMessages: Message[] = [], host: AgentHost = {}) {
    this._config = config
    this.messages = initialMessages
    this.host = { ...host }
    this.stream = stream
  }

  createRun(prompt: string): AgentRun {
    return new AgentRun(
      prompt,
      this.stream,
      (run) => this.acquireRun(run),
      (event) => this.handleRunEvent(event),
      (run) => this.releaseRun(run),
    )
  }

  async prompt(prompt: string): Promise<RunResult> {
    return this.createRun(prompt).start()
  }

  cancel() {
    this.currentRun?.cancel()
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

  get config(): AgentConfig {
    return {
      ...this._config,
      model: structuredClone(this._config.model),
      options: structuredClone(this._config.options),
      tools: [...this._config.tools],
    }
  }

  private acquireRun(run: AgentRun): RunContext {
    if (this.disposal) {
      throw new Error("Agent is disposed.")
    }

    if (this.currentRun) {
      throw new Error("Agent is already running.")
    }

    const context: RunContext = {
      model: this._config.model,
      options: this._config.options,
      systemPrompt: this._config.systemPrompt,
      messages: [...this.messages],
      tools: [...this._config.tools],
      host: this.host,
    }

    this.currentRun = run
    return context
  }

  private handleRunEvent(event: AgentRunEvent) {
    if (event.type === "message_end") {
      this.messages.push(event.message)
    }
    this.eventSubject.next(event)
  }

  private releaseRun(run: AgentRun) {
    if (this.currentRun !== run) {
      return
    }

    this.currentRun = undefined
    if (this.disposal) {
      this.eventSubject.complete()
    }
  }
}
