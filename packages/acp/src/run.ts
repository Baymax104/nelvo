import * as acp from "@agentclientprotocol/sdk"
import type { AgentRuntime, RuntimeRun, RuntimeRunEvent } from "@nelvo/runtime"
import { catchError, EMPTY, filter, lastValueFrom, map, mergeMap } from "rxjs"
import type { AcpHost } from "./host.ts"

export class AcpRun {
  private readonly run: RuntimeRun
  readonly result: Promise<acp.PromptResponse>
  private cancelRequested = false

  private constructor(run: RuntimeRun, host: AcpHost) {
    this.run = run
    this.result = this.execute(host)
  }

  static start(runtime: AgentRuntime, host: AcpHost, prompt: acp.ContentBlock[]) {
    const text = this.parsePrompt(prompt)
    const run = runtime.createRun(text)
    return new AcpRun(run, host)
  }

  private async execute(host: AcpHost): Promise<acp.PromptResponse> {
    const notifications = this.observeUpdates(host)
    const [execution, delivery] = await Promise.allSettled([this.run.start(), notifications])

    if (delivery.status === "rejected") {
      throw delivery.reason
    }
    if (execution.status === "rejected") {
      throw execution.reason
    }

    const result = execution.value

    if (this.cancelRequested && result.finishReason !== "error") {
      return { stopReason: "cancelled" }
    }
    switch (result.finishReason) {
      case "completed":
        return { stopReason: "end_turn" }
      case "maxTurns":
        return { stopReason: "max_turn_requests" }
      case "cancelled":
        return { stopReason: "cancelled" }
      case "error":
        throw result.error
    }
  }

  cancel(): void {
    this.cancelRequested = true
    this.run.cancel()
  }

  private static parsePrompt(prompt: acp.ContentBlock[]): string {
    const text = prompt
      .map((block) => {
        if (block.type !== "text") {
          throw acp.RequestError.invalidParams(undefined, "Only text prompts are supported.")
        }
        return block.text
      })
      .join("\n")

    if (!text.trim()) {
      throw acp.RequestError.invalidParams(undefined, "Prompt must not be empty.")
    }

    return text
  }

  private toSessionUpdate(event: RuntimeRunEvent): acp.SessionUpdate | undefined {
    switch (event.type) {
      case "message_update":
        if (event.event.type !== "text_delta") {
          return
        }
        return {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: event.event.delta,
          },
        }

      case "tool_execute_start":
        return {
          sessionUpdate: "tool_call",
          toolCallId: event.toolCall.id,
          title: event.info.title,
          kind: event.info.kind,
          locations: event.info.locations,
          status: "pending",
          rawInput: event.toolCall.arguments,
        }

      case "tool_execute_update":
        return {
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCall.id,
          status: "in_progress",
        }

      case "tool_execute_end": {
        const { toolResult, data } = event

        return {
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCall.id,
          status: toolResult.isError ? "failed" : "completed",
          rawOutput: toolResult.content,
          content:
            !toolResult.isError && data?.type === "file"
              ? [{ type: "diff", ...data.diff }]
              : [
                  {
                    type: "content",
                    content: {
                      type: "text",
                      text: toolResult.content,
                    },
                  },
                ],
        }
      }
    }
  }

  private async observeUpdates(host: AcpHost): Promise<void> {
    let failure: Error | undefined

    const fail = (error: Error) => {
      if (failure) {
        return
      }
      failure = error
      try {
        this.run.cancel()
      } catch (cause) {
        failure = new AggregateError([error, cause], error.message, { cause: error.cause ?? error })
      }
    }

    await lastValueFrom(
      this.run.events$.pipe(
        filter(() => !failure),
        map((event) => this.toSessionUpdate(event)),
        filter((update) => update !== undefined),
        catchError((cause) => {
          fail(cause instanceof Error ? cause : new Error(String(cause)))
          return EMPTY
        }),
        mergeMap(async (update) => {
          try {
            await host.notify(update)
          } catch (cause) {
            fail(new Error("Failed to send session updates.", { cause }))
          }
        }),
      ),
      { defaultValue: undefined },
    )

    if (failure) {
      throw failure
    }
  }
}
