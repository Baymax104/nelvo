import { Agent, type AgentConfig, type AgentOptions } from "@nelvo/agent";
import { loadSkills } from "./skills.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import type { Config, RuntimeContext } from "./types.ts";
import "./tools/index.ts";
import { createTools } from "./tool.ts";
import { getModel } from "./models.ts";

export async function setupAgent(
  workDir: string,
  configDir: string,
  config: Config,
): Promise<Agent> {
  const { model: modelConfig, runtime: runtimeConfig } = config;
  const model = getModel(modelConfig.id, modelConfig.provider);
  const options: AgentOptions = {
    ...(modelConfig.apiKey !== undefined && { apiKey: modelConfig.apiKey }),
    ...(modelConfig.thinkingLevel !== undefined && {
      thinkingLevel: modelConfig.thinkingLevel,
    }),
    ...(runtimeConfig?.maxTurns !== undefined && {
      maxTurns: runtimeConfig.maxTurns,
    }),
  };
  const skills = await loadSkills(workDir, configDir);
  const context: RuntimeContext = { workDir, configDir };
  const tools = createTools({ ...context, skills });
  const systemPrompt = await buildSystemPrompt(context, tools, skills);
  const agentConfig: AgentConfig = { systemPrompt, model, tools, options };
  return new Agent(agentConfig);
}
