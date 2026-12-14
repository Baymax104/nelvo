import assert from "node:assert/strict";
import { test } from "node:test";
import { EventBus } from "../src/utils/event-bus.ts";

test("EventBus 按订阅顺序等待异步监听器，并隔离同步与异步异常", async () => {
  const bus = new EventBus<number>();
  const received: string[] = [];
  bus.subscribe(async (event) => {
    await Promise.resolve();
    received.push(`first:${event}`);
  });
  bus.subscribe(() => {
    throw new Error("同步异常");
  });
  bus.subscribe(async () => {
    throw new Error("异步异常");
  });
  bus.subscribe((event) => {
    received.push(`last:${event}`);
  });
  await bus.emit(42);
  assert.deepEqual(received, ["first:42", "last:42"]);
});

test("EventBus 对同一监听器去重，取消订阅可重复调用", async () => {
  const bus = new EventBus<number>();
  const received: number[] = [];
  const listener = (event: number) => {
    received.push(event);
  };
  const unsubscribe = bus.subscribe(listener);
  bus.subscribe(listener);
  await bus.emit(1);
  unsubscribe();
  unsubscribe();
  await bus.emit(2);
  assert.deepEqual(received, [1]);
});

test("EventBus 分发期间的订阅变更从下一次 emit 生效", async () => {
  const bus = new EventBus<number>();
  const received: string[] = [];
  const late = (event: number) => {
    received.push(`late:${event}`);
  };
  let unsubscribe = () => {};
  bus.subscribe(() => {
    unsubscribe();
    bus.subscribe(late);
  });
  unsubscribe = bus.subscribe((event) => {
    received.push(`original:${event}`);
  });
  await bus.emit(1);
  await bus.emit(2);
  assert.deepEqual(received, ["original:1", "late:2"]);
});
