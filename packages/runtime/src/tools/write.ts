import { Type } from "@sinclair/typebox";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defineTool } from "../tool.ts";
import {
  countFileLineChanges,
  type FileLineChanges,
} from "../utils/file-changes.ts";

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
): Promise<string | undefined> {
  try {
    if ((await stat(filePath)).isFile()) {
      return await readFile(filePath, "utf8");
    }
  } catch (error) {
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
    async execute({ path, content }) {
      const filePath = resolve(context.workDir, path);
      await mkdir(dirname(filePath), { recursive: true });
      const previous = await readPreviousContent(filePath);
      const data =
        previous === undefined
          ? undefined
          : countFileLineChanges(previous, content);
      await writeFile(filePath, content, "utf8");
      return {
        content: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${filePath}.`,
        ...(data && { data }),
      };
    },
  }),
);
