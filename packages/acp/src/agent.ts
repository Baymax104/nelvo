import * as acp from "@agentclientprotocol/sdk"
import pkg from "../package.json" with { type: "json" }
import type { AcpClient } from "./host.ts"
import { AcpSession } from "./session.ts"

export class AcpAgent {
  private readonly configDir: string
  private readonly sessions = new Map<string, AcpSession>()
  private readonly pendingSessions = new Set<Promise<AcpSession>>()
  private readonly closingSessions = new Set<Promise<void>>()
  private disposal?: Promise<void>
  private clientCapabilities: acp.ClientCapabilities = {}

  constructor(configDir: string) {
    this.configDir = configDir
  }

  private requireSession(sessionId: string): AcpSession {
    const session = this.sessions.get(sessionId)
    if (!session) {
      throw acp.RequestError.sessionNotFound(sessionId)
    }
    return session
  }

  async initialize(params: acp.InitializeRequest): Promise<acp.InitializeResponse> {
    this.clientCapabilities = params.clientCapabilities ?? {}
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentInfo: {
        name: "nelvo",
        version: pkg.version,
      },
      agentCapabilities: {
        sessionCapabilities: {
          close: {},
        },
      },
      authMethods: [],
    }
  }

  async newSession(params: acp.NewSessionRequest, client: AcpClient): Promise<acp.NewSessionResponse> {
    if (this.disposal) {
      throw new Error("Agent is disposed.")
    }
    const creating = AcpSession.create(params.cwd, this.configDir, client)
    this.pendingSessions.add(creating)

    try {
      const session = await creating
      if (this.disposal) {
        throw new Error("Agent is disposed.")
      }
      this.sessions.set(session.id, session)
      return {
        sessionId: session.id,
        configOptions: session.buildConfigOptions(),
      }
    } finally {
      this.pendingSessions.delete(creating)
    }
  }

  async prompt({ sessionId, prompt }: acp.PromptRequest): Promise<acp.PromptResponse> {
    const session = this.requireSession(sessionId)
    return session.prompt(prompt)
  }

  cancel({ sessionId }: acp.CancelNotification) {
    this.sessions.get(sessionId)?.cancel()
  }

  async closeSession({ sessionId }: acp.CloseSessionRequest): Promise<acp.CloseSessionResponse> {
    const session = this.requireSession(sessionId)
    this.sessions.delete(sessionId)
    const closing = session.dispose()
    this.closingSessions.add(closing)

    try {
      await closing
      return {}
    } finally {
      this.closingSessions.delete(closing)
    }
  }

  dispose(): Promise<void> {
    if (this.disposal) {
      return this.disposal
    }
    const disposals = [
      ...[...this.pendingSessions].map((it) =>
        it.then(
          (s) => s.dispose(),
          () => {
            // ignore create error
          },
        ),
      ),
      ...[...this.sessions.values()].map((it) => it.dispose()),
      ...this.closingSessions,
    ]
    this.sessions.clear()
    this.disposal = Promise.allSettled(disposals).then((results) => {
      const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason)
      if (errors.length) {
        throw new AggregateError(errors, "Failed to dispose sessions.")
      }
    })
    return this.disposal
  }

  async setSessionConfigOption(params: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse> {
    const session = this.requireSession(params.sessionId)
    return session.setConfigOption(params)
  }
}
