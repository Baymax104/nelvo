import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { initSystemPrompt } from "../src/system-prompt.ts"
import { createTools } from "../src/index.ts"
import { listDirectories } from "../src/utils/file.ts"
import { loadSkills } from "../src/skills.ts"

async function fixture(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), "nelvo-prompt-"))
    t.after(() => rm(root, {recursive: true, force: true}))
    const work = join(root, "project")
    const config = join(root, "config")
    const shared = join(root, ".agents", "skills")
    await mkdir(work)
    await mkdir(config)
    return {root, work, config, shared}
}

async function skill(directory: string, metadata: string, body = "PRIVATE_SKILL_BODY") {
    await mkdir(directory, {recursive: true})
    await writeFile(join(directory, "SKILL.md"), `---\n${metadata}\n---\n${body}`)
}

async function promptFor(workDir: string, configDir: string, shared: string) {
    const skills = await loadSkills(workDir, configDir, shared)
    const context = {workDir, configDir, skills}
    return initSystemPrompt(context, createTools(context))
}

test("system 按区块组装工具、全局和项目指令，路径与正文进行 XML 转义", async t => {
    const {work, config, shared} = await fixture(t)
    await writeFile(join(config, "AGENTS.md"), "GLOBAL_RULE")
    await writeFile(join(work, "AGENTS.md"), "\uFEFFPROJECT_RULE <tag> & more")
    const prompt = await promptFor(work, config, shared)
    assert.match(prompt, /^You are Nelvo/)
    assert.match(prompt, /<tools>[\s\S]*name="read"/)
    assert.match(prompt, /<rules>/)
    assert.match(prompt, /<project_context>/)
    assert.ok(prompt.indexOf("GLOBAL_RULE") < prompt.indexOf("PROJECT_RULE"))
    assert.match(prompt, /PROJECT_RULE &lt;tag&gt; &amp; more/)
    assert.ok(prompt.endsWith(`<cwd>\n${work}\n</cwd>`))
    assert.doesNotMatch(prompt, /<available_skills>/)
})

test("三个 skill 来源、项目同名优先、嵌套扫描、禁用标记和元信息按需注入", async t => {
    const {work, config, shared} = await fixture(t)
    await skill(join(work, ".nelvo", "skills", "review"), "name: review\ndescription: Project review")
    await skill(join(config, "skills", "review"), "name: review\ndescription: Global review")
    await skill(join(shared, "review"), "name: review\ndescription: Shared review")
    await skill(join(config, "skills", "global"), "name: global\ndescription: Global helper")
    await skill(join(shared, "group", "shared"), "name: shared\ndescription: >-\n  Shared helper\n  for tests")
    await skill(join(shared, "hidden"), "name: hidden\ndescription: Hidden helper\ndisable-model-invocation: true")
    await skill(join(shared, "missing-description"), "name: missing-description")
    const prompt = await promptFor(work, config, shared)
    assert.equal(prompt.match(/<name>review<\/name>/g)?.length, 1)
    assert.match(prompt, /Project review/)
    assert.doesNotMatch(prompt, /Global review|Shared review|Hidden helper|PRIVATE_SKILL_BODY/)
    assert.match(prompt, /Global helper/)
    assert.match(prompt, /Shared helper for tests/)
    assert.ok(prompt.includes(join(shared, "group", "shared", "SKILL.md")))
    assert.match(prompt, /call load-skill with its name/)
})

test("目录缺失、同一指令文件与符号链接循环可以处理", async t => {
    const {work} = await fixture(t)
    await writeFile(join(work, "AGENTS.md"), "ONCE")
    const skills = join(work, "skills")
    await mkdir(skills)
    await symlink(skills, join(skills, "loop"), process.platform === "win32" ? "junction" : "dir")
    const prompt = await promptFor(work, work, skills)
    assert.equal(prompt.match(/ONCE/g)?.length, 1)
    assert.doesNotMatch(prompt, /<available_skills>/)
})

test("共享 skill 目录中的悬空链接被跳过，有效 skill 继续进入提示词", async t => {
    const {root, work, config, shared} = await fixture(t)
    const valid = join(shared, "valid")
    await skill(valid, "name: valid\ndescription: Valid skill remains available")
    const linkType = process.platform === "win32" ? "junction" : "dir"
    const linked = join(shared, "linked")
    await symlink(valid, linked, linkType)
    await symlink(join(root, "missing-target"), join(shared, "broken"), linkType)
    assert.deepEqual(await listDirectories(shared), [linked, valid])
    const prompt = await promptFor(work, config, shared)
    assert.match(prompt, /Valid skill remains available/)
    assert.equal(prompt.match(/<name>valid<\/name>/g)?.length, 1)
    assert.doesNotMatch(prompt, /broken|missing-target/)
})
