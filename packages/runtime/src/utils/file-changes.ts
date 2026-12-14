import { diffLines } from "diff"

export type FileLineChanges = {addedLines: number; removedLines: number}

export function countFileLineChanges(before: string, after: string): FileLineChanges {
    const changes = {addedLines: 0, removedLines: 0}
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
