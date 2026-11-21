import { realpath } from "node:fs/promises"
import { basename, join } from "node:path"
import { parse } from "yaml"
import type { Skill } from "./types.ts"
import { listDirectories, readOptionalTextFile, resolvePath } from "../utils/file.ts"


export async function loadSkills(
    workDir: string,
    configDir: string,
    sharedSkillsDir: string = resolvePath("~/.agents/skills"),
): Promise<Skill[]> {
    const directories = [join(workDir, ".nelvo", "skills"), join(configDir, "skills"), sharedSkillsDir]
    const skills = new Map<string, Skill>()
    const visited = new Set<string>()

    async function visit(directory: string): Promise<void> {
        let canonical: string
        try {
            canonical = await realpath(directory)
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                return
            }
            throw error
        }
        if (visited.has(canonical)) {
            return
        }
        visited.add(canonical)
        const path = join(directory, "SKILL.md")
        const content = await readOptionalTextFile(path)
        if (content !== undefined) {
            const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content.replace(/^\uFEFF/, ""))
            if (!frontmatter) {
                return
            }
            let metadata: unknown
            try {
                metadata = parse(frontmatter[1]!)
            } catch (error) {
                throw new Error(`Failed to parse skill metadata in "${path}".`, {cause: error})
            }
            if (!metadata || typeof metadata !== "object") {
                return
            }
            const fields = metadata as Record<string, unknown>
            if (fields["disable-model-invocation"] === true) {
                return
            }
            if (typeof fields.description !== "string" || !fields.description.trim()) {
                return
            }
            const name = typeof fields.name === "string" && fields.name.trim() ? fields.name.trim() : basename(directory)
            if (!skills.has(name)) {
                skills.set(name, {name, description: fields.description.trim(), path})
            }
            return
        }
        for (const child of await listDirectories(directory)) {
            if (!basename(child).startsWith(".") && basename(child) !== "node_modules") {
                await visit(child)
            }
        }
    }

    for (const directory of directories) {
        await visit(directory)
    }
    return [...skills.values()]
}
