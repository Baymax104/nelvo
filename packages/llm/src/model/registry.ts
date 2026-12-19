import { BuiltinProviders } from "./providers.ts"
import type { Model, ModelDefinition, ModelRef, ModelSource, ProviderDefinition } from "./types.ts"

export type ModelRegistryOptions = {
  providers?: readonly ProviderDefinition[]
  sources?: readonly ModelSource[]
}

export class ModelRegistry {
  // provider id -> provider
  private readonly providers = new Map<string, ProviderDefinition>()

  // provider id -> { model id -> model }
  private readonly models = new Map<string, Map<string, ModelDefinition>>()

  private constructor() {}

  static async create({ providers, sources }: ModelRegistryOptions = {}): Promise<ModelRegistry> {
    const registry = new ModelRegistry()
    for (const provider of BuiltinProviders) {
      registry.registerProvider(provider)
    }
    for (const provider of providers ?? []) {
      registry.registerProvider(provider)
    }
    for (const source of sources ?? []) {
      const models = await source.load()
      for (const model of models) {
        registry.registerModel(model)
      }
    }
    return registry
  }

  private registerProvider(provider: ProviderDefinition) {
    if (!provider.id.trim()) {
      throw new Error("Provider ID must not be empty.")
    }
    if (this.providers.has(provider.id)) {
      throw new Error(`Duplicate provider "${provider.id}".`)
    }
    this.providers.set(provider.id, { ...provider })
  }

  private registerModel(model: ModelDefinition) {
    if (!model.id.trim()) {
      throw new Error("Model ID must not be empty.")
    }
    if (!this.providers.has(model.provider)) {
      throw new Error(`Unknown model provider "${model.provider}".`)
    }
    let models = this.models.get(model.provider)
    if (!models) {
      models = new Map<string, ModelDefinition>()
      this.models.set(model.provider, models)
    }
    const previous = models.get(model.id)
    models.set(model.id, structuredClone({ ...previous, ...model }))
  }

  listProviders(): readonly ProviderDefinition[] {
    return [...this.providers.values()].map((provider) => ({ ...provider }))
  }

  findProvider(id: string): ProviderDefinition | undefined {
    const provider = this.providers.get(id)
    return provider ? { ...provider } : undefined
  }

  listModels(provider?: string): readonly ModelDefinition[] {
    if (provider !== undefined) {
      const models = this.models.get(provider)
      return models ? structuredClone([...models.values()]) : []
    }
    const models = [...this.models.values()].flatMap((it) => [...it.values()])
    return structuredClone(models)
  }

  findModel({ provider, id }: ModelRef): ModelDefinition | undefined {
    const model = this.models.get(provider)?.get(id)
    return model ? structuredClone(model) : undefined
  }

  resolveModel({ provider, id }: ModelRef): Model {
    if (!id.trim()) {
      throw new Error("Model ID must not be empty.")
    }
    const definition = this.providers.get(provider)
    if (!definition) {
      const supported = [...this.providers.keys()].join(", ")
      throw new Error(`Unknown model provider "${provider}". Supported providers: ${supported}.`)
    }
    const model = this.findModel({ provider, id })
    return {
      ...model,
      provider,
      id,
      api: model?.api ?? definition.api,
      baseUrl: definition.baseUrl,
    }
  }
}
