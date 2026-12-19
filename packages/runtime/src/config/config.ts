import { ThinkingLevels } from "@nelvo/llm"
import { Value } from "@sinclair/typebox/value"
import { writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { stringify } from "smol-toml"
import { ensureDirectory, readTomlFile, resolvePath } from "../utils/file.ts"
import { type Config, ConfigSchema, ThinkingLevelSchema } from "./types.ts"

async function readConfig(filePath: string): Promise<Config> {
  const config = await readTomlFile(filePath, ConfigSchema)
  const { thinkingLevel, ...model } = config.model
  if (!thinkingLevel?.trim()) {
    return { ...config, model }
  }
  if (!Value.Check(ThinkingLevelSchema, thinkingLevel)) {
    throw new Error(`Invalid model.thinkingLevel in "${filePath}": expected ${ThinkingLevels.join(", ")}`)
  }
  return { ...config, model: { ...model, thinkingLevel } }
}

/** 读取并校验 TOML 配置，首次运行时写入默认模板。 */
export async function loadConfig(configFilePath: string): Promise<Config> {
  const filePath = resolvePath(configFilePath)
  try {
    return await readConfig(filePath)
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error
    }
  }

  await ensureDirectory(dirname(filePath))
  const config: Config = {
    model: { id: "gpt-4o", provider: "openai" },
  }
  try {
    // 仅创建缺失文件，保留其他进程已创建的配置。
    await writeFile(filePath, stringify(config), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    })
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
      throw error
    }
    return readConfig(filePath)
  }
  return config
}
