import type { AuthProvider } from "./auth/types.ts"
import type { Api, Model } from "./model/types.ts"
import { streamOpenAICompletions } from "./stream-function/openai-completions.ts"
import { streamOpenAIResponses } from "./stream-function/openai-responses.ts"
import type { Context, StreamFunction, StreamOptions } from "./types.ts"

const ApiAdapters: Record<Api, StreamFunction> = {
  "openai-completions": streamOpenAICompletions,
  "openai-responses": streamOpenAIResponses,
}

export function getStreamFunction(api: Api): StreamFunction {
  return ApiAdapters[api]
}

export function stream(model: Model, context: Context, options?: StreamOptions) {
  return getStreamFunction(model.api)(model, context, options)
}

export type CreateStreamOptions = {
  auth: AuthProvider
}

export function createStream({ auth }: CreateStreamOptions): StreamFunction {
  return async function* (model, context, options) {
    options?.signal?.throwIfAborted()
    const apiKey = options?.apiKey ?? (await auth.getApiKey(model.provider))
    options?.signal?.throwIfAborted()
    yield* stream(model, context, { ...options, apiKey })
  }
}
