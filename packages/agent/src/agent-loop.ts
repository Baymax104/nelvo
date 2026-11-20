import { type AssistantMessage, type HumanMessage, type Model, stream, type ToolResult } from "@nelvo/llm"
import type { LoopContext, LoopEventEmitter, RunOptions, RunResult, ToolExecution, TurnResult } from "./types.ts"
import { Value } from "@sinclair/typebox/value"


export async function runAgentLoop(
    userMessage: HumanMessage,
    model: Model,
    context: LoopContext,
    emit: LoopEventEmitter,
    options?: RunOptions,
): Promise<RunResult> {
    await emit({type: "run_start"})

    const maxTurns = options?.maxTurns ?? 20
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) {
        const error = new Error(`Max Turns (${maxTurns}) is not allowed.`)
        await emit({type: "error", error})
        return {finishReason: "error", error}
    }

    // emit user message
    await emit({type: "message_start", role: "user"})
    await emit({type: "message_end", message: userMessage})

    const history = [...context.messages, userMessage]
    const runContext = {...context, messages: history}
    let turn = 0
    let retry = 0

    while (turn < maxTurns) {
        try {
            const {assistantMessage, toolResults} = await runAgentTurn(runContext, model, emit, options)
            runContext.messages.push(assistantMessage, ...toolResults)
            // no more tool call
            if (toolResults.length === 0) {
                await emit({type: "run_end", finishReason: "completed"})
                return {finishReason: "completed"}
            }
            retry = 0  // refresh retry
            turn++
        } catch (e) {
            // retry with the same history
            if (retry >= 5) {
                const error = e instanceof Error ? e : new Error(String(e))
                await emit({type: "error", error})
                return {finishReason: "error", error}
            }
            retry++
            await emit({type: "turn_retry", retry})
        }
    }

    await emit({type: "run_end", finishReason: "maxTurns"})
    return {finishReason: "maxTurns"}
}

async function runAgentTurn(
    context: LoopContext,
    model: Model,
    emit: LoopEventEmitter,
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
                await emit({type: "message_start", role: "assistant"})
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
            default:
                break
        }
    }

    if (!assistantMessage) {
        throw new Error("Assistant message not found.")
    }

    // execute tool
    const toolMap = new Map(context.tools.map(it => [it.name, it]))
    const executions = assistantMessage.content
        .filter(it => it.type === "toolCall")
        .map(it => ({tool: toolMap.get(it.name), toolCall: it}))
    const toolResults = await executeAgentTools(executions, emit)

    for (const message of toolResults) {
        await emit({type: "message_start", role: "tool"})
        await emit({type: "message_end", message})
    }

    await emit({type: "turn_end", assistantMessage, toolResults})
    return {assistantMessage, toolResults}
}

async function executeAgentTools(executions: ToolExecution[], emit: LoopEventEmitter): Promise<ToolResult[]> {
    const isSequential = executions.some(it => it.tool?.executeMode === "sequential")
    const results: ToolResult[] = []
    if (isSequential) {
        for (const execution of executions) {
            results.push(await executeSingleTool(execution, emit))
        }
    } else {
        const tasks = executions.map(async execution => executeSingleTool(execution, emit))
        results.push(...(await Promise.all(tasks)))
    }
    return results
}

async function executeSingleTool(execution: ToolExecution, emit: LoopEventEmitter): Promise<ToolResult> {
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
    await emit({type: "tool_execute_end", toolCall, toolResult})
    return toolResult
}
