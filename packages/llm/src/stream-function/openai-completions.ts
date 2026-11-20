import type {
    AssistantContent,
    AssistantContentPart,
    AssistantMessage,
    Context,
    Model,
    StreamEvent,
    StreamOptions,
    ToolCall,
    ToolCallPart,
} from "../types.ts";
import { OpenAI } from "openai";


function transformToOpenAIMessages(context: Context): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = []
    if (context.systemPrompt) {
        messages.push({role: "system", content: context.systemPrompt})
    }
    for (const message of context.messages) {
        switch (message.role) {
            case "user":
                messages.push({role: "user", content: message.content})
                break
            case "tool":
                messages.push({role: "tool", tool_call_id: message.toolCallId, content: message.content})
                break
            case "assistant": {
                // build text content
                const textContent = message.content
                    .filter(it => it.type === "text")
                    .map(it => it.text)
                    .join("")

                // build tool blocks
                const toolBlocks = message.content
                    .filter(it => it.type === "toolCall")
                    .map(block => {
                        return {
                            id: block.id,
                            type: "function" as const,
                            function: {name: block.name, arguments: JSON.stringify(block.arguments)},
                        }
                    })

                messages.push({
                    role: "assistant",
                    content: textContent,
                    ...(toolBlocks.length > 0 && {tool_calls: toolBlocks}),
                })
                break
            }
            default:
                break
        }
    }

    return messages
}

function transformToOpenAITools(context: Context): OpenAI.Chat.Completions.ChatCompletionTool[] {
    return context.tools.map(tool => ({
        type: "function",
        function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
        },
    }))
}

function createOpenAIClient(model: Model, options?: StreamOptions): OpenAI {
    const apiKey = options?.apiKey?.trim()
    if (!apiKey) {
        throw new Error(`API key not found.`);
    }
    return new OpenAI({
        apiKey: apiKey,
        baseURL: model.baseUrl,
    })
}

function transformToAssistantContent(parts: AssistantContentPart[]): AssistantContent[] {
    return parts.map(part => {
        switch (part.type) {
            case "text":
                return {...part}
            case "toolCall": {
                if (!part.id || !part.name || !part.argumentsPart) {
                    throw new Error("ToolCall part incomplete.")
                }
                const args: unknown = JSON.parse(part.argumentsPart)
                if (typeof args !== "object" || args === null || Array.isArray(args)) {
                    throw new Error(`Tool "${part.name}" arguments must be a JSON object.`)
                }
                const toolCall: ToolCall = {
                    id: part.id,
                    name: part.name,
                    arguments: args as Record<string, unknown>,
                }
                return {type: "toolCall", ...toolCall}
            }
        }
    })
}


export async function* streamOpenAICompletions(model: Model, context: Context, options?: StreamOptions): AsyncGenerator<StreamEvent> {
    const client = createOpenAIClient(model, options)
    const messages = transformToOpenAIMessages(context)
    const tools = transformToOpenAITools(context)
    const completions = await client.chat.completions.create({
        model: model.id,
        ...(options?.temperature !== undefined && {temperature: options.temperature}),
        ...(options?.maxTokens !== undefined && {max_completion_tokens: options.maxTokens}),
        stream: true,
        messages,
        tools,
    })

    const assistantContentParts: AssistantContentPart[] = []
    let textBlockIndex = -1
    const toolBlockIndexMap: Map<number, number> = new Map()
    let finishReason: string | null = null
    let completionId: string | null = null
    try {
        yield {type: "start"}
        for await (const completion of completions) {
            completionId = completion.id ?? completionId
            const choice = completion.choices[0]
            if (!choice) {
                continue
            }
            finishReason = choice.finish_reason ?? finishReason
            if (!choice.delta) {
                continue
            }
            const delta = choice.delta
            if (delta.content) {
                // has no text block currently
                if (textBlockIndex === -1) {
                    textBlockIndex = assistantContentParts.length
                    assistantContentParts.push({type: "text", text: delta.content})
                    yield {type: "text_start", contentIndex: textBlockIndex}
                } else {
                    // has text block, append it
                    const textBlock = assistantContentParts[textBlockIndex]! as { type: "text", text: string }
                    textBlock.text = textBlock.text.concat(delta.content)
                }
                yield {type: "text_delta", contentIndex: textBlockIndex, delta: delta.content}
            }

            if (delta.tool_calls?.length) {
                for (const tool_call of delta.tool_calls) {
                    const toolCallIndex = tool_call.index
                    const toolCall: ToolCallPart = {
                        id: tool_call.id,
                        name: tool_call.function?.name,
                        argumentsPart: tool_call.function?.arguments,
                    }
                    let toolBlockIndex
                    // has no tool block
                    if (!toolBlockIndexMap.has(toolCallIndex)) {
                        toolBlockIndex = assistantContentParts.length
                        toolBlockIndexMap.set(toolCallIndex, toolBlockIndex)
                        assistantContentParts.push({type: "toolCall", ...toolCall})
                        yield {type: "toolcall_start", contentIndex: toolBlockIndex}
                    } else {
                        toolBlockIndex = toolBlockIndexMap.get(toolCallIndex)!
                        const toolBlock = assistantContentParts[toolBlockIndex]! as ToolCallPart & { type: "toolCall" }
                        toolBlock.id = toolCall.id || toolBlock.id
                        toolBlock.name = toolCall.name || toolBlock.name
                        if (toolCall.argumentsPart) {
                            toolBlock.argumentsPart = (toolBlock.argumentsPart ?? "") + toolCall.argumentsPart
                        }
                    }
                    yield {type: "toolcall_delta", contentIndex: toolBlockIndex, delta: toolCall}
                }
            }

        }

        if (!finishReason) {
            throw new Error("Stream not finished.")
        }

        if (finishReason !== "stop" && finishReason !== "tool_calls") {
            throw new Error(`Stream denied by ${finishReason}`)
        }
        if (!completionId) {
            throw new Error("Completion id not found")
        }

        const assistantContent = transformToAssistantContent(assistantContentParts)

        // emit
        for (const [contentIndex, value] of assistantContent.entries()) {
            switch (value.type) {
                case "text": {
                    const {text: content} = value
                    yield {type: "text_end", contentIndex, content}
                    break
                }
                case "toolCall": {
                    const {type: _, ...toolCall} = value
                    yield {type: "toolcall_end", contentIndex, toolCall}
                    break
                }
            }
        }
        const assistantMessage: AssistantMessage = {
            role: "assistant",
            id: completionId,
            content: assistantContent,
        }
        yield {type: "done", message: assistantMessage}
    } catch (e) {
        const error = e instanceof Error ? e : new Error(String(e))
        yield {type: "error", error}
    }
}
