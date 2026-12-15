import { Agent, type AgentConfig, type AgentHost, type AgentOptions } from "@nelvo/agent";
import { getModel } from "./models.ts";
import { loadSkills } from "./skills.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { createTools } from "./tool.ts";
import "./tools/index.ts";
import type { Config, RuntimeContext } from "./types.ts";

export async function createAgent(
  workDir: string,
  configDir: string,
  config: Config,
  host?: AgentHost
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
  return new Agent(agentConfig, [], host);
}

export { loadConfig } from "./config.ts";
export type { Config } from "./types.ts";
export {
  ensureDirectory,
  requireDirectory,
  resolvePath
} from "./utils/file.ts";

