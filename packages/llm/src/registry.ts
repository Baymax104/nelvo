import type { Api, ApiAdapter } from "./types.js";


const adapters: Map<Api, ApiAdapter> = new Map()

export function registerApiAdapter(api: Api, adapter: ApiAdapter) {
    adapters.set(api, adapter)
}

export function getApiAdapter(api: Api): ApiAdapter {
    const adapter = adapters.get(api)
    if (!adapter) {
        throw new Error(`Unsupported API: ${api}`)
    }
    return adapter
}