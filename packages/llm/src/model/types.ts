export type Api = "openai-completions" | "openai-responses"

export type ThinkingLevel = "low" | "medium" | "high" | "xhigh" | "max"

export type ProviderDefinition = {
  id: string
  name: string
  api: Api
  baseUrl: string
}

export type ModelRef = {
  provider: string
  id: string
}

export type ModelDefinition = ModelRef & {
  name?: string
  api?: Api
  contextWindow?: number
  maxTokens?: number
  thinkingLevels?: readonly ThinkingLevel[]
}

export type Model = ModelDefinition & {
  api: Api
  baseUrl: string
}

export interface ModelSource {
  load(): Promise<readonly ModelDefinition[]>
}
