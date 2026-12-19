import {
    BuiltinProviders,
    ModelRegistry,
    staticModelSource,
    type ModelDefinition,
    type ModelRef,
    type ProviderDefinition,
} from "@nelvo/llm"
import { readTomlFile, resolvePath } from "../utils/file.ts"
import { ModelsConfigSchema, type ModelsConfig, type ProviderConfig } from "./types.ts"

export async function loadModelsConfig(modelsFilePath: string): Promise<ModelsConfig> {
  const filePath = resolvePath(modelsFilePath)
  try {
    return await readTomlFile(filePath, ModelsConfigSchema)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return {}
    }
    throw error
  }
}

function createCustomProvider(id: string, config: ProviderConfig): ProviderDefinition {
  if (!config.api) {
    throw new Error(`Provider "${id}" requires an API.`)
  }
  if (!config.baseUrl) {
    throw new Error(`Provider "${id}" requires a base URL.`)
  }
  const url = URL.parse(config.baseUrl)
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw new Error(`Invalid base URL for provider "${id}".`)
  }
  if (url.username || url.password) {
    throw new Error(`Provider "${id}" must not include credentials in its base URL.`)
  }
  return {
    id,
    name: config.name ?? id,
    api: config.api,
    baseUrl: config.baseUrl,
  }
}

export async function loadModelRegistry(modelsFilePath: string, defaultModel: ModelRef): Promise<ModelRegistry> {
  const config = await loadModelsConfig(modelsFilePath)
  const providers: ProviderDefinition[] = []
  const models: ModelDefinition[] = []
  for (const [id, provider] of Object.entries(config.providers ?? {})) {
    const builtin = BuiltinProviders.find((it) => it.id === id)
    if (builtin) {
      if (provider.api !== undefined || provider.baseUrl !== undefined || provider.name !== undefined) {
        throw new Error(`Cannot override built-in provider "${id}".`)
      }
    } else {
      providers.push(createCustomProvider(id, provider))
    }
    const modelIds = new Set<string>()
    for (const model of provider.models ?? []) {
      if (modelIds.has(model.id)) {
        throw new Error(`Duplicate model "${model.id}" in provider "${id}".`)
      }
      modelIds.add(model.id)
      models.push({ ...model, provider: id })
    }
  }
  return ModelRegistry.create({
    providers,
    sources: [staticModelSource([defaultModel]), staticModelSource(models)],
  })
}
