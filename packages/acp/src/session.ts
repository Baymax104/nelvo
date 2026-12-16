import { RequestError, type ContentBlock, type PromptResponse } from "@agentclientprotocol/sdk"
import { AgentRuntime, loadConfig, requireDirectory } from "@nelvo/runtime"
import { randomUUID } from "node:crypto"
import { isAbsolute, join } from "node:path"
import { AcpHost, type AcpClient } from "./host.ts"
import { AcpRun } from "./run.ts"

export class AcpSession {
  private readonly host: AcpHost
  private readonly runtime: AgentRuntime
  private currentRun?: AcpRun
  private disposal?: Promise<void>

  private constructor(runtime: AgentRuntime, host: AcpHost) {
    this.runtime = runtime
    this.host = host
  }

  static async create(cwd: string, configDir: string, client: AcpClient): Promise<AcpSession> {
    if (!isAbsolute(cwd)) {
      throw RequestError.invalidParams(undefined, "Session cwd must be an absolute path.")
    }

    const workDir = await requireDirectory(cwd).catch(() => {
      throw RequestError.invalidParams(undefined, "Session cwd must be an accessible directory.")
    })
    const config = await loadConfig(join(configDir, "config.toml"))
    const host = new AcpHost(client, randomUUID())
    const runtime = await AgentRuntime.create(workDir, configDir, config, host)
    return new AcpSession(runtime, host)
  }

  get id(): string {
    return this.host.sessionId
  }

  async prompt(prompt: ContentBlock[]): Promise<PromptResponse> {
    if (this.disposal) {
      throw new Error("Session is disposed.")
    }

    if (this.currentRun) {
      throw new Error("Session is already running.")
    }

    const run = AcpRun.start(this.runtime, this.host, prompt)
    this.currentRun = run

    try {
      return await run.result
    } finally {
      this.currentRun = undefined
    }
  }

  cancel(): void {
    this.currentRun?.cancel()
  }

  async dispose(): Promise<void> {
    return (this.disposal ??= this.close())
  }

  private async close(): Promise<void> {
    const run = this.currentRun
    if (run) {
      run.cancel()
      await Promise.allSettled([run.result])
    }
    await this.runtime.dispose()
  }
}
