import type { AgentTool } from "@nelvo/agent";
import type { TSchema } from "@sinclair/typebox";
import type { ToolFactoryContext } from "./types.ts";

export type ToolFactory<Parameter extends TSchema = TSchema, Data = unknown> = (
  context: ToolFactoryContext,
) => AgentTool<Parameter, Data>;

const ToolFactories: ToolFactory<any>[] = [];

export function defineTool<Parameter extends TSchema, Data = unknown>(
  factory: ToolFactory<Parameter, Data>,
) {
  ToolFactories.push(factory);
}

export function createTools(context: ToolFactoryContext): AgentTool<any>[] {
  const snapshot = Object.freeze({ ...context });
  const tools = new Map<string, AgentTool<any>>();
  for (const factory of [...ToolFactories]) {
    const tool = factory(snapshot);
    if (!tool || typeof tool.name !== "string" || !tool.name.trim()) {
      throw new Error(
        "Tool factory must synchronously return a tool with a non-empty name.",
      );
    }
    if (tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" already exists.`);
    }
    tools.set(tool.name, tool);
  }
  return [...tools.values()];
}
