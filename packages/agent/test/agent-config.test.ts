import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentConfigBuilder } from "../src/agent-config.ts";
import type { AgentConfig } from "../src/types.ts";
import { deferred } from "../test-support/model-server.ts";

test("Builder 延迟应用配置，复制输入并按字段合并 options", async () => {
  const updates: Partial<AgentConfig>[] = [];
  const model: AgentConfig["model"] = {
    id: "test",
    provider: "test",
    api: "openai-completions",
    baseUrl: "http://localhost",
  };
  const tools: AgentConfig["tools"] = [];
  const options: AgentConfig["options"] = { thinkingLevel: "low", maxTurns: 2 };
  const builder = new AgentConfigBuilder((update) => {
    updates.push(update);
  });
  builder
    .setModel(model)
    .setSystemPrompt("提示词")
    .setTools(tools)
    .setOptions(options)
    .setApiKey("test-key")
    .setOptions({ thinkingLevel: "high" })
    .setMaxTurns(3);
  model.id = "changed";
  options.maxTurns = 99;
  assert.equal(updates.length, 0);
  await builder.apply();
  assert.deepEqual(updates, [
    {
      model: { ...model, id: "test" },
      systemPrompt: "提示词",
      tools: [],
      options: { apiKey: "test-key", thinkingLevel: "high", maxTurns: 3 },
    },
  ]);
  assert.notEqual(updates[0]?.model, model);
  assert.notEqual(updates[0]?.tools, tools);
  assert.throws(
    () => builder.setSystemPrompt("再次修改"),
    /already been applied/,
  );
  await assert.rejects(builder.apply(), /already been applied/);
});

test("Builder 应用期间拒绝编辑和重复应用", async () => {
  const gate = deferred();
  const builder = new AgentConfigBuilder(() => gate.promise);
  const applying = builder.apply();
  try {
    assert.throws(() => builder.setMaxTurns(2), /applying/);
    await assert.rejects(builder.apply(), /applying/);
  } finally {
    gate.resolve();
  }
  await applying;
});

test("Builder 应用失败后允许修改和重试", async () => {
  let attempts = 0;
  let applied: Partial<AgentConfig> | undefined;
  const builder = new AgentConfigBuilder((update) => {
    if (attempts++ === 0) {
      throw new Error("应用失败");
    }
    applied = update;
  }).setMaxTurns(1);
  await assert.rejects(builder.apply(), /应用失败/);
  builder.setMaxTurns(2);
  await builder.apply();
  assert.deepEqual(applied, { options: { maxTurns: 2 } });
});
