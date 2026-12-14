import type { Context, Model, StreamOptions } from "./types.ts";
import { getStreamFunction } from "./api-adapter.ts";

export function stream(
  model: Model,
  context: Context,
  options?: StreamOptions,
) {
  return getStreamFunction(model.api)(model, context, options);
}

export type * from "./types.ts";
