import type {
    AssistantMessage,
    Context,
    GenerationOptions,
    Message,
    Model,
    StreamEvent,
    ToolCall,
    ToolDefinition,
    ToolResult,
} from "@nelvo/llm";
import type { Static, TSchema } from "@sinclair/typebox";

export type MessageUpdateEvent = Extract<StreamEvent, { type: `text_${string}` | `toolcall_${string}` }>

export type LoopEvent =
  // agent turn
  | { type: "turn_start" }
  | { type: "turn_end"; assistantMessage: AssistantMessage; toolResults: ToolResult[] }
  | { type: "turn_retry"; retry: number }

  // message
  | { type: "message_start"; role: Message["role"] }
  | { type: "message_update"; event: MessageUpdateEvent }
  | { type: "message_end"; message: Message }

  // tool
  | { type: "tool_execute_start"; toolCall: ToolCall }
  | { type: "tool_execute_update"; toolCall: ToolCall; progress: number }
  | { type: "tool_execute_end"; toolCall: ToolCall; toolResult: ToolResult; data?: unknown }

export type LoopEventEmitter = (event: LoopEvent) => void | Promise<void>

export type AgentTool<Parameter extends TSchema = TSchema, Data = unknown> = ToolDefinition<Parameter> & {
  executeMode: "sequential" | "parallel"
  execute(args: Static<Parameter>, context: ToolExecuteContext): Promise<ToolExecuteResult<Data>>
}

export type ToolExecution = {
  tool: AgentTool<any> | undefined
  toolCall: ToolCall
  requestPermission?: ToolPermissionHandler
}

export type ToolExecuteContext = {
  signal?: AbortSignal
  onUpdate: (progress: number) => Promise<void>
}

export type ToolExecuteResult<T> = {
  content: string
  data?: T
  isError?: boolean
}

export type LoopContext = Omit<Context, "tools"> & {
  tools: AgentTool<any>[]
  host?: AgentHost
}

export type TurnResult = {
  assistantMessage: AssistantMessage
  toolResults: ToolResult[]
}

export type AgentOptions = GenerationOptions & {
  maxTurns?: number
}

export type RunContext = LoopContext & {
  model: Model
  options: AgentOptions
}

export type RunResult =
  | { finishReason: "completed" }
  | { finishReason: "maxTurns" }
  | { finishReason: "cancelled" }
  | { finishReason: "error"; error: Error }

export type AgentConfig = {
  model: Model
  systemPrompt: string
  tools: AgentTool<any>[]
  options: AgentOptions
}

export type AgentRunEvent =
  | { type: "run_start"; runId: string }
  | ({ type: "run_end"; runId: string } & RunResult)
  | (LoopEvent & { runId: string })

export type AgentEvent = AgentRunEvent | { type: "config_update"; config: AgentConfig }

export type ToolPermission = "allow" | "reject"

export type ToolPermissionHandler = (toolCall: ToolCall, signal?: AbortSignal) => Promise<ToolPermission>

export type AgentHost = {
  requestPermission?: ToolPermissionHandler
}
