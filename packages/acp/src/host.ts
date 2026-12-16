import type {
  AgentContext,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SendRequestOptions,
  SessionUpdate,
} from "@agentclientprotocol/sdk"
import type { AgentHost, ToolPermissionHandler } from "@nelvo/agent"

export type AcpClient = Pick<AgentContext, "notify"> & {
  request(
    method: "session/request_permission",
    params: RequestPermissionRequest,
    options?: SendRequestOptions,
  ): Promise<RequestPermissionResponse>
}

export class AcpHost implements AgentHost {
  private readonly client: AcpClient
  readonly sessionId: string

  constructor(client: AcpClient, sessionId: string) {
    this.client = client
    this.sessionId = sessionId
  }

  notify(update: SessionUpdate): Promise<void> {
    return this.client.notify("session/update", { sessionId: this.sessionId, update })
  }

  readonly requestPermission: ToolPermissionHandler = async (toolCall, signal) => {
    const { outcome } = await this.client.request(
      "session/request_permission",
      {
        sessionId: this.sessionId,
        toolCall: {
          toolCallId: toolCall.id,
          title: toolCall.name,
          rawInput: toolCall.arguments,
        },
        options: [
          {
            optionId: "allow_once",
            kind: "allow_once",
            name: "允许本次",
          },
          {
            optionId: "reject_once",
            kind: "reject_once",
            name: "拒绝本次",
          },
        ],
      },
      {
        cancellationSignal: signal,
        stopWaitingOnCancel: true,
      },
    )
    return outcome.outcome === "selected" && outcome.optionId === "allow_once" ? "allow" : "reject"
  }
}
