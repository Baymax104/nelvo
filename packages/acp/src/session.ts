import { RequestError, type SessionNotification } from "@agentclientprotocol/sdk"
import { AgentRuntime, loadConfig, requireDirectory } from "@nelvo/runtime"
import { randomUUID } from "node:crypto"
import { isAbsolute, join } from "node:path"

type SessionNotifier = (notification: SessionNotification,) => Promise<void>

export class AcpSession {
  readonly id = randomUUID()
  readonly runtime: AgentRuntime
  private prompting = false

  private constructor(runtime: AgentRuntime) {
    this.runtime = runtime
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

  async prompt(text: string, notify: SessionNotifier) {
    if (this.prompting) {
      throw new Error("Session is already running.")
    }
  }

  dispose(): Promise<void> {
    return this.runtime.dispose()
  }
}
