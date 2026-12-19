import type { ModelDefinition, ModelSource } from "./types.ts"


export function staticModelSource(models: readonly ModelDefinition[]): ModelSource {
  return {
    async load() {
      return models
    },
  }
}
