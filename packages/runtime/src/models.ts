import type { Model } from "@nelvo/llm";

// 官方端点核对日期：2026-11-21。国内厂商默认使用中国区端点。
const Providers: Readonly<
  Record<string, Readonly<Pick<Model, "api" | "baseUrl">>>
> = {
  // https://developers.openai.com/api/docs
  openai: { api: "openai-completions", baseUrl: "https://api.openai.com/v1" },
  // https://ai.google.dev/gemini-api/docs/openai
  google: {
    api: "openai-completions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  // https://docs.x.ai/developers/model-capabilities/text/generate-text
  xai: { api: "openai-completions", baseUrl: "https://api.x.ai/v1" },
  // https://docs.mistral.ai/resources/migration-guides
  mistral: { api: "openai-completions", baseUrl: "https://api.mistral.ai/v1" },
  // https://api-docs.deepseek.com
  deepseek: { api: "openai-completions", baseUrl: "https://api.deepseek.com" },
  // https://docs.bigmodel.cn/cn/guide/develop/openai/introduction
  zhipu: {
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
  },
  // https://docs.bigmodel.cn/cn/coding-plan/quick-start
  "zhipu-coding": {
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
  },
  // https://platform.moonshot.cn/docs/api/list-models
  moonshot: {
    api: "openai-completions",
    baseUrl: "https://api.moonshot.cn/v1",
  },
  // https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
  // 北京地域的公共端点仍可用，业务空间专属端点需要额外的 WorkspaceId。
  qwen: {
    api: "openai-completions",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },
  // https://platform.minimax.cn/docs/api-reference/text-openai-api
  minimax: { api: "openai-completions", baseUrl: "https://api.minimax.cn/v1" },
};

export function getModel(id: string, provider: string): Model {
  if (!id.trim()) {
    throw new Error("Model ID must not be empty.");
  }
  if (!Object.hasOwn(Providers, provider)) {
    throw new Error(
      `Unknown model provider "${provider}". Supported providers: ${Object.keys(Providers).join(", ")}.`,
    );
  }
  return { id, provider, ...Providers[provider]! };
}
