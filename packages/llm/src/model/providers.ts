import type { ProviderDefinition } from "./types.ts"

// 官方端点核对日期：2026-11-21。国内厂商默认使用中国区端点。
export const BuiltinProviders = [
  // https://developers.openai.com/api/docs
  {
    id: "openai",
    name: "OpenAI",
    api: "openai-completions",
    baseUrl: "https://api.openai.com/v1",
  },

  // https://ai.google.dev/gemini-api/docs/openai
  {
    id: "google",
    name: "Google",
    api: "openai-completions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },

  // https://docs.x.ai/developers/model-capabilities/text-generate-text
  {
    id: "xai",
    name: "xAI",
    api: "openai-completions",
    baseUrl: "https://api.x.ai/v1",
  },

  // https://docs.mistral.ai/resources/migration-guides
  {
    id: "mistral",
    name: "Mistral",
    api: "openai-completions",
    baseUrl: "https://api.mistral.ai/v1",
  },

  // https://api-docs.deepseek.com
  {
    id: "deepseek",
    name: "DeepSeek",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com",
  },

  // https://docs.bigmodel.cn/cn/guide/develop/openai/introduction
  {
    id: "zhipu",
    name: "智谱 AI",
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
  },

  // https://docs.bigmodel.cn/cn/coding-plan/quick-start
  {
    id: "zhipu-coding",
    name: "智谱 Coding Plan",
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
  },

  // https://platform.moonshot.cn/docs/api/list-models
  {
    id: "moonshot",
    name: "Moonshot AI",
    api: "openai-completions",
    baseUrl: "https://api.moonshot.cn/v1",
  },

  // https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
  // 北京地域的公共端点仍可用，业务空间专属端点需要额外的 WorkspaceId。
  {
    id: "qwen",
    name: "通义千问",
    api: "openai-completions",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },

  // https://platform.minimax.cn/docs/api-reference/text-openai-api
  {
    id: "minimax",
    name: "MiniMax",
    api: "openai-completions",
    baseUrl: "https://api.minimax.cn/v1",
  },
] as const satisfies readonly ProviderDefinition[]
