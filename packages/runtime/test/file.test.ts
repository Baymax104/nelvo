import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test, type TestContext } from "node:test"
import { Type } from "@sinclair/typebox"
import { AssertError } from "@sinclair/typebox/value"
import { TomlError } from "smol-toml"
import {
    ensureDirectory,
    listDirectories,
    readOptionalTextFile,
    readTextFile,
    readTomlFile,
    requireDirectory,
    resolvePath,
    writeTextFileAtomic,
} from "../src/utils/file.ts"

async function workspace(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), "nelvo-file-"))
    t.after(() => rm(directory, {recursive: true, force: true}))
    return directory
}

test("路径解析支持用户目录、指定基准目录、绝对路径和含空格路径", () => {
    const base = resolve("test workspace")
    assert.equal(resolvePath("~"), homedir())
    assert.equal(resolvePath("~/.nelvo", base), join(homedir(), ".nelvo"))
    assert.equal(resolvePath("~\\.nelvo", base), join(homedir(), ".nelvo"))
    assert.equal(resolvePath("./a/../配置", base), join(base, "配置"))
    assert.equal(resolvePath(base), base)
    assert.throws(() => resolvePath(" "), /Path must not be empty/)
})

const configSchema = Type.Object({
    model: Type.Object({id: Type.String()}, {additionalProperties: false}),
    maxTurns: Type.Integer({minimum: 1}),
}, {additionalProperties: false})

test("TOML 读取支持 BOM、嵌套表和 schema 类型推导", async t => {
    const file = join(await workspace(t), "config.toml")
    await writeFile(file, '\uFEFFmaxTurns = 20\r\n[model]\r\nid = "glm-5.3"\r\n')
    const config = await readTomlFile(file, configSchema)
    const modelId: string = config.model.id
    assert.equal(modelId, "glm-5.3")
    assert.equal(config.maxTurns, 20)
})

test("TOML 语法错误包含文件路径并保留解析异常", async t => {
    const file = join(await workspace(t), "config.toml")
    await writeFile(file, "[model")
    await assert.rejects(readTomlFile(file, configSchema), (error: Error) => {
        assert.ok(error.message.includes(file))
        assert.ok(error.cause instanceof TomlError)
        return true
    })
})

test("TOML 校验拒绝缺失、错误类型、越界和多余字段，保留字段路径", async t => {
    const file = join(await workspace(t), "config.toml")
    for (const text of [
        'maxTurns = 20',
        'maxTurns = "20"\n[model]\nid = "glm-5.3"',
        'maxTurns = 0\n[model]\nid = "glm-5.3"',
        'maxTurns = 20\nextra = true\n[model]\nid = "glm-5.3"',
    ]) {
        await writeFile(file, text)
        await assert.rejects(readTomlFile(file, configSchema), (error: Error) => {
            assert.ok(error.message.includes(file))
            assert.ok(error.cause instanceof AssertError)
            assert.ok(error.message.includes(error.cause.error!.path))
            return true
        })
    }
})

test("TOML 读取保留缺失文件的 ENOENT 错误", async t => {
    const file = join(await workspace(t), "missing.toml")
    await assert.rejects(readTomlFile(file, configSchema), {code: "ENOENT"})
})

test("目录准备可重复执行，工作目录检查拒绝文件和缺失路径", async t => {
    const root = await workspace(t)
    const directory = join(root, "配置", "skills")
    await ensureDirectory(directory)
    await ensureDirectory(directory)
    assert.equal(await requireDirectory(directory), directory)
    const file = join(root, "file.txt")
    await writeFile(file, "")
    await assert.rejects(requireDirectory(file), /Path is not a directory/)
    await assert.rejects(ensureDirectory(file))
    await assert.rejects(requireDirectory(join(root, "missing")), {code: "ENOENT"})
})

test("可选读取区分缺失和空文件，保留 BOM 与换行，传播路径类型错误", async t => {
    const root = await workspace(t)
    const file = join(root, "AGENTS.md")
    assert.equal(await readOptionalTextFile(file), undefined)
    await assert.rejects(readTextFile(file), {code: "ENOENT"})
    await writeFile(file, "")
    assert.equal(await readOptionalTextFile(file), "")
    const content = "\uFEFF中文\r\n第二行\n"
    await writeFile(file, content)
    assert.equal(await readTextFile(file), content)
    await assert.rejects(readOptionalTextFile(join(file, "child")))
    await assert.rejects(readOptionalTextFile(root))
})

test("skill 目录枚举只返回直接子目录并排序，缺失目录返回空数组", async t => {
    const root = await workspace(t)
    assert.deepEqual(await listDirectories(join(root, "missing")), [])
    await mkdir(join(root, "b", "nested"), {recursive: true})
    await mkdir(join(root, "a"))
    const file = join(root, "SKILL.md")
    await writeFile(file, "text")
    assert.deepEqual(await listDirectories(root), [join(root, "a"), join(root, "b")])
    await assert.rejects(listDirectories(file))
})

test("原子写入创建父目录，完整替换配置并清理临时文件", async t => {
    const root = await workspace(t)
    const file = join(root, ".nelvo", "config.toml")
    await writeTextFileAtomic(file, '[model]\r\nid = "glm-5.3"\r\n')
    assert.equal(await readTextFile(file), '[model]\r\nid = "glm-5.3"\r\n')
    const candidates = Array.from({length: 8}, (_, index) => `配置${index}\n`.repeat(1000))
    await Promise.all(candidates.map(content => writeTextFileAtomic(file, content)))
    assert.equal(await readTextFile(file), candidates.at(-1))
    await writeTextFileAtomic(file, "")
    assert.equal(await readTextFile(file), "")
    assert.deepEqual(await readdir(join(root, ".nelvo")), ["config.toml"])
})

test("替换目录失败时保留原目录并清理临时文件", async t => {
    const root = await workspace(t)
    const target = join(root, "config.toml")
    await mkdir(target)
    await writeFile(join(target, "keep"), "original")
    await assert.rejects(writeTextFileAtomic(target, "replacement"))
    assert.equal(await readTextFile(join(target, "keep")), "original")
    assert.deepEqual(await readdir(root), ["config.toml"])
})
