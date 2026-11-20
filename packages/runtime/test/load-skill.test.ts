import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import { createTools } from "../src/index.ts"
import { loadSkills } from "../src/skills.ts"
import { initSystemPrompt } from "../src/system-prompt.ts"

async function fixture(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), "nelvo-load-skill-"))
    t.after(() => rm(root, {recursive: true, force: true}))
    return {workDir: join(root, "project"), configDir: join(root, "config"), shared: join(root, "shared")}
}

async function writeSkill(path: string, description: string, body: string) {
    await mkdir(dirname(path), {recursive: true})
    const content = `---\nname: review\ndescription: ${description}\n---\n${body}`
    await writeFile(path, content)
    return content
}

test("load-skill 与提示词共享优先级，按名称返回完整正文和目录，未知名称及文件缺失时报错", async t => {
    const {workDir, configDir, shared} = await fixture(t)
    const path = join(workDir, ".nelvo", "skills", "review", "SKILL.md")
    const content = await writeSkill(path, "Project review", "Read references/checklist.md.\nFULL_BODY")
    await writeSkill(join(configDir, "skills", "review", "SKILL.md"), "Global review", "GLOBAL_BODY")
    await writeSkill(join(shared, "review", "SKILL.md"), "Shared review", "SHARED_BODY")
    const context = {workDir, configDir, skills: await loadSkills(workDir, configDir, shared)}
    const tools = createTools(context)
    const tool = tools.find(tool => tool.name === "load-skill")!
    assert.ok(tool)
    const prompt = await initSystemPrompt(context, tools)
    assert.match(prompt, /Project review/)
    assert.doesNotMatch(prompt, /FULL_BODY|GLOBAL_BODY|SHARED_BODY/)
    const result = await tool.execute({name: "review"}, {onUpdate: async () => {}})
    assert.ok(result.content.includes(content))
    assert.ok(result.content.includes(`Base directory: ${dirname(path)}`))
    await assert.rejects(tool.execute({name: "../review"}, {onUpdate: async () => {}}), /Unknown skill/)
    await assert.rejects(tool.execute({name: "missing"}, {onUpdate: async () => {}}), /Unknown skill/)
    await rm(path)
    await assert.rejects(tool.execute({name: "review"}, {onUpdate: async () => {}}), {code: "ENOENT"})
})

test("相同名称的 skill 在不同 runtime 中独立绑定，修改外部列表不会改变已创建工具", async t => {
    const first = await fixture(t)
    const second = await fixture(t)
    await writeSkill(join(first.configDir, "skills", "review", "SKILL.md"), "First review", "FIRST_BODY")
    await writeSkill(join(second.configDir, "skills", "review", "SKILL.md"), "Second review", "SECOND_BODY")
    const firstSkills = await loadSkills(first.workDir, first.configDir, first.shared)
    const firstTool = createTools({...first, skills: firstSkills}).find(tool => tool.name === "load-skill")!
    const secondSkills = await loadSkills(second.workDir, second.configDir, second.shared)
    const secondTool = createTools({...second, skills: secondSkills}).find(tool => tool.name === "load-skill")!
    firstSkills.length = 0
    const executeContext = {onUpdate: async () => {}}
    assert.match((await firstTool.execute({name: "review"}, executeContext)).content, /FIRST_BODY/)
    assert.match((await secondTool.execute({name: "review"}, executeContext)).content, /SECOND_BODY/)
})
