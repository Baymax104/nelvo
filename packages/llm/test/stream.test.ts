import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { Type } from "@sinclair/typebox";
import { stream } from "../src/index.ts";
import type { Context, StreamEvent, StreamOptions } from "../src/index.ts";

for (const api of ["openai-completions", "openai-responses"] as const) {
  test(`${api} 取消后断开未完成的响应流`, { timeout: 5000 }, async (t) => {
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const closed = new Promise<boolean>((resolve) => {
      server.once("request", (_, res) =>
        res.once("close", () => resolve(res.writableEnded)),
      );
    });
    const controller = new AbortController();
    const events = stream(
      {
        id: "test",
        provider: "test",
        api,
        baseUrl: `http://127.0.0.1:${address.port}`,
      },
      { systemPrompt: "", messages: [], tools: [] },
      { apiKey: "test", signal: controller.signal },
    );
    assert.equal((await events.next()).value?.type, "start");
    const pending = events.next();
    controller.abort();
    const [ended, next] = await Promise.all([closed, pending]);
    assert.equal(ended, false);
    assert.notEqual(next.value?.type, "done");
    await events.return(undefined);
  });
}

function chunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
) {
  return {
    id: "completion-test",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

test("缺失或空密钥在请求时抛出错误，环境变量不会补全密钥", async (t) => {
  const variableNames = ["OPTIONS_API_KEY", "OPENAI_API_KEY"];
  const previousValues = variableNames.map((name) => process.env[name]);
  t.after(() => {
    variableNames.forEach((name, index) => {
      const previous = previousValues[index];
      if (previous === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = previous;
      }
    });
  });
  for (const name of variableNames) {
    process.env[name] = "ignored-test-environment-key";
  }
  for (const options of [
    undefined,
    {},
    { apiKey: undefined },
    { apiKey: "" },
    { apiKey: "   " },
  ]) {
    const events = stream(
      {
        id: "test",
        provider: "test",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:1",
      },
      { systemPrompt: "", messages: [], tools: [] },
      options,
    );
    await assert.rejects(events.next(), /API key not found/);
  }
});

// 使用本地 SSE 服务，验证公开入口、SDK 请求和事件组装的完整路径。
async function collect(
  t: TestContext,
  chunks: ReturnType<typeof chunk>[],
  context: Context = {
    systemPrompt: "",
    messages: [{ id: "user", role: "user", content: "你好" }],
    tools: [],
  },
  options: StreamOptions = {},
) {
  let request: Record<string, unknown> | undefined;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/chat/completions");
      assert.equal(req.method, "POST");
      let body = "";
      for await (const part of req) {
        body += part.toString();
      }
      request = JSON.parse(body) as Record<string, unknown>;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const value of chunks) {
        res.write(`data: ${JSON.stringify(value)}\n\n`);
      }
      res.end("data: [DONE]\n\n");
    } catch {
      res.writeHead(400);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const events: StreamEvent[] = [];
  for await (const event of stream(
    {
      id: "test-model",
      provider: "test",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${address.port}`,
    },
    context,
    { apiKey: "local-test-key", ...options },
  )) {
    events.push(event);
  }
  assert.ok(request, "应当通过公开入口发起模型请求");
  return { events, request };
}

test("角色和空增量只产生一次 start，文本增量与最终消息一致", async (t) => {
  const { events } = await collect(t, [
    chunk({ role: "assistant", content: "" }),
    chunk({}),
    chunk({ content: "你" }),
    chunk({ content: "好" }),
    chunk({}, "stop"),
  ]);
  assert.deepEqual(events, [
    { type: "start" },
    { type: "text_start", contentIndex: 0 },
    { type: "text_delta", contentIndex: 0, delta: "你" },
    { type: "text_delta", contentIndex: 0, delta: "好" },
    { type: "text_end", contentIndex: 0, content: "你好" },
    {
      type: "done",
      message: {
        id: "completion-test",
        role: "assistant",
        content: [{ type: "text", text: "你好" }],
      },
    },
  ]);
});

test("公开入口正确转换历史、工具声明和生成选项", async (t) => {
  const parameters = Type.Object({ orderId: Type.String() });
  const { request } = await collect(
    t,
    [chunk({ content: "完成" }, "stop")],
    {
      systemPrompt: "帮助用户",
      messages: [
        { id: "user", role: "user", content: "查询订单" },
        {
          id: "assistant",
          role: "assistant",
          content: [
            { type: "text", text: "查询" },
            { type: "text", text: "中" },
            {
              type: "toolCall",
              id: "call-1",
              name: "lookup",
              arguments: { orderId: "42" },
            },
          ],
          providerData: {
            api: "openai-responses",
            source: {
              id: "old-model",
              provider: "openai",
              baseUrl: "https://example.invalid/v1",
            },
            items: [
              {
                type: "reasoning",
                id: "rs_old",
                summary: [],
                encrypted_content: "不应发送给 Completions",
              },
            ],
          },
        },
        { role: "tool", toolCallId: "call-1", content: "已发货" },
      ],
      tools: [{ name: "lookup", description: "查询订单", parameters }],
    },
    { thinkingLevel: "high" },
  );
  assert.equal(request.model, "test-model");
  assert.equal(request.stream, true);
  assert.equal(request.reasoning_effort, "high");
  assert.equal(Object.hasOwn(request, "temperature"), false);
  assert.equal(Object.hasOwn(request, "max_completion_tokens"), false);
  assert.equal(Object.hasOwn(request, "max_tokens"), false);
  assert.deepEqual(request.messages, [
    { role: "system", content: "帮助用户" },
    { role: "user", content: "查询订单" },
    {
      role: "assistant",
      content: "查询中",
      tool_calls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "lookup", arguments: '{"orderId":"42"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call-1", content: "已发货" },
  ]);
  assert.deepEqual(request.tools, [
    {
      type: "function",
      function: {
        name: "lookup",
        description: "查询订单",
        parameters: JSON.parse(JSON.stringify(parameters)),
      },
    },
  ]);
});

test("交错的多个工具调用按 index 分别组装 JSON 参数", async (t) => {
  const { events } = await collect(t, [
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "call-a",
          function: { name: "lookup", arguments: '{"id":' },
        },
        {
          index: 1,
          id: "call-b",
          function: { name: "lookup", arguments: '{"id":' },
        },
      ],
    }),
    chunk({ tool_calls: [{ index: 1, function: { arguments: "2}" } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: "1}" } }] }),
    chunk({}, "tool_calls"),
  ]);
  const toolCalls = [
    { id: "call-a", name: "lookup", arguments: { id: 1 } },
    { id: "call-b", name: "lookup", arguments: { id: 2 } },
  ];
  assert.deepEqual(
    events.filter((event) => event.type === "toolcall_start"),
    [
      { type: "toolcall_start", contentIndex: 0 },
      { type: "toolcall_start", contentIndex: 1 },
    ],
  );
  assert.deepEqual(
    events.filter((event) => event.type === "toolcall_end"),
    toolCalls.map((toolCall, contentIndex) => ({
      type: "toolcall_end",
      contentIndex,
      toolCall,
    })),
  );
  const done = events.at(-1);
  assert.ok(done?.type === "done");
  assert.deepEqual(
    done.message.content,
    toolCalls.map((call) => ({ type: "toolCall", ...call })),
  );
});

for (const argumentsPart of ["{", "null", "[]"]) {
  test(`工具参数 ${argumentsPart} 无效时发出 error，终止成功结果`, async (t) => {
    const { events } = await collect(t, [
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: "call",
              function: { name: "lookup", arguments: argumentsPart },
            },
          ],
        },
        "tool_calls",
      ),
    ]);
    assert.equal(events.at(-1)?.type, "error");
    assert.equal(
      events.some(
        (event) => event.type === "done" || event.type === "toolcall_end",
      ),
      false,
    );
  });
}

for (const finishReason of [null, "length", "content_filter"]) {
  test(`结束原因 ${finishReason ?? "缺失"} 作为失败处理`, async (t) => {
    const { events } = await collect(t, [
      chunk({ content: "部分回复" }, finishReason),
    ]);
    const last = events.at(-1);
    assert.ok(last?.type === "error");
    assert.match(
      last.error.message,
      finishReason === null ? /Stream not finished/ : /Stream denied/,
    );
    assert.equal(
      events.some((event) => event.type === "done"),
      false,
    );
  });
}
