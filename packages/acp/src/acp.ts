import * as acp from "@agentclientprotocol/sdk"
import type { RuntimeEvent } from "@nelvo/runtime"
import type { AcpAgent } from "./agent.ts"

export function createAcp(agent: AcpAgent) {
  return acp
    .agent({ name: "nelvo" })
    .onRequest("initialize", (context) => agent.initialize(context.params))
    .onRequest("session/new", (context) => agent.newSession(context.params))
}

export function toSessionUpdate(event: RuntimeEvent): acp.SessionUpdate | undefined {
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
