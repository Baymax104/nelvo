import * as acp from "@agentclientprotocol/sdk"
import { Readable, Writable } from "node:stream"
import { AcpAgent } from "./agent.ts"

const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>
const output = Writable.toWeb(process.stdout)

const stream = acp.ndJsonStream(output, input)

const agent = new AcpAgent()

acp
  .agent({ name: "nelvo" })
  .onRequest("initialize", async (context) => agent.initialize(context.params))
  .connect(stream)
