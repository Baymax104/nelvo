import * as acp from "@agentclientprotocol/sdk"
import pkg from "../package.json" with { type: "json" }

export class AcpAgent {
  private clientCapabilities: acp.ClientCapabilities = {}

  async initialize(params: acp.InitializeRequest): Promise<acp.InitializeResponse> {
    this.clientCapabilities = params.clientCapabilities ?? {}
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentInfo: {
        name: "nelvo",
        version: pkg.version,
      },
      agentCapabilities: {},
      authMethods: [],
    }
  }
}
