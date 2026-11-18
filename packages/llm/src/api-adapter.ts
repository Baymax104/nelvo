import type { Api, StreamFunction } from "./types.js";
import { streamOpenAICompletions } from "./stream-function/openai-completions.ts"
import { streamOpenAIResponses } from "./stream-function/openai-responses.ts"


const ApiAdapters: Record<Api, StreamFunction> = {
    "openai-completions": streamOpenAICompletions,
    "openai-responses": streamOpenAIResponses,
}

export function getStreamFunction(api: Api): StreamFunction {
    return ApiAdapters[api]
}
