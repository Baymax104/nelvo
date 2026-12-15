import { RequestError, type SessionNotification, type SessionUpdate } from "@agentclientprotocol/sdk"
import { AgentRuntime, loadConfig, requireDirectory, type RuntimeEvent } from "@nelvo/runtime"
import { randomUUID } from "node:crypto"
import { isAbsolute, join } from "node:path"
import { filter, map, share, type Observable } from "rxjs"


export class AcpSession {
  readonly id = randomUUID()
  readonly runtime: AgentRuntime
  readonly notifications$: Observable<SessionNotification>

  private constructor(runtime: AgentRuntime) {
    this.runtime = runtime
    this.notifications$ = runtime.events$.pipe(
      map(event => this.toSessionUpdate(event)),
      filter(it => it !== undefined),
      map(update => ({sessionId: this.id, update})),
      share()
    )
  }

  static async create(cwd: string, configDir: string): Promise<AcpSession> {
    if (!isAbsolute(cwd)) {
      throw RequestError.invalidParams(undefined, "Session cwd must be an absolute path.")
    }

    const workDir = await requireDirectory(cwd).catch(() => {
      throw RequestError.invalidParams(undefined, "Session cwd must be an accessible directory.")
    })
    const config = await loadConfig(join(configDir, "config.toml"))
    const runtime = await AgentRuntime.create(workDir, configDir, config)
    return new AcpSession(runtime)
  }


  dispose(): Promise<void> {
    return this.runtime.dispose()
  }

  toSessionUpdate(event: RuntimeEvent): SessionUpdate | undefined {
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

}
