import * as acp from "@agentclientprotocol/sdk"
import type { AcpAgent } from "./agent.ts"

export function createAcp(agent: AcpAgent) {
  return acp
    .agent({ name: "nelvo" })
    .onRequest("initialize", ({ params }) => agent.initialize(params))
    .onRequest("session/new", ({ params, client }) => agent.newSession(params, client))
    .onRequest("session/prompt", ({ params }) => agent.prompt(params))
    .onNotification("session/cancel", ({ params }) => agent.cancel(params))
}
