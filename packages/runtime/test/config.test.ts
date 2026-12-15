import { createAgent, loadConfig } from "@nelvo/runtime";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("首次加载创建配置目录和模板，后续读取用户配置", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, ".nelvo", "config.toml");

  const defaults = { model: { id: "gpt-4o", provider: "openai", apiKey: "" } };
  assert.deepEqual(await loadConfig(file), defaults);
  assert.equal((await loadConfig(file)).model.id, defaults.model.id);

  const saved =
    '[model]\nid = "custom-model"\nprovider = "zhipu-coding"\nthinkingLevel = "high"\n[runtime]\nmaxTurns = 2\n';
  await writeFile(file, saved);
  const config = await loadConfig(file);
  assert.equal(config.model.id, "custom-model");
  assert.equal(config.model.provider, "zhipu-coding");
  assert.equal(config.model.thinkingLevel, "high");
  assert.equal(config.runtime?.maxTurns, 2);
  assert.equal(await readFile(file, "utf8"), saved);
});

test("已有配置无效时报告错误并保留文件", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "config.toml");
  const model = '[model]\nid = "custom-model"\nprovider = "zhipu-coding"\n';
  for (const invalid of [
    '[model]\nid = "custom-model"\n',
    `${model}[runtime]\ntemperature = 0`,
    `${model}[runtime]\nmaxTokens = 64`,
  ]) {
    await writeFile(file, invalid);
    await assert.rejects(loadConfig(file), /Failed to parse or validate TOML/);
    assert.equal(await readFile(file, "utf8"), invalid);
  }
});

test("拒绝不支持的思考档位并保留原配置", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "config.toml");
  const invalid =
    '[model]\nid = "custom-model"\nprovider = "deepseek"\nthinkingLevel = "ultra"\n';
  await writeFile(file, invalid);
  await assert.rejects(loadConfig(file), /model\.thinkingLevel/);
  assert.equal(await readFile(file, "utf8"), invalid);
});

test("模型请求省略空思考档位，并原样发送合法档位", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "config.toml");
  const model =
    '[model]\nid = "custom-model"\nprovider = "deepseek"\napiKey = "test-key"\n';
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async (_url: RequestInfo | URL, _init?: RequestInit) => {
      const chunk = {
        id: "test-reply",
        choices: [
          { index: 0, finish_reason: "stop", delta: { content: "OK" } },
        ],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
        {
          headers: { "content-type": "text/event-stream" },
        },
      );
    },
  );

  for (const level of [
    undefined,
    "",
    "   ",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ] as const) {
    const setting =
      level === undefined ? "" : `thinkingLevel = ${JSON.stringify(level)}\n`;
    await writeFile(file, model + setting);
    const config = await loadConfig(file);
    assert.equal(config.model.thinkingLevel, level?.trim() || undefined);
    const agent = await createAgent(root, root, config);
    await agent.prompt("测试思考档位");

    assert.equal(fetchMock.mock.callCount(), 1);
    const request = JSON.parse(
      String(fetchMock.mock.calls[0]!.arguments[1]?.body),
    );
    if (level?.trim()) {
      assert.equal(request.reasoning_effort, level);
    } else {
      assert.equal(Object.hasOwn(request, "reasoning_effort"), false);
    }
    fetchMock.mock.resetCalls();
  }
});

test("createAgent 注入的 Host 可以拒绝写入，修改授权参数不影响模型历史", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-permission-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const args = { path: "example.txt", content: "原文" };
  await writeFile(join(root, args.path), "未修改");
  const requests: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(init?.body));
      const first = requests.length === 1;
      const delta = first
        ? {
            tool_calls: [
              {
                index: 0,
                id: "call-1",
                type: "function",
                function: { name: "write", arguments: JSON.stringify(args) },
              },
            ],
          }
        : { content: "结束" };
      const chunk = {
        id: "reply",
        choices: [
          { index: 0, delta, finish_reason: first ? "tool_calls" : "stop" },
        ],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  const checked: string[] = [];
  const agent = await createAgent(
    root,
    root,
    { model: { id: "custom-model", provider: "deepseek", apiKey: "test" } },
    {
      requestPermission: async (call) => {
        checked.push(call.id);
        call.arguments.content = "被宿主修改";
        return "reject";
      },
    },
  );
  assert.equal((await agent.prompt("写入")).finishReason, "completed");
  assert.deepEqual(checked, ["call-1"]);
  assert.equal(await readFile(join(root, args.path), "utf8"), "未修改");
  assert.equal(requests.length, 2);
  const messages = JSON.parse(requests[1]!).messages;
  assert.deepEqual(
    JSON.parse(messages.at(-2).tool_calls[0].function.arguments),
    args,
  );
});

test("取消 write 和 edit 时保留原文件，后续调用仍可写入", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nelvo-write-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agent = await createAgent(root, join(root, "config"), {
    model: { id: "test-model", provider: "openai" },
  });
  const write = agent.config.tools.find((tool) => tool.name === "write");
  const edit = agent.config.tools.find((tool) => tool.name === "edit");
  assert.ok(write && edit);
  const context = { onUpdate: async () => {} };
  const cancelled = { ...context, signal: AbortSignal.abort() };
  const path = "nested/file.txt";
  const file = join(root, path);
  const args = { path, content: "原始内容" };
  await assert.rejects(write.execute(args, cancelled), { name: "AbortError" });
  await assert.rejects(readFile(join(root, "nested")), { code: "ENOENT" });
  await write.execute(args, context);
  await assert.rejects(write.execute({ path, content: "覆盖" }, cancelled), {
    name: "AbortError",
  });
  assert.equal(await readFile(file, "utf8"), args.content);
  const change = { path, oldText: "原始", newText: "修改" };
  await assert.rejects(edit.execute(change, cancelled), { name: "AbortError" });
  assert.equal(await readFile(file, "utf8"), args.content);
  await edit.execute(change, context);
  assert.equal(await readFile(file, "utf8"), "修改内容");
});

test("Runtime 装配内置工具，并将项目指令和已发现的 skills 提供给 Agent", async (t) => {
  const workDir = await mkdtemp(join(tmpdir(), "nelvo-setup-"));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const configDir = join(workDir, "config");
  const skillDir = join(workDir, ".nelvo", "skills", "setup-test-skill");
  await mkdir(skillDir, { recursive: true });
  await Promise.all([
    writeFile(join(workDir, "AGENTS.md"), "项目测试指令"),
    writeFile(join(workDir, "fixture.txt"), "工作目录中的测试内容"),
    writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: setup-test-skill\ndescription: 装配测试\n---\n测试技能正文",
    ),
  ]);

  const agent = await createAgent(workDir, configDir, {
    model: { id: "test-model", provider: "openai" },
  });
  const { systemPrompt, tools } = agent.config;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["read", "write", "edit", "load-skill"],
  );
  assert.match(systemPrompt, /项目测试指令/);
  assert.match(systemPrompt, /<name>setup-test-skill<\/name>/);

  const read = tools.find((tool) => tool.name === "read");
  const loadSkill = tools.find((tool) => tool.name === "load-skill");
  assert.ok(read && loadSkill);
  const context = { onUpdate: async () => {} };
  const cancelled = { ...context, signal: AbortSignal.abort() };
  await assert.rejects(read.execute({ path: "fixture.txt" }, cancelled), {
    name: "AbortError",
  });
  await assert.rejects(
    loadSkill.execute({ name: "setup-test-skill" }, cancelled),
    { name: "AbortError" },
  );
  assert.equal(
    (await read.execute({ path: "fixture.txt" }, context)).content,
    "工作目录中的测试内容",
  );
  assert.match(
    (await loadSkill.execute({ name: "setup-test-skill" }, context)).content,
    /测试技能正文/,
  );
});
