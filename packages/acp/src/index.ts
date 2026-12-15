import * as acp from "@agentclientprotocol/sdk"
import { resolvePath } from "@nelvo/runtime"
import { Readable, Writable } from "node:stream"
import { createAcp } from "./acp.ts"
import { AcpAgent } from "./agent.ts"

const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>
const output = Writable.toWeb(process.stdout)
const stream = acp.ndJsonStream(output, input)

const agent = new AcpAgent(resolvePath("~/.nelvo"))
const connection = createAcp(agent).connect(stream)

try {
  await connection.closed
} finally {
  await agent.dispose()
}
