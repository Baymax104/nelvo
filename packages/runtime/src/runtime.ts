import { ensureDirectory, readTomlFile, requireDirectory, resolvePath } from "./utils/file.ts"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { stringify } from "smol-toml"
import { type Config, ConfigSchema, type RuntimeContext } from "./types.ts"
import { getModel } from "./models.ts"
import { Agent, type AgentConfig, type RunOptions } from "@nelvo/agent"
import { createTools } from "./tool.ts"
import "./tools/index.ts"
import { initSystemPrompt } from "./system-prompt.ts"
import { loadSkills } from "./skills.ts"

export class AgentRuntime {
    private readonly workDir: string
    private readonly configDir: string

    constructor(workDir: string, configDir: string = "~/.nelvo") {
        this.workDir = resolvePath(workDir)
        this.configDir = resolvePath(configDir, this.workDir)
    }

    async init(): Promise<{agent: Agent; modelId: string; workDir: string}> {
        await requireDirectory(this.workDir)
        await ensureDirectory(this.configDir)

        const configFilePath = join(this.configDir, "config.toml")
        const {model: modelConfig, runtime: runtimeConfig} = await this.initConfigFile(configFilePath)
        const model = getModel(modelConfig.id, modelConfig.provider)
        const options: RunOptions = {
            ...(modelConfig.apiKey !== undefined && {apiKey: modelConfig.apiKey}),
            ...(runtimeConfig?.temperature !== undefined && {temperature: runtimeConfig.temperature}),
            ...(runtimeConfig?.maxTokens !== undefined && {maxTokens: runtimeConfig.maxTokens}),
            ...(runtimeConfig?.maxTurns !== undefined && {maxTurns: runtimeConfig.maxTurns}),
        }
        const skills = await loadSkills(this.workDir, this.configDir)
        const context: RuntimeContext = {workDir: this.workDir, configDir: this.configDir, skills}
        const tools = createTools(context)
        const systemPrompt = await initSystemPrompt(context, tools)
        const agentConfig: AgentConfig = {systemPrompt, model, tools, options}
        return {agent: new Agent(agentConfig), modelId: model.id, workDir: this.workDir}
    }


    private async initConfigFile(configFilePath: string): Promise<Config> {
        const filePath = resolvePath(configFilePath)
        try {
            return await readTomlFile(filePath, ConfigSchema)
        } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
                throw error
            }
        }
        const config: Config = {model: {id: "gpt-4o", provider: "openai", apiKey: ""}}
        const template = stringify(config)
        try {
            // 仅创建缺失文件，避免覆盖其他进程刚写入的配置。
            await writeFile(filePath, template, {encoding: "utf8", flag: "wx", mode: 0o600})
        } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
                throw error
            }
            return readTomlFile(filePath, ConfigSchema)
        }
        return config
    }

}
