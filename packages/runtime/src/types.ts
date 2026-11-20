import { type Static, type TSchema, Type } from "@sinclair/typebox"
import type { AgentTool } from "@nelvo/agent"

export type Skill = {
    readonly name: string
    readonly description: string
    readonly path: string
}

export type RuntimeContext = {
    readonly workDir: string
    readonly configDir: string
    readonly skills: readonly Skill[]
}

export type ToolFactory<Parameter extends TSchema = TSchema, Data = unknown> =
    (context: RuntimeContext) => AgentTool<Parameter, Data>

export const ConfigSchema = Type.Object({
    model: Type.Object({
        id: Type.String({minLength: 1, pattern: "\\S", description: "The model ID."}),
        provider: Type.String({minLength: 1, pattern: "\\S", description: "The model provider."}),
        apiKey: Type.Optional(Type.String({
            description: "The API key stored directly in this configuration.",
        })),
    }, {additionalProperties: false}),
    runtime: Type.Optional(Type.Object({
        maxTurns: Type.Optional(Type.Integer({minimum: 1, maximum: Number.MAX_SAFE_INTEGER})),
        temperature: Type.Optional(Type.Number({minimum: 0})),
        maxTokens: Type.Optional(Type.Integer({minimum: 1, maximum: Number.MAX_SAFE_INTEGER})),
    }, {additionalProperties: false})),
}, {additionalProperties: false})

export type Config = Static<typeof ConfigSchema>
