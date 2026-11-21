import { realpath } from "node:fs/promises"
import { join } from "node:path"
import type { RuntimeContext, Skill } from "./types.ts"
import { readOptionalTextFile } from "../utils/file.ts"
import type { AgentTool } from "@nelvo/agent"


function escapeXml(text: string): string {
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
        .replaceAll("\"", "&quot;").replaceAll("'", "&apos;")
}

/** 按 Pi 的分区结构构建 Nelvo 系统提示词，skill 正文在使用时按需读取。 */
export async function buildSystemPrompt(
    runtimeContext: RuntimeContext,
    tools: AgentTool<any>[],
    skills: Skill[],
): Promise<string> {
    const {workDir, configDir} = runtimeContext
    const sections = [
        "You are Nelvo, a local coding assistant. Work with the user to inspect their project and complete requested changes.",
    ]
    if (tools.length) {
        sections.push(`<tools>\n${tools.map(tool =>
            `<tool name="${escapeXml(tool.name)}">${escapeXml(tool.description)}</tool>`,
        ).join("\n")}\n</tools>`)
    }
    sections.push([
        "<rules>",
        "- Inspect relevant files before editing and verify the resulting behavior.",
        "- Keep changes focused on the user's request and explain failures clearly.",
        "- Resolve project-relative paths against the working directory below. Pass absolute paths to file tools.",
        "- Apply global and project instructions together. Prefer project instructions when they conflict.",
        "</rules>",
    ].join("\n"))

    const context: string[] = []
    const seenFiles = new Set<string>()
    for (const directory of [configDir, workDir]) {
        const path = join(directory, "AGENTS.md")
        const content = await readOptionalTextFile(path)
        if (content === undefined) {
            continue
        }
        const canonical = await realpath(path)
        if (seenFiles.has(canonical)) {
            continue
        }
        seenFiles.add(canonical)
        context.push(`<project_instructions path="${escapeXml(path)}">\n${escapeXml(content.replace(/^\uFEFF/, ""))}\n</project_instructions>`)
    }
    if (context.length) {
        sections.push(`<project_context>\n${context.join("\n\n")}\n</project_context>`)
    }

    if (skills.length && tools.some(tool => tool.name === "load-skill")) {
        sections.push([
            "<skills>",
            "Choose skills by their descriptions. Before applying a skill, call load-skill with its name to load the complete SKILL.md.",
            "Resolve a skill's relative file paths against the directory containing its SKILL.md.",
            "<available_skills>",
            ...skills.map(skill => [
                "<skill>",
                `<name>${escapeXml(skill.name)}</name>`,
                `<description>${escapeXml(skill.description)}</description>`,
                `<location>${escapeXml(skill.path)}</location>`,
                "</skill>",
            ].join("\n")),
            "</available_skills>",
            "</skills>",
        ].join("\n"))
    }
    sections.push(`<cwd>\n${escapeXml(workDir)}\n</cwd>`)
    return sections.join("\n\n")
}
