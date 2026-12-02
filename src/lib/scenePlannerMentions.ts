import { isReferenceablePath, rankMentionCandidates, type ReferenceFile } from './fileMentions'

export interface PlannerMentionAction {
  kind: 'action'
  id: string
  label: string
  description: string
  prompt?: string
}

export interface PlannerMentionFile extends ReferenceFile {
  kind: 'file'
}

export interface PlannerMentionSubagent {
  kind: 'subagent'
  id: string
  label: string
  description: string
}

export type PlannerMentionOption = PlannerMentionAction | PlannerMentionFile | PlannerMentionSubagent

export const PLANNER_MENTION_SUBAGENTS: PlannerMentionSubagent[] = [
  { kind: 'subagent', id: 'plan', label: 'Scene Plan', description: 'Process this message as a scene-planning specialist.' },
  { kind: 'subagent', id: 'characters', label: 'Characters', description: 'Process this message as a character specialist.' },
  { kind: 'subagent', id: 'clothing', label: 'Physical Detail', description: 'Process this message as a physical-detail specialist.' },
  { kind: 'subagent', id: 'speech', label: 'Dialogue', description: 'Process this message as a dialogue specialist.' },
  { kind: 'subagent', id: 'plot', label: 'Plot Continuity', description: 'Process this message as a plot-continuity specialist.' },
  { kind: 'subagent', id: 'prose', label: 'Prose Writer', description: 'Process this message as the prose writer.' },
]

export const PLANNER_MENTION_ACTIONS: PlannerMentionAction[] = [
  {
    kind: 'action',
    id: 'plan-next-scene',
    label: 'Plan the next scene',
    description: 'Ask the planner for a complete scene plan.',
    prompt: 'What should happen next?',
  },
  {
    kind: 'action',
    id: 'outline-beats',
    label: 'Outline three beats',
    description: 'Ask for three concrete scene beats.',
    prompt: 'Outline three beats for the next scene.',
  },
  {
    kind: 'action',
    id: 'raise-stakes',
    label: 'Raise the stakes',
    description: 'Ask for a stronger source of conflict.',
    prompt: 'What conflict would raise the stakes?',
  },
  {
    kind: 'action',
    id: 'draft-scene',
    label: 'Draft this scene',
    description: 'Switch to the drafter for the approved or current plan.',
    prompt: 'Draft the next scene from the current plan.',
  },
  {
    kind: 'action',
    id: 'characters',
    label: 'Open characters',
    description: 'Open the character reference dialog.',
  },
]

export function plannerMentionOptions(
  files: ReferenceFile[],
  query: string,
  _currentPath?: string | null,
): PlannerMentionOption[] {
  void _currentPath
  const q = query.trim().toLowerCase()
  const uniqueFiles = new Map<string, PlannerMentionFile>()
  for (const file of files) {
    if (isReferenceablePath(file.path) && !uniqueFiles.has(file.path)) {
      uniqueFiles.set(file.path, { ...file, kind: 'file' })
    }
  }
  const fileOptions = rankMentionCandidates(
    [...uniqueFiles.values()].filter((file) => file.path.toLowerCase().endsWith('.md')),
    q,
    (file) => [file.name, file.path],
  )
  const actionOptions = rankMentionCandidates(PLANNER_MENTION_ACTIONS, q, (action) => [action.id, action.label, action.description])
  const subagentOptions = rankMentionCandidates(PLANNER_MENTION_SUBAGENTS, q, (agent) => [agent.id, agent.label, agent.description])
  return [...subagentOptions, ...actionOptions, ...fileOptions]
}
