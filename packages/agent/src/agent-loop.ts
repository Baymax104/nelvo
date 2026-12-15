import { type AssistantMessage, type Context, type HumanMessage, type Model, stream, type ToolResult } from "@nelvo/llm"
import { Value } from "@sinclair/typebox/value"
import type { AgentOptions, LoopContext, LoopEventEmitter, RunResult, ToolExecution, TurnResult } from "./types.ts"

export async function runAgentLoop(
  userMessage: HumanMessage,
  model: Model,
  context: LoopContext,
  emit: LoopEventEmitter,
  options?: AgentOptions,
  signal?: AbortSignal,
): Promise<RunResult> {
  await emit({ type: "run_start" })

  const maxTurns = options?.maxTurns ?? 20
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) {
    const error = new Error(`Max Turns (${maxTurns}) is not allowed.`)
    await emit({ type: "run_end", finishReason: "error", error })
    return { finishReason: "error", error }
  }

  // emit user message
  await emit({ type: "message_start", role: "user" })
  await emit({ type: "message_end", message: userMessage })

  const history = [...context.messages, userMessage]
  const runContext = { ...context, messages: history }
  let turn = 0
  let retry = 0

  while (turn < maxTurns) {
    try {
      signal?.throwIfAborted()
      const { assistantMessage, toolResults } = await runAgentTurn(runContext, model, emit, options, signal)
      runContext.messages.push(assistantMessage, ...toolResults)
      signal?.throwIfAborted()
      // no more tool call
      if (toolResults.length === 0) {
        await emit({ type: "run_end", finishReason: "completed" })
        return { finishReason: "completed" }
      }
      retry = 0 // refresh retry
      turn++
    } catch (e) {
      if (signal?.aborted) {
        await emit({ type: "run_end", finishReason: "cancelled" })
        return { finishReason: "cancelled" }
      }

      // retry with the same history
      if (retry >= 5) {
        const error = e instanceof Error ? e : new Error(String(e))
        await emit({ type: "run_end", finishReason: "error", error })
        return { finishReason: "error", error }
      }
      retry++
      await emit({ type: "turn_retry", retry })
    }
  }

  await emit({ type: "run_end", finishReason: "maxTurns" })
  return { finishReason: "maxTurns" }
}

async function runAgentTurn(
  context: LoopContext,
  model: Model,
  emit: LoopEventEmitter,
  options?: AgentOptions,
  signal?: AbortSignal,
): Promise<TurnResult> {
  await emit({ type: "turn_start" })
  let assistantMessage: AssistantMessage | undefined = undefined

  const modelContext: Context = {
    systemPrompt: context.systemPrompt,
    messages: context.messages,
    tools: context.tools,
  }

  // collect stream event
  for await (const event of stream(model, modelContext, {
    ...options,
    signal,
  })) {
    signal?.throwIfAborted()
    switch (event.type) {
      case "error":
        throw event.error
      case "start":
        await emit({ type: "message_start", role: "assistant" })
        break
      case "text_start":
      case "text_delta":
      case "text_end":
      case "toolcall_start":
      case "toolcall_delta":
      case "toolcall_end":
        await emit({ type: "message_update", event })
        break
      case "done":
        assistantMessage = event.message
        await emit({ type: "message_end", message: event.message })
        break
      default:
        break
    }
  }

  if (!assistantMessage) {
    throw new Error("Assistant message not found.")
  }

  // execute tool
  const toolMap = new Map(context.tools.map((it) => [it.name, it]))
  const executions: ToolExecution[] = assistantMessage.content
    .filter((it) => it.type === "toolCall")
    .map((it) => ({
      tool: toolMap.get(it.name),
      toolCall: it,
      requestPermission: context.host?.requestPermission,
    }))
  const toolResults = await executeAgentTools(executions, emit, signal)

  for (const message of toolResults) {
    await emit({ type: "message_start", role: "tool" })
    await emit({ type: "message_end", message })
  }

  await emit({ type: "turn_end", assistantMessage, toolResults })
  return { assistantMessage, toolResults }
}

async function executeAgentTools(
  executions: ToolExecution[],
  emit: LoopEventEmitter,
  signal?: AbortSignal,
): Promise<ToolResult[]> {
  const isSequential = executions.some((it) => it.tool?.executeMode === "sequential")
  const results: ToolResult[] = []
  if (isSequential) {
    for (const execution of executions) {
      results.push(await executeSingleTool(execution, emit, signal))
    }
  } else {
    const tasks = executions.map(async (execution) => executeSingleTool(execution, emit, signal))
    results.push(...(await Promise.all(tasks)))
  }
  return results
}

async function executeSingleTool(
  execution: ToolExecution,
  emit: LoopEventEmitter,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const { tool, toolCall, requestPermission } = execution
  if (signal?.aborted) {
    return {
      toolCallId: toolCall.id,
      role: "tool",
      content: "Tool execution cancelled.",
      isError: true,
    }
  }
  await emit({ type: "tool_execute_start", toolCall })
  let toolResult: ToolResult
  let data: unknown
  try {
    signal?.throwIfAborted()
    if (!tool) {
      throw new Error(`No such tool ${toolCall.name} was found.`)
    }
    // validate arguments
    const args: unknown = structuredClone(toolCall.arguments)
    Value.Assert(tool.parameters, args)

    // request permission
    if (requestPermission) {
      const permission = await requestPermission(structuredClone(toolCall), signal)
      signal?.throwIfAborted()
      if (permission !== "allow") {
        throw new Error(`Permission denied for tool ${toolCall.name}.`)
      }
    }
    const result = await tool.execute(args, {
      signal,
      onUpdate: async (progress) => await emit({ type: "tool_execute_update", toolCall, progress }),
    })
    data = result.data
    toolResult = {
      toolCallId: toolCall.id,
      role: "tool" as const,
      content: result.content,
      ...(result.isError !== undefined && { isError: result.isError }),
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
  await emit({ type: "tool_execute_end", toolCall, toolResult, ...(data !== undefined && { data }) })
  return toolResult
}
