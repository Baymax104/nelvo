import { AgentRuntime, loadConfig, type RuntimeRun, type RuntimeRunEvent } from "@nelvo/runtime"
import { Subject } from "rxjs"
import type { SessionUpdate, SessionNotification } from "@agentclientprotocol/sdk"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, mock, test } from "node:test"
import { AcpHost } from "../src/host.ts"
import { AcpRun } from "../src/run.ts"

let runtime: AgentRuntime
let run: AcpRun
let finish!: () => void
let root: string

const events = new Subject<RuntimeRunEvent>()
const updates: SessionUpdate[] = []

function emit(event: RuntimeRunEvent) {
  events.next(event)
  return updates.shift()
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "nelvo-update-"))
  const host = new AcpHost({
    async request(): Promise<never> {
      throw new Error("Unexpected request")
    },
    async notify(_method: string, params: unknown) {
      updates.push((params as SessionNotification).update)
    },
  }, "session")
  runtime = await AgentRuntime.create(root, root, await loadConfig(join(root, "config.toml")), host)
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  mock.method(runtime, "createRun", (): RuntimeRun => ({
    id: runId,
    events$: events.asObservable(),
    cancel: finish,
    async start() {
      await pending
      events.complete()
      return { finishReason: "completed" }
    },
  }))
  run = AcpRun.start(runtime, host, [{ type: "text", text: "开始" }])
})

after(async () => {
  finish()
  await run.result
  await runtime.dispose()
  if (root) await rm(root, { recursive: true, force: true })
})

const runId = "run-1"
const toolCall = { id: "call-1", name: "write", arguments: { path: "a.txt", content: "正文" } }
const toolResult = { role: "tool" as const, toolCallId: toolCall.id, content: "写入成功" }

test("只发送文本增量，避免结束事件重复输出全文", () => {
  const base = { type: "message_update" as const, runId }
  assert.deepEqual(emit({ ...base, event: { type: "text_delta", contentIndex: 0, delta: "你好" } }), {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "你好" },
  })
  assert.equal(emit({ ...base, event: { type: "text_end", contentIndex: 0, content: "你好" } }), undefined)
  assert.equal(emit({ type: "run_start", runId }), undefined)
})

test("工具开始和完成使用同一个调用 ID，新文件保留 null", () => {
  const path = "/project/a.txt"
  const info = { title: "Write a.txt", kind: "edit" as const, locations: [{ path }] }
  assert.deepEqual(emit({ type: "tool_execute_start", runId, toolCall, info }), {
    sessionUpdate: "tool_call",
    toolCallId: toolCall.id,
    ...info,
    status: "pending",
    rawInput: toolCall.arguments,
  })
  const diff = { path, oldText: null, newText: "正文" }
  const update = emit({
    type: "tool_execute_end",
    runId,
    toolCall,
    toolResult,
    data: { type: "file", changes: { addedLines: 1, removedLines: 0 }, diff },
  })
  assert.deepEqual(update, {
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall.id,
    status: "completed",
    rawOutput: toolResult.content,
    content: [{ type: "diff", ...diff }],
  })
})

test("工具失败时将错误作为可展示的文本发送", () => {
  const failed = { ...toolResult, isError: true, content: "拒绝执行" }
  assert.deepEqual(emit({ type: "tool_execute_end", runId, toolCall, toolResult: failed }), {
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall.id,
    status: "failed",
    rawOutput: failed.content,
    content: [{ type: "content", content: { type: "text", text: failed.content } }],
  })
})
