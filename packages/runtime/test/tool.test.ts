import assert from "node:assert/strict"
import { test } from "node:test"
import { Type } from "@sinclair/typebox"
import { createTools, defineTool } from "../src/tool.ts"
import type { RuntimeContext, ToolFactory } from "../src/types.ts"

test("注册延迟执行工厂，实例使用只读 context 快照，初始化时检查空名称及重名", async () => {
    const parameters = Type.Object({path: Type.String()})
    let creations = 0
    let received: RuntimeContext | undefined
    const factory: ToolFactory<typeof parameters> = context => {
        creations++
        received = context
        return {
            name: "echo",
            description: "Echo the bound directories and path.",
            parameters,
            executeMode: "parallel",
            async execute(args) {
                const path: string = args.path
                return {content: `${context.workDir}|${context.configDir}|${path}`}
            },
        }
    }
    defineTool(factory)
    assert.equal(creations, 0)
    const context = {workDir: "first", configDir: "first-config", skills: []}
    const tools = createTools(context)
    assert.equal(creations, 1)
    assert.ok(Object.isFrozen(received))
    context.workDir = "changed"
    const second = createTools({workDir: "second", configDir: "second-config", skills: []})
    assert.notEqual(tools[0], second[0])
    assert.equal((await tools[0]!.execute({path: "a"}, {onUpdate: async () => {}})).content, "first|first-config|a")
    assert.equal((await second[0]!.execute({path: "a"}, {onUpdate: async () => {}})).content, "second|second-config|a")

    defineTool<typeof parameters>(context => ({
        ...factory(context),
        name: context.workDir === "duplicate" ? "echo" : "",
    }))
    assert.throws(() => createTools({workDir: "duplicate", configDir: "", skills: []}), /Tool "echo" already exists/)
    assert.throws(() => createTools({workDir: "empty", configDir: "", skills: []}), /non-empty name/)
})
