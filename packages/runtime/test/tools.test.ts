import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { Value } from "@sinclair/typebox/value"
import { createTools } from "../src/index.ts"

async function workspace(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), "nelvo-tools-"))
    t.after(() => rm(directory, {recursive: true, force: true}))
    return directory
}

async function execute(name: string, args: Record<string, unknown>, workDir: string = process.cwd()) {
    const tool = createTools({workDir, configDir: workDir, skills: []}).find(tool => tool.name === name)
    assert.ok(tool, `工具 ${name} 应通过包入口注册`)
    Value.Assert(tool.parameters, args)
    return tool.execute(args, {onUpdate: async () => {}})
}

test("包入口注册内置工具，读取可并行，写入和编辑使用串行调度", () => {
    const context = {workDir: process.cwd(), configDir: process.cwd(), skills: []}
    assert.deepEqual(createTools(context).map(tool => [tool.name, tool.executeMode]), [
        ["read", "parallel"], ["write", "sequential"], ["edit", "sequential"], ["load-skill", "parallel"],
    ])
})

test("write 创建父目录、覆盖和清空，read 支持相对路径和 UTF-8", async t => {
    const directory = await workspace(t)
    const path = join(directory, "nested", "文件.txt")
    const content = "你好 🌙\r\n第二行\n"
    await execute("write", {path, content})
    assert.equal((await execute("read", {path: join("nested", "文件.txt")}, directory)).content, content)
    await execute("write", {path, content: "覆盖"})
    assert.equal(await readFile(path, "utf8"), "覆盖")
    await execute("write", {path, content: ""})
    assert.equal((await execute("read", {path})).content, "")
})

test("edit 精确替换和删除，保留 CRLF、BOM 及替换字符串中的特殊字符", async t => {
    const path = join(await workspace(t), "edit.txt")
    await writeFile(path, "\uFEFF第一行\r\n第二行\r\n")
    await execute("edit", {path, oldText: "第二行", newText: "$& 中文"})
    assert.equal(await readFile(path, "utf8"), "\uFEFF第一行\r\n$& 中文\r\n")
    await execute("edit", {path, oldText: "$& 中文\r\n", newText: ""})
    assert.equal(await readFile(path, "utf8"), "\uFEFF第一行\r\n")
})

test("edit 拒绝缺失、空字符串和多重匹配，失败时保留原文件", async t => {
    const path = join(await workspace(t), "edit.txt")
    const original = "aaa\r\n重复 重复"
    await writeFile(path, original)
    for (const oldText of ["missing", "重复", "aa", ""]) {
        await assert.rejects(execute("edit", {path, oldText, newText: "改动"}))
        assert.equal(await readFile(path, "utf8"), original)
    }
})

test("read 和 edit 读取不存在的文件时报告错误", async t => {
    const path = join(await workspace(t), "missing.txt")
    await assert.rejects(execute("read", {path}), {code: "ENOENT"})
    await assert.rejects(execute("edit", {path, oldText: "a", newText: "b"}), {code: "ENOENT"})
})

test("两个 runtime 的工具独立绑定各自工作目录，读写编辑相同相对路径互不影响", async t => {
    const first = await workspace(t)
    const second = await workspace(t)
    const originalCwd = process.cwd()
    const firstTools = createTools({workDir: first, configDir: join(first, ".nelvo"), skills: []})
    const secondTools = createTools({workDir: second, configDir: join(second, ".nelvo"), skills: []})
    assert.notEqual(firstTools[0], secondTools[0])
    async function call(tools: typeof firstTools, name: string, args: Record<string, unknown>) {
        const tool = tools.find(tool => tool.name === name)!
        Value.Assert(tool.parameters, args)
        return tool.execute(args, {onUpdate: async () => {}})
    }
    await Promise.all([
        call(firstTools, "write", {path: "probe.txt", content: "FIRST"}),
        call(secondTools, "write", {path: "probe.txt", content: "SECOND"}),
    ])
    assert.equal((await call(firstTools, "read", {path: "probe.txt"})).content, "FIRST")
    assert.equal((await call(secondTools, "read", {path: "probe.txt"})).content, "SECOND")
    await call(firstTools, "edit", {path: "probe.txt", oldText: "FIRST", newText: "EDITED"})
    assert.equal(await readFile(join(first, "probe.txt"), "utf8"), "EDITED")
    assert.equal(await readFile(join(second, "probe.txt"), "utf8"), "SECOND")
    assert.equal(process.cwd(), originalCwd)
})
