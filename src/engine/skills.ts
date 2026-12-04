import { readdirSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { z } from "zod"
import type { ProviderAccount } from "@src/shared/conversation"
import type { SkillSummary } from "@src/shared/skill"

const frontmatterPattern = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const skillInvocationPattern = /(?<!\S)\/(?:skill:)?([a-z0-9][a-z0-9_-]*)(?=\s|$)/gi
const skillFrontmatter = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().default(""),
})

export interface DiscoveredSkill extends SkillSummary {
  baseDir: string
  filePath: string
  body: string
}

function readUtf8(path: string) {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

function resolveRealPath(path: string) {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

function listEntries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
}

function parseFrontmatter(yaml: string) {
  try {
    const parsed = skillFrontmatter.safeParse(Bun.YAML.parse(yaml))

    if (!parsed.success) {
      return undefined
    }

    return parsed.data
  } catch {
    return undefined
  }
}

function parseSkillFile(filePath: string, fallbackName: string): DiscoveredSkill | undefined {
  const raw = readUtf8(filePath)

  if (!raw) {
    return undefined
  }

  const match = frontmatterPattern.exec(raw)
  const frontmatter = match?.[1] ? parseFrontmatter(match[1]) : undefined
  const body = (match ? raw.slice(match[0].length) : raw).trim()

  return {
    name: frontmatter?.name ?? fallbackName,
    description: frontmatter?.description ?? "",
    baseDir: dirname(filePath),
    filePath,
    body,
  }
}

function skillDirectories(account?: Pick<ProviderAccount, "provider" | "home">) {
  const roots = [join(homedir(), ".agents", "skills")]

  if (account) {
    const folder = account.provider === "claude" ? ".claude" : ".codex"
    roots.push(join(account.home ?? join(homedir(), folder), "skills"))
  }

  return [...new Set(roots.map((root) => resolve(root)))]
}

export function discoverSkills(account?: Pick<ProviderAccount, "provider" | "home">): DiscoveredSkill[] {
  const seenDirs = new Set<string>()
  const seenNames = new Set<string>()
  const skills: DiscoveredSkill[] = []

  for (const root of skillDirectories(account)) {
    for (const entry of listEntries(root)) {
      if (entry.name.startsWith(".")) {
        continue
      }

      const realDir = resolveRealPath(join(root, entry.name))

      if (!realDir || seenDirs.has(realDir)) {
        continue
      }

      const skill = parseSkillFile(join(realDir, "SKILL.md"), entry.name)

      if (!skill) {
        continue
      }

      const key = skill.name.toLowerCase()

      if (seenNames.has(key)) {
        continue
      }

      seenDirs.add(realDir)
      seenNames.add(key)
      skills.push(skill)
    }
  }

  return skills.toSorted((first, second) => first.name.localeCompare(second.name))
}

function formatSkillBlock(skill: DiscoveredSkill) {
  return `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${skill.body}\n</skill>`
}

export function expandSkills(text: string, skills: DiscoveredSkill[]) {
  const byName = new Map(skills.map((skill) => [skill.name.toLowerCase(), skill]))
  const parts: string[] = []
  let cursor = 0
  let matched = false

  for (const match of text.matchAll(skillInvocationPattern)) {
    const slug = match[1]?.toLowerCase()
    const skill = slug ? byName.get(slug) : undefined

    if (!skill) {
      continue
    }

    matched = true
    const before = text.slice(cursor, match.index).trim()

    if (before) {
      parts.push(before)
    }

    parts.push(formatSkillBlock(skill))
    cursor = match.index + match[0].length
  }

  if (!matched) {
    return text
  }

  const after = text.slice(cursor).trim()

  if (after) {
    parts.push(after)
  }

  return parts.join("\n\n")
}
