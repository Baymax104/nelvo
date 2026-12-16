import assert from "node:assert/strict"
import { test } from "node:test"
import { AcpHost } from "../src/host.ts"

const tool = { id: "call-1", name: "write", arguments: { path: "a.txt", content: "正文" } }

for (const choice of ["allow_once", "reject_once", "unknown", null]) {
  test(`权限选择 ${choice ?? "cancelled"} 仅显式允许时放行`, async () => {
    const signal = new AbortController().signal
    const host = new AcpHost(
      {
        async notify() {},
        async request(method, params, options) {
          assert.equal(method, "session/request_permission")
          assert.equal(params.sessionId, "session-1")
          assert.equal(params.toolCall.toolCallId, tool.id)
          assert.deepEqual(params.toolCall.rawInput, tool.arguments)
          assert.equal(options?.cancellationSignal, signal)
          assert.equal(options?.stopWaitingOnCancel, true)
          assert.deepEqual(
            params.options.map((o) => [o.optionId, o.kind]),
            [
              ["allow_once", "allow_once"],
              ["reject_once", "reject_once"],
            ],
          )
          return { outcome: choice === null ? { outcome: "cancelled" } : { outcome: "selected", optionId: choice } }
        },
      },
      "session-1",
    )
    const { requestPermission } = host
    assert.equal(await requestPermission(tool, signal), choice === "allow_once" ? "allow" : "reject")
  })
}

test("权限请求通信失败时向调用方传递错误", async () => {
  const host = new AcpHost(
    {
      async notify() {},
      async request() {
        throw new Error("offline")
      },
    },
    "session-1",
  )
  await assert.rejects(host.requestPermission(tool), /offline/)
})
