import type { StreamFunction } from "@nelvo/llm"
import { randomUUID } from "node:crypto"
import { Subject } from "rxjs"
import { runAgentLoop } from "./loop.ts"
import type { AgentRunEvent, RunContext, RunResult } from "./types.ts"

export class AgentRun {
  readonly id = randomUUID()
  private readonly prompt: string
  private readonly stream: StreamFunction
  private readonly controller = new AbortController()
  private readonly eventSubject = new Subject<AgentRunEvent>()
  readonly events$ = this.eventSubject.asObservable()
  private state: "ready" | "running" | "finished" = "ready"
  private readonly acquire: (run: AgentRun) => RunContext
  private readonly emit: (run: AgentRunEvent) => void
  private readonly release: (run: AgentRun) => void

  constructor(
    prompt: string,
    stream: StreamFunction,
    acquire: (run: AgentRun) => RunContext,
    emit: (run: AgentRunEvent) => void,
    release: (run: AgentRun) => void,
  ) {
    this.prompt = prompt
    this.stream = stream
    this.acquire = acquire
    this.emit = emit
    this.release = release
  }

  async start(): Promise<RunResult> {
    if (this.state !== "ready") {
      throw new Error("AgentRun has already started.")
    }
    let context: RunContext
    try {
      context = this.acquire(this)
    } catch (error) {
      this.state = "finished"
      this.eventSubject.error(error)
      throw error
    }

    this.state = "running"

    try {
      this.publish({ type: "run_start", runId: this.id })
      const result = await this.execute(context)
      this.publish({ type: "run_end", runId: this.id, ...result })
      return result
    } finally {
      this.state = "finished"
      this.eventSubject.complete()
      this.release(this)
    }
  }

  cancel(): void {
    if (this.state === "running") {
      this.controller.abort()
    }
  }

  private async execute({ model, options, ...context }: RunContext): Promise<RunResult> {
    try {
      const userMessage = {
        role: "user" as const,
        id: randomUUID() as string,
        content: this.prompt,
      }
      return await runAgentLoop(
        userMessage,
        model,
        context,
        this.stream,
        (event) => this.publish({ runId: this.id, ...event }),
        options,
        this.controller.signal,
      )
    } catch (e) {
      if (this.controller.signal.aborted) {
        return { finishReason: "cancelled" }
      }
      const error = e instanceof Error ? e : new Error(String(e))
      return { finishReason: "error", error }
    }
  }

  private publish(event: AgentRunEvent) {
    this.emit(event)
    this.eventSubject.next(event)
  }
}
