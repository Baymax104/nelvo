import { MemoryAuthStorage, type AuthStorage } from "@nelvo/llm"
import { readTomlFile, resolvePath } from "../utils/file.ts"
import type { AuthConfig } from "./types.ts"
import { AuthConfigSchema } from "./types.ts"

export async function loadAuthConfig(authFilePath: string): Promise<AuthConfig> {
  const filePath = resolvePath(authFilePath)
  try {
    return await readTomlFile(filePath, AuthConfigSchema)
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT") {
        return {}
      }
      throw error
    }
    throw new Error(`Invalid authentication configuration in "${filePath}".`)
  }
}

export async function loadAuthStorage(authFilePath: string): Promise<AuthStorage> {
  const config = await loadAuthConfig(authFilePath)
  const storage = new MemoryAuthStorage()
  for (const [provider, credential] of Object.entries(config)) {
    await storage.setApiKey(provider, credential.apiKey)
  }
  return storage
}
