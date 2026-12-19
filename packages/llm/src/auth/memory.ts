import type { AuthStorage } from "./types.ts"

export class MemoryAuthStorage implements AuthStorage {
  // provider id -> api key
  private readonly credentials = new Map<string, string>()

  async setApiKey(provider: string, apiKey: string): Promise<void> {
    if (!provider.trim()) {
      throw new Error("Provider ID must not be empty.")
    }
    const key = apiKey.trim()
    if (!key) {
      throw new Error("API key must not be empty.")
    }
    this.credentials.set(provider, key)
  }

  async remove(provider: string): Promise<void> {
    this.credentials.delete(provider)
  }

  async getApiKey(provider: string): Promise<string | undefined> {
    return this.credentials.get(provider)
  }
}
