import { randomUUID } from "node:crypto"
import { mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import type { Static, TSchema } from "@sinclair/typebox"
import { AssertError, Value } from "@sinclair/typebox/value"
import { parse } from "smol-toml"

function isMissing(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT"
}

// Windows 也可能将“父路径是文件”报告为 ENOENT，需要检查最近存在的父目录。
async function isMissingPath(error: unknown, path: string): Promise<boolean> {
    if (!isMissing(error)) {
        return false
    }
    let parent = dirname(resolvePath(path))
    while (true) {
        try {
            await requireDirectory(parent)
            return true
        } catch (parentError) {
            if (!isMissing(parentError)) {
                throw parentError
            }
            const next = dirname(parent)
            if (next === parent) {
                throw parentError
            }
            parent = next
        }
    }
}

/** 展开当前用户的 ~，或相对于 baseDir 解析绝对路径。 */
export function resolvePath(path: string, baseDir: string = process.cwd()): string {
    if (!path.trim()) {
        throw new Error("Path must not be empty.")
    }
    if (path === "~") {
        return homedir()
    }
    if (path.startsWith("~/") || path.startsWith("~\\")) {
        return resolve(homedir(), path.slice(2))
    }
    return resolve(baseDir, path)
}

/** 确认外部传入的工作目录存在，并返回其绝对路径。 */
export async function requireDirectory(path: string): Promise<string> {
    const directory = resolvePath(path)
    if (!(await stat(directory)).isDirectory()) {
        throw new Error(`Path is not a directory: ${directory}`)
    }
    return directory
}

/** 递归创建目录，可重复调用，路径被普通文件占用时抛出错误。 */
export async function ensureDirectory(path: string): Promise<void> {
    await mkdir(resolvePath(path), {recursive: true})
}

/** 读取 UTF-8 文本，保留空文件、BOM 和原始换行。 */
export async function readTextFile(path: string): Promise<string> {
    return readFile(resolvePath(path), "utf8")
}

/** 解析 TOML 并按 schema 严格校验，返回推导后的类型，保留原始异常作为 cause。 */
export async function readTomlFile<Schema extends TSchema>(path: string, schema: Schema): Promise<Static<Schema>> {
    const filePath = resolvePath(path)
    const text = await readTextFile(filePath)
    try {
        // 兼容文本编辑器写入的 UTF-8 BOM。
        const value: unknown = parse(text.replace(/^\uFEFF/, ""))
        Value.Assert(schema, value)
        return value
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const field = error instanceof AssertError ? ` at ${error.error?.path || "/"}` : ""
        throw new Error(`Failed to parse or validate TOML file "${filePath}"${field}: ${message}`, {cause: error})
    }
}

/** 读取可选指令文件，仅在路径不存在时返回 undefined。 */
export async function readOptionalTextFile(path: string): Promise<string | undefined> {
    try {
        return await readTextFile(path)
    } catch (error) {
        if (await isMissingPath(error, path)) {
            return undefined
        }
        throw error
    }
}

/** 枚举直接子目录并排序，包括有效目录链接，跳过悬空链接。缺失目录返回空数组。 */
export async function listDirectories(path: string): Promise<string[]> {
    const directory = resolvePath(path)
    let entries
    try {
        entries = await readdir(directory, {withFileTypes: true})
    } catch (error) {
        if (await isMissingPath(error, directory)) {
            return []
        }
        throw error
    }
    const directories = await Promise.all(entries.map(async entry => {
        const entryPath = join(directory, entry.name)
        if (entry.isDirectory()) {
            return entryPath
        }
        if (entry.isSymbolicLink()) {
            try {
                if ((await stat(entryPath)).isDirectory()) {
                    return entryPath
                }
            } catch (error) {
                if (!isMissing(error)) {
                    throw error
                }
            }
        }
        return undefined
    }))
    return directories.filter((entry): entry is string => entry !== undefined).sort()
}

/**
 * 在目标目录写入临时文件，完成后通过 rename 替换，避免读到部分配置。
 * 自动创建父目录并清理临时文件，保留已有文件的权限。同一路径的写入按调用顺序执行。
 */
export function writeTextFileAtomic(path: string, content: string): Promise<void> {
    const filePath = resolvePath(path)
    const key = process.platform === "win32" ? filePath.toLowerCase() : filePath
    const previous = pendingWrites.get(key) ?? Promise.resolve()
    const operation = previous.catch(() => {}).then(() => writeAtomic(filePath, content))
    const pending = operation.finally(() => {
        if (pendingWrites.get(key) === pending) {
            pendingWrites.delete(key)
        }
    })
    pendingWrites.set(key, pending)
    return pending
}

const pendingWrites = new Map<string, Promise<void>>()

async function writeAtomic(filePath: string, content: string): Promise<void> {
    const directory = dirname(filePath)
    await ensureDirectory(directory)
    let mode = 0o600
    try {
        mode = (await stat(filePath)).mode & 0o777
    } catch (error) {
        if (!isMissing(error)) {
            throw error
        }
    }
    const temporaryPath = join(directory, `.nelvo-${randomUUID()}.tmp`)
    const file = await open(temporaryPath, "wx", mode)
    try {
        try {
            await file.writeFile(content, "utf8")
            await file.sync()
        } finally {
            await file.close()
        }
        await rename(temporaryPath, filePath)
    } finally {
        await rm(temporaryPath, {force: true})
    }
}
