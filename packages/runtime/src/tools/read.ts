import { Type } from "@sinclair/typebox"
import { resolve } from "node:path"
import { defineTool } from "../tool.ts"
import { readTextFile } from "../utils/file.ts"

const ReadParameters = Type.Object(
  {
    path: Type.String({
      minLength: 1,
      description: "The absolute or relative path of the file to read.",
    }),
  },
  { additionalProperties: false },
)

defineTool<typeof ReadParameters>((context) => ({
  name: "read",
  kind: "read",
  description:
    "Read the entire contents of a UTF-8 text file. Relative paths are resolved from the runtime working directory.",
  parameters: ReadParameters,
  executeMode: "parallel",

  describe({ path }) {
    return {
      title: `Read ${path}`,
      locations: [{ path: resolve(context.workDir, path) }],
    }
  },

  async execute({ path }, { signal }) {
    const filePath = resolve(context.workDir, path)
    const content = await readTextFile(filePath, signal)
    return { content }
  },
}))
