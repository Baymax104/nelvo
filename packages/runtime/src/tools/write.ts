import { mkdir, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { Type } from "@sinclair/typebox"
import { defineTool } from "../tool.ts"

const WriteParameters = Type.Object({
    path: Type.String({minLength: 1, description: "The absolute or relative path of the file to write."}),
    content: Type.String({description: "The complete text to write. An empty string creates or clears the file."}),
}, {additionalProperties: false})

defineTool<typeof WriteParameters>(context => ({
    name: "write",
    description: "Write UTF-8 text to a file, replacing its entire contents if it exists. Create missing parent directories. Relative paths are resolved from the runtime working directory.",
    parameters: WriteParameters,
    executeMode: "sequential",
    async execute({path, content}) {
        const filePath = resolve(context.workDir, path)
        await mkdir(dirname(filePath), {recursive: true})
        await writeFile(filePath, content, "utf8")
        return {content: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${filePath}.`}
    },
}))
