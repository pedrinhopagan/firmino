import { SparklesIcon } from "@heroicons/react/16/solid"
import type { SkillSummary } from "@src/shared/skill"

const slashPattern = /(?:^|\s)\/(\S*)$/
const skillTokenPattern = /(?<!\S)\/(?:skill:)?([a-z0-9][a-z0-9_-]*)(?=\s|$)/gi

export interface SlashMatch {
  word: string
  start: number
  end: number
}

export function chatSlash(text: string, caret = text.length): SlashMatch | null {
  const match = slashPattern.exec(text.slice(0, caret))

  if (match?.[1] === undefined) {
    return null
  }

  return { word: match[1], start: caret - match[1].length - 1, end: caret }
}

function matchRank(skill: SkillSummary, query: string) {
  const name = skill.name.toLowerCase()

  if (name.startsWith(query)) {
    return 0
  }

  if (name.includes(query)) {
    return 1
  }

  if (skill.description.toLowerCase().includes(query)) {
    return 2
  }

  return -1
}

const pinnedSkill = "empirical"

function pinFirst(skills: SkillSummary[]) {
  return skills.toSorted((first, second) => Number(second.name.toLowerCase() === pinnedSkill) - Number(first.name.toLowerCase() === pinnedSkill))
}

export function filterSkills(skills: SkillSummary[], word: string) {
  const query = word.replace(/^skill:/i, "").toLowerCase()

  if (!query) {
    return pinFirst(skills)
  }

  return pinFirst(skills
    .map((skill) => ({ skill, rank: matchRank(skill, query) }))
    .filter((item) => item.rank >= 0)
    .toSorted((first, second) => first.rank - second.rank || first.skill.name.localeCompare(second.skill.name))
    .map((item) => item.skill))
}

export function applySkill(text: string, slash: SlashMatch, name: string) {
  const token = `/${name} `

  return {
    text: text.slice(0, slash.start) + token + text.slice(slash.end),
    caret: slash.start + token.length,
  }
}

function splitSkillTokens(text: string, knownSkills: ReadonlySet<string>) {
  const segments: { text: string; start: number; isSkill: boolean }[] = []
  let start = 0

  for (const match of text.matchAll(skillTokenPattern)) {
    const slug = match[1]?.toLowerCase()

    if (!slug || !knownSkills.has(slug)) {
      continue
    }

    if (match.index > start) {
      segments.push({ text: text.slice(start, match.index), start, isSkill: false })
    }

    segments.push({ text: match[0], start: match.index, isSkill: true })
    start = match.index + match[0].length
  }

  if (start < text.length) {
    segments.push({ text: text.slice(start), start, isSkill: false })
  }

  return segments
}

export function SkillText({ text, knownSkills }: { text: string; knownSkills: ReadonlySet<string> }) {
  if (knownSkills.size === 0 || !text.includes("/")) {
    return <>{text}</>
  }

  return (
    <>
      {splitSkillTokens(text, knownSkills).map((segment) => (segment.isSkill
        ? (
            <span key={segment.start} className="inline-flex items-center gap-1 rounded-sm bg-foreground/10 px-1 py-px align-baseline font-medium">
              <SparklesIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
              {segment.text}
            </span>
          )
        : <span key={segment.start}>{segment.text}</span>))}
    </>
  )
}

function statusText(pending: boolean, error: Error | null, count: number) {
  if (error) {
    return "Não foi possível carregar as skills."
  }

  if (pending) {
    return "Carregando skills…"
  }

  if (count === 0) {
    return "Nenhuma skill encontrada."
  }

  return undefined
}

export function SkillMenu({ id, skills, highlighted, pending, error, onHighlight, onPick }: {
  id: string
  skills: SkillSummary[]
  highlighted: number
  pending: boolean
  error: Error | null
  onHighlight: (index: number) => void
  onPick: (skill: SkillSummary) => void
}) {
  const status = statusText(pending, error, skills.length)

  return (
    <div id={id} role="listbox" aria-label="Skills" className="absolute right-0 bottom-full left-0 z-20 mb-2 max-h-64 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-1 text-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)]" onMouseDown={(event) => event.preventDefault()}>
      {skills.map((skill, index) => (
        <div
          key={skill.name}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === highlighted}
          ref={(node) => {
            if (index === highlighted) {
              node?.scrollIntoView({ block: "nearest" })
            }
          }}
        >
          <button
            type="button"
            tabIndex={-1}
            className={`flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-150 ${index === highlighted ? "bg-accent text-foreground" : "text-foreground hover:bg-accent"}`}
            onMouseEnter={() => onHighlight(index)}
            onClick={() => onPick(skill)}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate text-xs font-medium">/{skill.name}</span>
            </span>
            {skill.description && <span className="truncate pl-5 text-2xs text-muted-foreground">{skill.description}</span>}
          </button>
        </div>
      ))}
      {status && <p className="m-0 px-2 py-1.5 text-xs text-muted-foreground" role="status">{status}</p>}
    </div>
  )
}
