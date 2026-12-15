import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { AcpSession } from "../src/session.ts"

let session: AcpSession
let root: string

before(async () => {
  root = await mkdtemp(join(tmpdir(), "nelvo-update-"))
  session = await AcpSession.create(root, root)
})

after(async () => {
  await session?.dispose()
  if (root) await rm(root, { recursive: true, force: true })
})

const runId = "run-1"
const toolCall = { id: "call-1", name: "write", arguments: { path: "a.txt", content: "正文" } }
const toolResult = { role: "tool" as const, toolCallId: toolCall.id, content: "写入成功" }

test("只发送文本增量，避免结束事件重复输出全文", () => {
  const base = { type: "message_update" as const, runId }
  assert.deepEqual(session.toSessionUpdate({ ...base, event: { type: "text_delta", contentIndex: 0, delta: "你好" } }), {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "你好" },
  })
  assert.equal(session.toSessionUpdate({ ...base, event: { type: "text_end", contentIndex: 0, content: "你好" } }), undefined)
  assert.equal(session.toSessionUpdate({ type: "run_start", runId }), undefined)
})

test("工具开始和完成使用同一个调用 ID，新文件保留 null", () => {
  const path = "/project/a.txt"
  const info = { title: "Write a.txt", kind: "edit" as const, locations: [{ path }] }
  assert.deepEqual(session.toSessionUpdate({ type: "tool_execute_start", runId, toolCall, info }), {
    sessionUpdate: "tool_call",
    toolCallId: toolCall.id,
    ...info,
    status: "pending",
    rawInput: toolCall.arguments,
  })
  const diff = { path, oldText: null, newText: "正文" }
  const update = session.toSessionUpdate({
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
  assert.deepEqual(session.toSessionUpdate({ type: "tool_execute_end", runId, toolCall, toolResult: failed }), {
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall.id,
    status: "failed",
    rawOutput: failed.content,
    content: [{ type: "content", content: { type: "text", text: failed.content } }],
  })
})
