import assert from "node:assert/strict";
import { test } from "node:test";
import { Type } from "@sinclair/typebox";
import { stream } from "../src/index.ts";
import type { Context, Model, StreamEvent } from "../src/index.ts";

const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
const model: Model = {
  id: "deepseek-flash",
  provider: "deepseek",
  api: "openai-completions",
  baseUrl: "https://api.deepseek.com",
};
const integrationOptions = {
  skip: apiKey ? false : "未设置 DEEPSEEK_API_KEY",
  timeout: 60_000,
};

async function readStream(context: Context) {
  const events: StreamEvent[] = [];
  for await (const event of stream(model, context, { apiKey })) {
    if (event.type === "error") {
      throw event.error;
    }
    events.push(event);
  }

  assert.equal(events[0]?.type, "start");
  const done = events.at(-1);
  assert.ok(done?.type === "done", "流应以 done 事件结束");
  assert.equal(done.message.role, "assistant");
  assert.ok(done.message.id);
  return { events, message: done.message };
}

test("DeepSeek 文本流会将增量合并到最终消息", integrationOptions, async () => {
  const { events, message } = await readStream({
    systemPrompt: "Help the user with concise replies.",
    messages: [
      { id: "text", role: "user", content: "Reply with the word NELVO." },
    ],
    tools: [],
  });

  const blockEvents = events.filter(
    (event) =>
      event.type === "text_start" ||
      event.type === "text_delta" ||
      event.type === "text_end",
  );
  assert.equal(blockEvents[0]?.type, "text_start");
  const end = blockEvents.at(-1);
  assert.ok(end?.type === "text_end");
  const deltas = blockEvents.slice(1, -1).map((event) => {
    assert.ok(event.type === "text_delta");
    assert.equal(event.contentIndex, end.contentIndex);
    return event.delta;
  });
  assert.equal(blockEvents[0]?.contentIndex, end.contentIndex);
  assert.match(end.content, /\bNELVO\b/i);
  assert.equal(deltas.join(""), end.content);
  assert.deepEqual(message.content, [{ type: "text", text: end.content }]);
});

test(
  "DeepSeek 工具调用流会组装函数名、ID 和 JSON 参数",
  integrationOptions,
  async () => {
    const { events, message } = await readStream({
      systemPrompt: "",
      messages: [
        {
          id: "tool",
          role: "user",
          content:
            "Call lookup_order exactly once for order ID NELVO-42. The order details are only available through the tool.",
        },
      ],
      tools: [
        {
          name: "lookup_order",
          description: "Look up order details by an exact order ID.",
          parameters: Type.Object(
            { orderId: Type.String() },
            { additionalProperties: false },
          ),
        },
      ],
    });

    const blockEvents = events.filter(
      (event) =>
        event.type === "toolcall_start" ||
        event.type === "toolcall_delta" ||
        event.type === "toolcall_end",
    );
    assert.equal(blockEvents[0]?.type, "toolcall_start");
    const end = blockEvents.at(-1);
    assert.ok(end?.type === "toolcall_end");
    const deltas = blockEvents.slice(1, -1).map((event) => {
      assert.ok(event.type === "toolcall_delta");
      assert.equal(event.contentIndex, end.contentIndex);
      return event.delta;
    });
    assert.equal(blockEvents[0]?.contentIndex, end.contentIndex);
    const { toolCall } = end;
    assert.ok(toolCall.id);
    assert.equal(toolCall.name, "lookup_order");
    assert.deepEqual(toolCall.arguments, { orderId: "NELVO-42" });
    assert.ok(deltas.some((delta) => delta.id === toolCall.id));
    assert.ok(deltas.some((delta) => delta.name === toolCall.name));
    assert.deepEqual(
      JSON.parse(deltas.map((delta) => delta.argumentsPart ?? "").join("")),
      toolCall.arguments,
    );
    assert.deepEqual(
      message.content.filter((part) => part.type === "toolCall"),
      [{ type: "toolCall", ...toolCall }],
    );
    assert.deepEqual(message.content[end.contentIndex], {
      type: "toolCall",
      ...toolCall,
    });
  },
);
