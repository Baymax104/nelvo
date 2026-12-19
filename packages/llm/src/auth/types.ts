export interface AuthProvider {
  getApiKey(provider: string): Promise<string | undefined>
}

export interface AuthStorage extends AuthProvider {
  setApiKey(provider: string, apiKey: string): Promise<void>
  remove(provider: string): Promise<void>
}
