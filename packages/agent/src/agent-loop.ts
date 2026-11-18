import { type AssistantMessage, type Message, type Model, stream, type ToolResult } from "@nelvo/llm"
import type { AgentContext, AgentEventEmitter, RunOptions, RunResult, ToolExecution, TurnResult } from "./types.ts"
import { randomUUID } from "node:crypto"
import { Value } from "@sinclair/typebox/value"


export async function runAgentLoop(
    prompt: string,
    model: Model,
    context: AgentContext,
    emit: AgentEventEmitter,
    options?: RunOptions,
): Promise<RunResult> {
    const maxTurns = options?.maxTurns ?? 20
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) {
        throw new Error(`Max Turns (${maxTurns}) is not allowed.`)
    }
    await emit({type: "run_start"})

    // emit user message
    const userMessage = {role: "user" as const, id: randomUUID() as string, content: prompt}
    await emit({type: "message_start"})
    await emit({type: "message_end", message: userMessage})

    const history = [...context.messages, userMessage]
    const runContext = {...context, messages: history}
    const newMessages: Message[] = [userMessage]
    let turn = 0
    let retry = 0

    while (turn < maxTurns) {
        try {
            const {assistantMessage, toolResults} = await runAgentTurn(runContext, model, emit, options)
            runContext.messages.push(assistantMessage, ...toolResults)
            newMessages.push(assistantMessage, ...toolResults)
            // no more tool call
            if (toolResults.length === 0) {
                await emit({type: "run_end", newMessages, finishReason: "completed"})
                return {newMessages, finishReason: "completed"}
            }
            retry = 0  // refresh retry
            turn++
        } catch (e) {
            // retry with the same history
            if (retry >= 5) {
                const error = e instanceof Error ? e : new Error(String(e))
                await emit({type: "error", error})
                return {newMessages, finishReason: "error", error}
            }
            retry++
            await emit({type: "turn_retry", retry})
        }
    }

    await emit({type: "run_end", newMessages, finishReason: "maxTurns"})
    return {newMessages, finishReason: "maxTurns"}
}

export async function runAgentTurn(
    context: AgentContext,
    model: Model,
    emit: AgentEventEmitter,
    options?: RunOptions,
): Promise<TurnResult> {
    await emit({type: "turn_start"})
    let assistantMessage: AssistantMessage | undefined = undefined

    // collect stream event
    for await (const event of stream(model, context, options)) {
        switch (event.type) {
            case "error":
                throw event.error
            case "start":
                await emit({type: "message_start"})
                break
            case "text_start":
            case "text_delta":
            case "text_end":
            case "toolcall_start":
            case "toolcall_delta":
            case "toolcall_end":
                await emit({type: "message_update", event})
                break
            case "done":
                assistantMessage = event.message
                await emit({type: "message_end", message: event.message})
                break
        }
    }

    if (!assistantMessage) {
        throw new Error("Assistant message not found.")
    }

    // execute tool
    const toolMap = new Map((context.tools ?? []).map(it => [it.name, it]))
    const executions = assistantMessage.content
        .filter(it => it.type === "toolCall")
        .map(it => ({tool: toolMap.get(it.name), toolCall: it}))
    const toolResults = await executeAgentTools(executions, emit)

    await emit({type: "turn_end", assistantMessage, toolResults})
    return {assistantMessage, toolResults}
}

async function executeAgentTools(executions: ToolExecution[], emit: AgentEventEmitter): Promise<ToolResult[]> {
    const isSequential = executions.some(it => it.tool?.executeMode === "sequential")
    return isSequential ? executeSequentialTools(executions, emit) : executeParallelTools(executions, emit)
}


async function executeSequentialTools(executions: ToolExecution[], emit: AgentEventEmitter): Promise<ToolResult[]> {
    const results: ToolResult[] = []
    for (const execution of executions) {
        const {tool, toolCall} = execution
        await emit({type: "tool_execute_start", toolCall})
        let toolResult: ToolResult
        try {
            if (!tool) {
                throw new Error(`No such tool ${toolCall.name} was found.`)
            }
            const args: unknown = structuredClone(toolCall.arguments)
            Value.Assert(tool.parameters, args)
            const result = await tool.execute(args, {
                onUpdate: async progress => await emit({type: "tool_execute_update", toolCall, progress}),
            })
            toolResult = {
                toolCallId: toolCall.id,
                role: "tool" as const,
                content: result.content,
                isError: result.isError,
            }
        } catch (e) {
            const error = e instanceof Error ? e : new Error(String(e))
            toolResult = {
                toolCallId: toolCall.id,
                role: "tool" as const,
                content: error.message,
                isError: true,
            }
        }
        results.push(toolResult)
        await emit({type: "tool_execute_end", toolCall, toolResult})
    }
    return results
}

async function executeParallelTools(executions: ToolExecution[], emit: AgentEventEmitter): Promise<ToolResult[]> {
    return []
}
