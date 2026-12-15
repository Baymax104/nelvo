import type { AgentOptions } from "@nelvo/agent";
import { type Static, Type } from "@sinclair/typebox";

export type RuntimeContext = {
  readonly workDir: string;
  readonly configDir: string;
};

export type Skill = {
  readonly name: string;
  readonly description: string;
  readonly path: string;
};

export type ToolFactoryContext = RuntimeContext & {
  readonly skills: readonly Skill[];
}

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
        apiKey: Type.Optional(
          Type.String({
            description: "The API key stored directly in this configuration.",
          }),
        ),
        thinkingLevel: Type.Optional(
          Type.String({
            description:
              "The model's native reasoning effort. Omit or leave blank to use the model default.",
          }),
        ),
      },
      { additionalProperties: false },
    ),
    runtime: Type.Optional(
      Type.Object(
        {
          maxTurns: Type.Optional(
            Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type Config = Static<typeof ConfigSchema> & {
  model: Pick<AgentOptions, "thinkingLevel">;
};
