import { asc, eq, inArray } from 'drizzle-orm';
import type { StageKind } from '@muster/shared';
import type { DB, Tx } from '../../db/client';
import { pipelines, pipelineStages } from '../../db/schema';

type StageDef = { name: string; kind: StageKind; requiredPasses?: number; sendBackTo?: string; separateDuties?: boolean; blockOnOpenBugs?: boolean; skipWhenNoBugs?: boolean; color: string };

/** Spec Appendix B ("Software QA" reproduces the team's spreadsheet) plus a simple flow. */
export const TEMPLATES: { name: string; description: string; isDefault: boolean; stages: StageDef[] }[] = [
  {
    name: 'Software QA',
    description: 'Development → Delivery → QA (two testers) → Bug Fix → Final Approval',
    isDefault: true,
    stages: [
      { name: 'Development', kind: 'work', color: '#8b5cf6' },
      { name: 'Delivery', kind: 'review', sendBackTo: 'Development', color: '#60a5fa' },
      { name: 'QA Testing', kind: 'qa', requiredPasses: 2, sendBackTo: 'Development', separateDuties: true, color: '#f59e0b' },
      { name: 'Bug Fix', kind: 'work', skipWhenNoBugs: true, color: '#f87171' },
      { name: 'Final Approval', kind: 'approval', sendBackTo: 'Development', blockOnOpenBugs: true, color: '#34d399' },
      { name: 'Done', kind: 'done', color: '#a3e635' },
    ],
  },
  {
    name: 'Simple',
    description: 'Work → Review → Done',
    isDefault: false,
    stages: [
      { name: 'Work', kind: 'work', color: '#8b5cf6' },
      { name: 'Review', kind: 'review', sendBackTo: 'Work', color: '#60a5fa' },
      { name: 'Done', kind: 'done', color: '#a3e635' },
    ],
  },
];

/** Gives an organization its starter pipelines the first time it needs one. Idempotent. */
export async function ensurePipelines(db: DB | Tx, orgId: string) {
  const existing = await db.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.orgId, orgId)).limit(1);
  if (existing.length) return;
  for (const t of TEMPLATES) {
    const [p] = await db.insert(pipelines).values({ orgId, name: t.name, description: t.description, isDefault: t.isDefault }).returning({ id: pipelines.id });
    const rows = await db.insert(pipelineStages).values(t.stages.map((s, i) => ({
      pipelineId: p!.id, name: s.name, kind: s.kind, position: i + 1, requiredPasses: s.requiredPasses ?? 1,
      canSendBack: !!s.sendBackTo, separateDuties: !!s.separateDuties, blockOnOpenBugs: !!s.blockOnOpenBugs, skipWhenNoBugs: !!s.skipWhenNoBugs, color: s.color,
    }))).returning({ id: pipelineStages.id, name: pipelineStages.name });
    const byName = new Map(rows.map((r) => [r.name, r.id]));
    for (const s of t.stages) {
      if (s.sendBackTo) await db.update(pipelineStages).set({ sendBackToId: byName.get(s.sendBackTo)! }).where(eq(pipelineStages.id, byName.get(s.name)!));
    }
  }
}

export async function stagesOf(db: DB | Tx, pipelineIds: string[]) {
  if (!pipelineIds.length) return [];
  return db.select({
    id: pipelineStages.id, pipelineId: pipelineStages.pipelineId, name: pipelineStages.name, position: pipelineStages.position,
    kind: pipelineStages.kind, requiredPasses: pipelineStages.requiredPasses, color: pipelineStages.color,
    canSendBack: pipelineStages.canSendBack, sendBackToId: pipelineStages.sendBackToId, defaultAssigneeId: pipelineStages.defaultAssigneeId,
    separateDuties: pipelineStages.separateDuties, blockOnOpenBugs: pipelineStages.blockOnOpenBugs, skipWhenNoBugs: pipelineStages.skipWhenNoBugs,
  }).from(pipelineStages).where(inArray(pipelineStages.pipelineId, pipelineIds)).orderBy(asc(pipelineStages.position));
}
