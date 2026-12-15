import { Type, type Static } from "@sinclair/typebox";
import { diffLines } from "diff";

export const FileToolDataSchema = Type.Object({
  type: Type.Literal("file"),
  changes: Type.Object({
    addedLines: Type.Integer({ minimum: 0 }),
    removedLines: Type.Integer({ minimum: 0 }),
  }),
  diff: Type.Object({
    path: Type.String({ minLength: 1 }),
    oldText: Type.Union([Type.String(), Type.Null()]),
    newText: Type.String(),
  }),
})

export type FileToolData = Static<typeof FileToolDataSchema>

export type FileLineChanges = FileToolData["changes"]

export type FileDiff = FileToolData["diff"]

export function countFileLineChanges(before: string, after: string): FileLineChanges {
  const changes = { addedLines: 0, removedLines: 0 }
  for (const part of diffLines(before, after)) {
    if (part.added) {
      changes.addedLines += part.count
    }
    if (part.removed) {
      changes.removedLines += part.count
    }
  }
  return changes
}
