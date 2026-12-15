import { Type } from "@sinclair/typebox"
import { writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { defineTool } from "../tool.ts"
import { countFileLineChanges, type FileToolData } from "../utils/file-changes.ts"
import { readTextFile } from "../utils/file.ts"

const EditParameters = Type.Object(
  {
    path: Type.String({
      minLength: 1,
      description: "The absolute or relative path of the file to edit.",
    }),
    oldText: Type.String({
      minLength: 1,
      description: "The exact text to replace. Include enough surrounding text to match once.",
    }),
    newText: Type.String({
      description: "The replacement text, or an empty string to delete the matched text.",
    }),
  },
  { additionalProperties: false },
)

defineTool<typeof EditParameters, FileToolData>((context) => ({
  name: "edit",
  kind: "edit",
  description:
    "Replace exactly one occurrence of oldText with newText in an existing UTF-8 file. Matching is literal and includes whitespace and line endings. Fail without changing the file if oldText is empty, missing, or matches more than once. Use an empty newText to delete text. Relative paths are resolved from the runtime working directory.",
  parameters: EditParameters,
  executeMode: "sequential",

  describe({ path }) {
    return {
      title: `Edit ${path}`,
      locations: [{ path: resolve(context.workDir, path) }],
    }
  },

  async execute({ path, oldText, newText }, { signal }) {
    if (!oldText) {
      throw new Error("oldText must not be empty.")
    }
    const filePath = resolve(context.workDir, path)
    const content = await readTextFile(filePath, signal)
    const start = content.indexOf(oldText)
    if (start === -1) {
      throw new Error("oldText was not found in the file.")
    }
    if (content.indexOf(oldText, start + 1) !== -1) {
      throw new Error("oldText matches more than once. Include more surrounding text.")
    }
    const updated = content.slice(0, start) + newText + content.slice(start + oldText.length)
    const data: FileToolData = {
      type: "file",
      changes: countFileLineChanges(content, updated),
      diff: { path: filePath, oldText: content, newText: updated },
    }

    signal?.throwIfAborted()
    await writeFile(filePath, updated, "utf8")
    return { content: `Edited ${filePath}.`, data }
  },
}))
