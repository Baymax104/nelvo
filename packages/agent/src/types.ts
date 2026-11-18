import type {
    AssistantMessage,
    Context,
    Message,
    StreamEvent,
    StreamOptions,
    ToolCall,
    ToolDefinition,
    ToolResult,
} from "@nelvo/llm"
import type { EventListener } from "./utils/event-bus.ts"
import type { Static, TSchema } from "@sinclair/typebox"


export type MessageUpdateEvent = Extract<StreamEvent, { type: `text_${string}` | `toolcall_${string}` }>


export type AgentEvent =
    // agent run
    | { type: "run_start" }
    | { type: "run_end"; newMessages: Message[]; finishReason: "completed" | "maxTurns" | "error" }

    // agent turn
    | { type: "turn_start" }
    | { type: "turn_end"; assistantMessage: AssistantMessage; toolResults: ToolResult[] }
    | { type: "turn_retry", retry: number }

    // message
    | { type: "message_start" }
    | { type: "message_update"; event: MessageUpdateEvent }
    | { type: "message_end"; message: Message }

    // tool
    | { type: "tool_execute_start"; toolCall: ToolCall }
    | { type: "tool_execute_update"; toolCall: ToolCall; progress: number }
    | { type: "tool_execute_end"; toolCall: ToolCall; toolResult: ToolResult }

    // error
    | { type: "error", error: Error }


export type AgentEventEmitter = EventListener<AgentEvent>

export type AgentTool<
    Parameter extends TSchema = TSchema,
    Data = unknown
> = ToolDefinition<Parameter> & {
    executeMode: "sequential" | "parallel"
    execute(
        args: Static<Parameter>,
        context: ToolExecuteContext,
    ): Promise<ToolExecuteResult<Data>>
}

export type ToolExecution = {
    tool: AgentTool<any> | undefined
    toolCall: ToolCall
}

export type ToolExecuteContext = {
    onUpdate: (progress: number) => Promise<void>
}

export type ToolExecuteResult<T> = {
    content: string
    data?: T
    isError?: boolean
}

export type AgentContext = Omit<Context, "tools"> & {
    tools?: AgentTool<any>[]
}

export type TurnResult = {
    assistantMessage: AssistantMessage
    toolResults: ToolResult[]
}

export type RunOptions = {
    maxTurns?: number
} & StreamOptions

export type RunResult = {
    newMessages: Message[]
    finishReason: "completed" | "maxTurns" | "error"
    error?: Error
}
