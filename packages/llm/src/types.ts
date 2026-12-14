import type { TSchema } from "@sinclair/typebox";
import type { OpenAI } from "openai";

export type HumanMessage = {
    id: string
    role: "user"
    content: string
}

export type ToolCall = {
    id: string
    name: string
    arguments: Record<string, unknown>
}

export type ToolCallPart = {
    id?: string
    name?: string
    argumentsPart?: string
}

export type ToolResult = {
    toolCallId: string
    role: "tool"
    content: string
    data?: unknown
    isError?: boolean
}

export type AssistantContent =
    | { type: "text", text: string }
    | { type: "toolCall", id: string, name: string, arguments: Record<string, unknown> }

export type AssistantContentPart =
    | { type: "text", text: string }
    | { type: "toolCall", id?: string, name?: string, argumentsPart?: string }

export type AssistantMessage = {
    id: string
    role: "assistant"
    content: AssistantContent[]
    // 由对应适配器生成和消费；修改 content 时应移除此字段，避免重放旧内容。
    providerData?: AssistantProviderData
}

export type ResponsesReplayItem = Extract<
    OpenAI.Responses.ResponseOutputItem,
    { type: "message" | "function_call" | "reasoning" }
>

export type AssistantProviderData = {
    api: "openai-responses"
    source: Pick<Model, "id" | "provider" | "baseUrl">
    items: ResponsesReplayItem[]
}

export type Message = HumanMessage | AssistantMessage | ToolResult


export type ToolDefinition<Parameter extends TSchema = TSchema> = {
    name: string
    description: string
    parameters: Parameter
}

export type Context = {
    systemPrompt: string
    messages: Message[]
    tools: ToolDefinition[]
}

export type Api =
    | "openai-completions"
    | "openai-responses"

export type Model = {
    id: string
    provider: string
    api: Api
    baseUrl: string
}

export type StreamEvent =
    | { type: "start" }

    // 文本流
    | { type: "text_start"; contentIndex: number }
    | { type: "text_delta"; contentIndex: number; delta: string }
    | { type: "text_end"; contentIndex: number; content: string }

    // 工具调用流
    | { type: "toolcall_start"; contentIndex: number }
    | { type: "toolcall_delta"; contentIndex: number; delta: ToolCallPart }
    | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }

    // 结束事件
    | { type: "done"; message: AssistantMessage }
    | { type: "error"; error: Error };

export type ThinkingLevel = "low" | "medium" | "high" | "xhigh" | "max"

export type StreamConfig = {
    apiKey?: string
    thinkingLevel?: ThinkingLevel
}

export type StreamOptions = {
    signal?: AbortSignal
} & StreamConfig

export type StreamFunction =
    (model: Model, context: Context, options?: StreamOptions) => AsyncGenerator<StreamEvent>
