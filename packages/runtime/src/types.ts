import type { AgentEvent, AgentTool, RunResult } from "@nelvo/agent"
import { type Static, type TSchema } from "@sinclair/typebox"
import type { Observable } from "rxjs"
import { FileToolDataSchema } from "./utils/file-changes.ts"


export type RuntimeContext = {
  readonly workDir: string
  readonly configDir: string
}

export type Skill = {
  readonly name: string
  readonly description: string
  readonly path: string
}

export type ToolFactoryContext = RuntimeContext

export type ToolKind = "read" | "edit" | "other"

export type ToolLocation = {
  path: string
  line?: number
}

export type ToolCallInfo = {
  title?: string
  locations?: ToolLocation[]
}

export type RuntimeToolInfo = ToolCallInfo & {
  kind: ToolKind
  title: string
}

export type RuntimeTool<Parameter extends TSchema = TSchema, Data = unknown> = AgentTool<Parameter, Data> & {
  kind?: ToolKind
  describe?(args: Static<Parameter>): ToolCallInfo
}

export const RuntimeToolDataSchema = FileToolDataSchema

export type RuntimeToolData = Static<typeof RuntimeToolDataSchema>

export type RuntimeEvent =
  | Exclude<AgentEvent, { type: "tool_execute_start" | "tool_execute_end" }>
  | (Extract<AgentEvent, { type: "tool_execute_start" }> & { info: RuntimeToolInfo })
  | (Omit<Extract<AgentEvent, { type: "tool_execute_end" }>, "data"> & { data?: RuntimeToolData })

export type RuntimeRunEvent = Extract<RuntimeEvent, { runId: string }>

export type RuntimeRun = {
  readonly id: string
  readonly events$: Observable<RuntimeRunEvent>
  start(): Promise<RunResult>
  cancel(): void
}
