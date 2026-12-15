import * as acp from "@agentclientprotocol/sdk"
import type { AcpAgent } from "./agent.ts"

export function createAcp(agent: AcpAgent) {
  return acp
    .agent({ name: "nelvo" })
    .onRequest("initialize", (context) => agent.initialize(context.params))
    .onRequest("session/new", (context) => agent.newSession(context.params))
}
