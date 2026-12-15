import { Type } from "@sinclair/typebox";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defineTool } from "../tool.ts";
import {
    countFileLineChanges,
    type FileLineChanges,
} from "../utils/file-changes.ts";
import { readTextFile } from "../utils/file.ts";

const WriteParameters = Type.Object(
  {
    path: Type.String({
      minLength: 1,
      description: "The absolute or relative path of the file to write.",
    }),
    content: Type.String({
      description:
        "The complete text to write. An empty string creates or clears the file.",
    }),
  },
  { additionalProperties: false },
);

async function readPreviousContent(
  filePath: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  try {
    if ((await stat(filePath)).isFile()) {
      return await readTextFile(filePath, signal);
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return "";
    }
    // 目标可能可写但不可读，统计行数不应阻止写入。
  }
}

defineTool<typeof WriteParameters, FileLineChanges>(
  (context: { workDir: string }) => ({
    name: "write",
    description:
      "Write UTF-8 text to a file, replacing its entire contents if it exists. Create missing parent directories. Relative paths are resolved from the runtime working directory.",
    parameters: WriteParameters,
    executeMode: "sequential",
    async execute({ path, content }, {signal}) {
      const filePath = resolve(context.workDir, path);

      signal?.throwIfAborted()
      await mkdir(dirname(filePath), { recursive: true });
      const previous = await readPreviousContent(filePath, signal);
      const data =
        previous === undefined
          ? undefined
          : countFileLineChanges(previous, content);

      signal?.throwIfAborted()
      await writeFile(filePath, content, "utf8");
      return {
        content: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${filePath}.`,
        ...(data && { data }),
      };
    },
  }),
);
