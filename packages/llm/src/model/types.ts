export const Apis = ["openai-completions", "openai-responses"] as const

export type Api = (typeof Apis)[number]

export const ThinkingLevels = ["low", "medium", "high", "xhigh", "max"] as const

export type ThinkingLevel = (typeof ThinkingLevels)[number]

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
