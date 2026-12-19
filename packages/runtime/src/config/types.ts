import { Apis, ThinkingLevels, type ThinkingLevel } from "@nelvo/llm"
import { Type, type Static } from "@sinclair/typebox"

export const ProviderAuthSchema = Type.Object(
  {
    apiKey: Type.String({
      minLength: 1,
      pattern: "\\S",
      description: "The API key for this provider.",
    }),
  },
  {
    additionalProperties: false,
  },
)

export const AuthConfigSchema = Type.Record(
  Type.String({
    pattern: "\\S",
  }),
  ProviderAuthSchema,
  {
    additionalProperties: false,
  },
)

export type ProviderAuth = Static<typeof ProviderAuthSchema>

export type AuthConfig = Static<typeof AuthConfigSchema>

export const ConfigSchema = Type.Object(
  {
    model: Type.Object(
      {
        id: Type.String({
          minLength: 1,
          pattern: "\\S",
          description: "The model ID.",
        }),
        provider: Type.String({
          minLength: 1,
          pattern: "\\S",
          description: "The model provider.",
        }),
        thinkingLevel: Type.Optional(
          Type.String({
            description: "The model's native reasoning effort. Omit or leave blank to use the model default.",
          }),
        ),
      },
      { additionalProperties: false },
    ),
    runtime: Type.Optional(
      Type.Object(
        {
          maxTurns: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
)

export type Config = Static<typeof ConfigSchema> & {
  model: {
    thinkingLevel?: ThinkingLevel
  }
}

export const ApiSchema = Type.Union(Apis.map((api) => Type.Literal(api)))

export const ThinkingLevelSchema = Type.Union(ThinkingLevels.map((level) => Type.Literal(level)))

export const ModelConfigSchema = Type.Object(
  {
    id: Type.String({
      minLength: 1,
      pattern: "\\S",
    }),

    name: Type.Optional(
      Type.String({
        minLength: 1,
        pattern: "\\S",
      }),
    ),

    api: Type.Optional(ApiSchema),

    contextWindow: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
      }),
    ),

    maxTokens: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
      }),
    ),

    thinkingLevels: Type.Optional(
      Type.Array(ThinkingLevelSchema, {
        uniqueItems: true,
      }),
    ),
  },
  {
    additionalProperties: false,
  },
)

export type ModelConfig = Static<typeof ModelConfigSchema>

export const ProviderConfigSchema = Type.Object(
  {
    name: Type.Optional(
      Type.String({
        minLength: 1,
        pattern: "\\S",
      }),
    ),

    api: Type.Optional(ApiSchema),

    baseUrl: Type.Optional(
      Type.String({
        minLength: 1,
        pattern: "\\S",
      }),
    ),

    models: Type.Optional(Type.Array(ModelConfigSchema)),
  },
  {
    additionalProperties: false,
  },
)

export type ProviderConfig = Static<typeof ProviderConfigSchema>

export const ModelsConfigSchema = Type.Object(
  {
    providers: Type.Optional(
      Type.Record(
        Type.String({
          pattern: "\\S",
        }),
        ProviderConfigSchema,
        {
          additionalProperties: false,
        },
      ),
    ),
  },
  {
    additionalProperties: false,
  },
)

export type ModelsConfig = Static<typeof ModelsConfigSchema>
