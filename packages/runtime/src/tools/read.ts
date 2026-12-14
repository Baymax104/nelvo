import { Type } from "@sinclair/typebox";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineTool } from "../tool.ts";

const ReadParameters = Type.Object(
  {
    path: Type.String({
      minLength: 1,
      description: "The absolute or relative path of the file to read.",
    }),
  },
  { additionalProperties: false },
);

defineTool<typeof ReadParameters>((context: { workDir: string }) => ({
  name: "read",
  description:
    "Read the entire contents of a UTF-8 text file. Relative paths are resolved from the runtime working directory.",
  parameters: ReadParameters,
  executeMode: "parallel",
  async execute({ path }) {
    return { content: await readFile(resolve(context.workDir, path), "utf8") };
  },
}));
