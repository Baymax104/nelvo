import { AgentRuntime, loadConfig, type RuntimeRun, type RuntimeRunEvent } from "@nelvo/runtime"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setImmediate as nextTurn } from "node:timers/promises"
import { Subject } from "rxjs"
import { AcpHost } from "../src/host.ts"
import { AcpRun } from "../src/run.ts"

const prompt = [{ type: "text" as const, text: "甲" }, { type: "text" as const, text: "乙" }]

async function setup(t: TestContext, notify: () => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), "nelvo-run-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const host = new AcpHost({
    notify,
    async request(): Promise<never> {
      throw new Error("Unexpected request")
    },
  }, "session")
  const config = await loadConfig(join(cwd, "config.toml"))
  const runtime = await AgentRuntime.create(cwd, cwd, config, host)
  t.after(() => runtime.dispose())
  return { runtime, host }
}

test("运行结束释放订阅，旧 Run 的取消不影响下一次执行", async (t) => {
  const { runtime, host } = await setup(t, async () => {})
  const streams: Subject<RuntimeRunEvent>[] = []
  const cancelled: string[] = []
  t.mock.method(runtime, "createRun", (text: string): RuntimeRun => {
    assert.equal(text, "甲\n乙")
    const events = new Subject<RuntimeRunEvent>()
    streams.push(events)
    return {
      id: String(streams.length),
      events$: events.asObservable(),
      cancel() {
        cancelled.push(this.id)
      },
      async start() {
        assert.ok(events.observed)
        await Promise.resolve()
        events.complete()
        return { finishReason: "maxTurns" }
      },
    }
  })
  const first = AcpRun.start(runtime, host, prompt)
  assert.deepEqual(await first.result, { stopReason: "max_turn_requests" })
  assert.equal(streams[0]?.observed, false)
  const second = AcpRun.start(runtime, host, prompt)
  assert.ok(streams[1]?.observed)
  first.cancel()
  assert.ok(!cancelled.includes("2"))
  second.cancel()
  assert.equal(cancelled.at(-1), "2")
  assert.deepEqual(await second.result, { stopReason: "cancelled" })
})

test("Runtime 已关闭时保留启动失败的原始错误", async (t) => {
  const { runtime, host } = await setup(t, async () => {})
  await runtime.dispose()
  await assert.rejects(AcpRun.start(runtime, host, prompt).result, /disposed/i)
})

function pendingNotification() {
  let resolve!: () => void
  let reject!: (cause: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function startWithNotifications(
  t: TestContext,
  start: (emit: (delta: string) => void, events: Subject<RuntimeRunEvent>) => ReturnType<RuntimeRun["start"]>,
) {
  const notifications: ReturnType<typeof pendingNotification>[] = []
  const { runtime, host } = await setup(t, () => {
    const notification = pendingNotification()
    notifications.push(notification)
    return notification.promise
  })
  const events = new Subject<RuntimeRunEvent>()
  const cancel = t.mock.fn()
  const emit = (delta: string) => events.next({
    type: "message_update", runId: "run", event: { type: "text_delta", contentIndex: 0, delta },
  })
  t.mock.method(runtime, "createRun", (): RuntimeRun => ({
    id: "run",
    events$: events.asObservable(),
    cancel,
    start: () => start(emit, events),
  }))
  const run = AcpRun.start(runtime, host, prompt)
  t.after(() => {
    events.complete()
    for (const notification of notifications) notification.resolve()
  })
  return { run, notifications, events, cancel }
}

test("Runtime 已完成时取消，仍等待在途通知并返回 cancelled", { timeout: 5000 }, async (t) => {
  const { run, notifications, events } = await startWithNotifications(t, async (emit, stream) => {
    emit("甲")
    stream.complete()
    return { finishReason: "completed" }
  })
  await nextTurn()
  assert.equal(events.observed, false)
  run.cancel()
  await nextTurn()
  assert.equal(await Promise.race([run.result, "pending"]), "pending")
  notifications[0]!.resolve()
  assert.deepEqual(await run.result, { stopReason: "cancelled" })
})

test("通知收尾期间取消不会掩盖 Runtime 错误", { timeout: 5000 }, async (t) => {
  const error = new Error("执行失败")
  const { run, notifications } = await startWithNotifications(t, async (emit, stream) => {
    emit("甲")
    stream.complete()
    return { finishReason: "error", error }
  })
  await nextTurn()
  run.cancel()
  notifications[0]!.resolve()
  await assert.rejects(run.result, (cause) => cause === error)
})

test("事件流异常时取消执行，等待在途通知并保留事件流错误", { timeout: 5000 }, async (t) => {
  const error = new Error("事件流中断")
  const { run, notifications, events, cancel } = await startWithNotifications(t, async (emit, stream) => {
    emit("甲")
    stream.error(error)
    return { finishReason: "cancelled" }
  })
  const checked = assert.rejects(run.result, (cause) => cause === error)
  await nextTurn()
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(events.observed, false)
  assert.equal(await Promise.race([checked, "pending"]), "pending")
  notifications[0]!.reject(new Error("后续通知失败"))
  await checked
  assert.equal(cancel.mock.callCount(), 1)
})

test("并发通知失败只取消一次，停止新通知并等待在途通知后报告首次错误", { timeout: 5000 }, async (t) => {
  const cause = new Error("第二条通知最先失败")
  const { run, notifications, events, cancel } = await startWithNotifications(t, async (emit, stream) => {
    emit("甲")
    emit("乙")
    emit("丙")
    await nextTurn()
    emit("取消期间的增量")
    stream.complete()
    return { finishReason: "cancelled" }
  })
  const checked = assert.rejects(run.result, { message: "Failed to send session updates.", cause })
  assert.equal(notifications.length, 3)
  notifications[1]!.reject(cause)
  notifications[0]!.reject(new Error("第一条通知随后失败"))
  await nextTurn()
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(notifications.length, 3)
  assert.equal(events.observed, false)
  assert.equal(await Promise.race([checked, "pending"]), "pending")
  notifications[2]!.resolve()
  await checked
})
