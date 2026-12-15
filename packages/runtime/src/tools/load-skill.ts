import { Type } from "@sinclair/typebox";
import { dirname } from "node:path";
import { defineTool } from "../tool.ts";
import type { Skill } from "../types.ts";
import { readTextFile } from "../utils/file.ts";

const LoadSkillParameters = Type.Object(
  {
    name: Type.String({
      minLength: 1,
      pattern: "\\S",
      description: "The exact name of an available skill.",
    }),
  },
  { additionalProperties: false },
);

defineTool<typeof LoadSkillParameters>((context: { skills: Skill[] }) => ({
  name: "load-skill",
  description:
    "Load a skill by its exact name from the available skills. Return its complete SKILL.md and base directory. Follow the loaded instructions and resolve relative paths from that directory.",
  parameters: LoadSkillParameters,
  executeMode: "parallel",
  async execute({ name }, {signal}) {
    const skill = context.skills.find((skill) => skill.name === name);
    if (!skill) {
      throw new Error(`Unknown skill "${name}".`);
    }
    const content = await readTextFile(skill.path, signal);
    return {
      content: `Skill: ${skill.name}\nLocation: ${skill.path}\nBase directory: ${dirname(skill.path)}\n\n${content}`,
    };
  },
}));
