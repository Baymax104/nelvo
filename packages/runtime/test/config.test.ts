import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, setupAgent } from "@nelvo/runtime";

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
    const agent = await setupAgent(root, root, config);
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

  const agent = await setupAgent(workDir, configDir, {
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
  assert.equal(
    (await read.execute({ path: "fixture.txt" }, context)).content,
    "工作目录中的测试内容",
  );
  assert.match(
    (await loadSkill.execute({ name: "setup-test-skill" }, context)).content,
    /测试技能正文/,
  );
});
