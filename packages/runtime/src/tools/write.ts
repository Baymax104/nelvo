import { Type } from "@sinclair/typebox"
import { mkdir, stat, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { defineTool } from "../tool.ts"
import { countFileLineChanges, type FileToolData } from "../utils/file-changes.ts"
import { readTextFile } from "../utils/file.ts"

const WriteParameters = Type.Object(
  {
    path: Type.String({
      minLength: 1,
      description: "The absolute or relative path of the file to write.",
    }),
    content: Type.String({
      description: "The complete text to write. An empty string creates or clears the file.",
    }),
  },
  { additionalProperties: false },
)

async function readPreviousContent(filePath: string, signal?: AbortSignal): Promise<string | undefined | null> {
  try {
    if ((await stat(filePath)).isFile()) {
      return await readTextFile(filePath, signal)
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null
    }
    // 目标可能可写但不可读，统计行数不应阻止写入。
  }
}

defineTool<typeof WriteParameters, FileToolData>((context) => ({
  name: "write",
  kind: "edit",
  description:
    "Write UTF-8 text to a file, replacing its entire contents if it exists. Create missing parent directories. Relative paths are resolved from the runtime working directory.",
  parameters: WriteParameters,
  executeMode: "sequential",

  describe({ path }) {
    return {
      title: `Write ${path}`,
      locations: [{ path: resolve(context.workDir, path) }],
    }
  },

  async execute({ path, content }, { signal }) {
    const filePath = resolve(context.workDir, path)

    signal?.throwIfAborted()
    await mkdir(dirname(filePath), { recursive: true })
    const previous = await readPreviousContent(filePath, signal)
    let data: FileToolData | undefined
    if (previous !== undefined) {
      data = {
        type: "file",
        changes: countFileLineChanges(previous ?? "", content),
        diff: { path: filePath, oldText: previous, newText: content },
      }
    }

    signal?.throwIfAborted()
    await writeFile(filePath, content, "utf8")
    return {
      content: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${filePath}.`,
      ...(data && { data }),
    }
  },
}))
