import { OpenAI } from "openai"
import type { AssistantContent, AssistantMessage, Context, Model, ResponsesReplayItem, StreamEvent, StreamOptions, ToolCall, ToolCallPart } from "../types.ts"


function buildInput(model: Model, context: Context): OpenAI.Responses.ResponseInput {
    const input: OpenAI.Responses.ResponseInput = []
    for (const message of context.messages) {
        switch (message.role) {
            case "user":
                input.push({role: "user", content: message.content})
                break
            case "tool":
                input.push({type: "function_call_output", call_id: message.toolCallId, output: message.content})
                break
            case "assistant": {
                const history = message.providerData
                if (history?.api === model.api && history.source.provider === model.provider
                    && history.source.id === model.id && history.source.baseUrl === model.baseUrl) {
                    input.push(...history.items)
                    break
                }
                for (const part of message.content) {
                    if (part.type === "text") {
                        input.push({role: "assistant", content: part.text})
                    } else {
                        input.push({
                            type: "function_call", call_id: part.id, name: part.name,
                            arguments: JSON.stringify(part.arguments),
                        })
                    }
                }
                break
            }
        }
    }
    return input
}


function readOutput(
    output: OpenAI.Responses.ResponseOutputItem[],
    reasoningItems: ReadonlyMap<string, OpenAI.Responses.ResponseReasoningItem>,
) {
    const content = new Map<string, AssistantContent>()
    const items: ResponsesReplayItem[] = []
    for (const [outputIndex, item] of output.entries()) {
        switch (item.type) {
            case "message":
                items.push(item)
                for (const [partIndex, part] of item.content.entries()) {
                    const text = part.type === "output_text" ? part.text : part.refusal
                    content.set(`${outputIndex}.${partIndex}`, {type: "text", text})
                }
                break
            case "function_call":
                items.push(item)
                content.set(String(outputIndex), {type: "toolCall", ...parseToolCall(item.call_id, item.name, item.arguments)})
                break
            case "reasoning":
                items.push(reasoningItems.get(item.id) ?? item)
                break
        }
    }
    return {content, items}
}

function createOpenAIClient(model: Model, options?: StreamOptions): OpenAI {
    const apiKey = options?.apiKey?.trim()
    if (!apiKey) {
        throw new Error("API key not found.")
    }
    return new OpenAI({apiKey, baseURL: model.baseUrl})
}


function parseToolCall(id?: string, name?: string, json?: string): ToolCall {
    if (!id || !name || !json) {
        throw new Error("ToolCall part incomplete.")
    }
    const args: unknown = JSON.parse(json)
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
        throw new Error(`Tool "${name}" arguments must be a JSON object.`)
    }
    return {id, name, arguments: args as Record<string, unknown>}
}


export async function* streamOpenAIResponses(model: Model, context: Context, options?: StreamOptions): AsyncGenerator<StreamEvent> {
    const client = createOpenAIClient(model, options)
    const thinkingLevel = options?.thinkingLevel
    const response = await client.responses.create({
        model: model.id,
        input: buildInput(model, context),
        ...(context.systemPrompt && {instructions: context.systemPrompt}),
        ...(thinkingLevel?.trim() && {reasoning: {effort: thinkingLevel as OpenAI.ReasoningEffort}}),
        tools: context.tools.map(tool => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: false,
        })),
        // 由调用方持有历史。加密推理项可以随工具结果传给下一轮。
        store: false,
        include: ["reasoning.encrypted_content"],
        stream: true,
    }, {
        signal: options?.signal
    })

    // Responses 的内容位置由输出项和项内位置共同决定。Nelvo 按首次出现顺序分配连续下标。
    const indices = new Map<string, number>()
    const reasoningItems = new Map<string, OpenAI.Responses.ResponseReasoningItem>()

    function* emitDelta(key: string, delta: string | ToolCallPart): Generator<StreamEvent> {
        const isText = typeof delta === "string"
        let contentIndex = indices.get(key)
        if (contentIndex === undefined) {
            contentIndex = indices.size
            indices.set(key, contentIndex)
            yield {type: isText ? "text_start" : "toolcall_start", contentIndex}
        }
        yield isText ? {type: "text_delta", contentIndex, delta} : {type: "toolcall_delta", contentIndex, delta}
    }

    try {
        yield {type: "start"}
        for await (const event of response) {
            switch (event.type) {
                case "response.output_text.delta":
                case "response.refusal.delta":
                    if (event.delta) {
                        yield* emitDelta(`${event.output_index}.${event.content_index}`, event.delta)
                    }
                    break
                case "response.output_item.added":
                    if (event.item.type === "function_call") {
                        yield* emitDelta(String(event.output_index), {
                            id: event.item.call_id, name: event.item.name, argumentsPart: event.item.arguments,
                        })
                    }
                    break
                case "response.function_call_arguments.delta":
                    yield* emitDelta(String(event.output_index), {argumentsPart: event.delta})
                    break
                case "response.output_item.done":
                    if (event.item.type === "reasoning" && event.item.encrypted_content) {
                        reasoningItems.set(event.item.id, event.item)
                    }
                    break
                case "response.completed": {
                    if (!event.response.id) {
                        throw new Error("Response id not found.")
                    }
                    const {content: output, items} = readOutput(event.response.output, reasoningItems)
                    for (const [key, part] of output) {
                        if (indices.has(key)) {
                            continue
                        }
                        if (part.type === "text") {
                            yield* emitDelta(key, part.text)
                        } else {
                            yield* emitDelta(key, {
                                id: part.id, name: part.name, argumentsPart: JSON.stringify(part.arguments),
                            })
                        }
                    }
                    const content = [...indices.keys()].map(key => {
                        const part = output.get(key)
                        if (!part) {
                            throw new Error(`Completed response is missing streamed content at ${key}.`)
                        }
                        return part
                    })
                    for (const [contentIndex, part] of content.entries()) {
                        if (part.type === "text") {
                            yield {type: "text_end", contentIndex, content: part.text}
                        } else {
                            const {type: _, ...toolCall} = part
                            yield {type: "toolcall_end", contentIndex, toolCall}
                        }
                    }
                    const message: AssistantMessage = {
                        id: event.response.id, role: "assistant", content,
                        providerData: {
                            api: "openai-responses",
                            source: {id: model.id, provider: model.provider, baseUrl: model.baseUrl},
                            items,
                        },
                    }
                    yield {type: "done", message}
                    return
                }
                case "response.failed":
                    throw new Error(event.response.error?.message ?? "Response failed.")
                case "response.incomplete":
                    throw new Error(`Response incomplete: ${event.response.incomplete_details?.reason ?? "unknown reason"}.`)
                case "error":
                    throw new Error(event.message)
            }
        }
        throw new Error("Stream not finished.")
    } catch (error) {
        yield {type: "error", error: error instanceof Error ? error : new Error(String(error))}
    }
}
