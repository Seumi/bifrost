import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { resolveBifrostConfig } from "../bifrost/config.js";

export const PLAN_PHASES = ["linear", "stretch", "nebula", "stars", "polish", "custom"] as const;
export const PLAN_STATUSES = ["pending", "in_progress", "done", "skipped", "blocked"] as const;
export const COMMENT_AUTHORS = ["user", "agent"] as const;

export const planPhaseSchema = z.enum(PLAN_PHASES);
export const planStatusSchema = z.enum(PLAN_STATUSES);
export const commentAuthorSchema = z.enum(COMMENT_AUTHORS);

export const planCommentSchema = z.object({
  id: z.string().min(1),
  author: commentAuthorSchema,
  text: z.string().min(1).max(4000),
  resolved: z.boolean().default(false),
  createdAt: z.string().min(1),
}).strict();

export const planStepSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(240),
  phase: planPhaseSchema.default("custom"),
  status: planStatusSchema.default("pending"),
  rationale: z.string().max(4000).optional(),
  verifyTip: z.string().max(2000).optional(),
  targetMetrics: z.string().max(500).optional(),
  processHint: z.string().max(160).optional(),
  targetViewId: z.string().max(160).optional(),
  beforeViewId: z.string().max(160).optional(),
  historyPosition: z.number().int().min(0).max(4294967295).optional(),
  notes: z.string().max(4000).optional(),
  comments: z.array(planCommentSchema).default([]),
  updatedAt: z.string().min(1),
}).strict();

export const processingPlanSchema = z.object({
  revision: z.number().int().nonnegative(),
  id: z.string().min(1),
  title: z.string().min(1).max(240),
  target: z.string().max(240).optional(),
  strategy: z.string().max(8000).default(""),
  activeViewId: z.string().max(160).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  comments: z.array(planCommentSchema).default([]),
  steps: z.array(planStepSchema).default([]),
}).strict();

export type PlanPhase = z.infer<typeof planPhaseSchema>;
export type PlanStepStatus = z.infer<typeof planStatusSchema>;
export type CommentAuthor = z.infer<typeof commentAuthorSchema>;
export type PlanComment = z.infer<typeof planCommentSchema>;
export type PlanStep = z.infer<typeof planStepSchema>;
export type ProcessingPlan = z.infer<typeof processingPlanSchema>;

export interface PlanSummary {
  total: number;
  done: number;
  inProgress: number;
  pending: number;
  skipped: number;
  blocked: number;
  percent: number;
  totalComments: number;
  unresolvedComments: number;
}

export interface PlanStepInput {
  id?: string;
  title: string;
  phase?: PlanPhase;
  status?: PlanStepStatus;
  rationale?: string;
  verifyTip?: string;
  targetMetrics?: string;
  processHint?: string;
  targetViewId?: string;
  beforeViewId?: string;
  historyPosition?: number;
  notes?: string;
}

export function resolvePlanFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.BIFROST_PLAN_FILE?.trim();
  if (explicit) return resolve(explicit);
  const { homeDir } = resolveBifrostConfig(env);
  return join(homeDir, "plans", "active.json");
}

export function summarizePlan(plan: ProcessingPlan | null): PlanSummary {
  if (!plan) {
    return { total: 0, done: 0, inProgress: 0, pending: 0, skipped: 0, blocked: 0, percent: 0, totalComments: 0, unresolvedComments: 0 };
  }
  let done = 0;
  let inProgress = 0;
  let pending = 0;
  let skipped = 0;
  let blocked = 0;
  let totalComments = plan.comments.length;
  let unresolvedComments = plan.comments.filter((c) => !c.resolved).length;

  for (const step of plan.steps) {
    if (step.status === "done") done += 1;
    else if (step.status === "in_progress") inProgress += 1;
    else if (step.status === "skipped") skipped += 1;
    else if (step.status === "blocked") blocked += 1;
    else pending += 1;
    totalComments += step.comments.length;
    unresolvedComments += step.comments.filter((c) => !c.resolved).length;
  }

  const total = plan.steps.length;
  const completed = done + skipped;
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { total, done, inProgress, pending, skipped, blocked, percent, totalComments, unresolvedComments };
}

function nowIso(): string {
  return new Date().toISOString();
}

function shortId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`;
}

async function writePlanAtomic(filePath: string, plan: ProcessingPlan): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  try {
    await rename(tmpPath, filePath);
  } catch (err) {
    try { await unlink(tmpPath); } catch {}
    throw err;
  }
}

export async function readActivePlan(env: NodeJS.ProcessEnv = process.env): Promise<ProcessingPlan | null> {
  const filePath = resolvePlanFilePath(env);
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed) return null;
    return processingPlanSchema.parse(parsed);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function setActivePlan(
  input: {
    title: string;
    target?: string;
    strategy?: string;
    activeViewId?: string;
    steps?: PlanStepInput[];
    preserveComments?: boolean;
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProcessingPlan> {
  const existing = await readActivePlan(env);
  const ts = nowIso();
  const existingStepComments = new Map<string, PlanComment[]>();
  if (input.preserveComments && existing) {
    for (const st of existing.steps) existingStepComments.set(st.id, st.comments);
  }

  const steps: PlanStep[] = (input.steps ?? []).map((s) => {
    const id = s.id?.trim() || shortId("step");
    return planStepSchema.parse({
      id,
      title: s.title.trim(),
      phase: s.phase ?? "custom",
      status: s.status ?? "pending",
      ...(s.rationale !== undefined && s.rationale !== "" ? { rationale: s.rationale } : {}),
      ...(s.verifyTip !== undefined && s.verifyTip !== "" ? { verifyTip: s.verifyTip } : {}),
      ...(s.targetMetrics !== undefined && s.targetMetrics !== "" ? { targetMetrics: s.targetMetrics } : {}),
      ...(s.processHint !== undefined && s.processHint !== "" ? { processHint: s.processHint } : {}),
      ...(s.targetViewId !== undefined && s.targetViewId !== "" ? { targetViewId: s.targetViewId } : {}),
      ...(s.beforeViewId !== undefined && s.beforeViewId !== "" ? { beforeViewId: s.beforeViewId } : {}),
      ...(s.historyPosition !== undefined ? { historyPosition: s.historyPosition } : {}),
      ...(s.notes !== undefined && s.notes !== "" ? { notes: s.notes } : {}),
      comments: existingStepComments.get(id) ?? [],
      updatedAt: ts,
    });
  });

  const plan: ProcessingPlan = processingPlanSchema.parse({
    revision: (existing?.revision ?? 0) + 1,
    id: existing?.id ?? shortId("plan"),
    title: input.title.trim(),
    ...(input.target !== undefined && input.target !== "" ? { target: input.target } : {}),
    strategy: input.strategy ?? "",
    ...(input.activeViewId !== undefined && input.activeViewId !== "" ? { activeViewId: input.activeViewId } : {}),
    createdAt: existing?.createdAt ?? ts,
    updatedAt: ts,
    comments: input.preserveComments && existing ? existing.comments : [],
    steps,
  });

  await writePlanAtomic(resolvePlanFilePath(env), plan);
  return plan;
}

export async function updatePlanMeta(
  patch: { title?: string; target?: string; strategy?: string; activeViewId?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProcessingPlan> {
  const existing = await readActivePlan(env);
  if (!existing) {
    return setActivePlan({
      title: patch.title?.trim() || "Astrophotography Processing Plan",
      ...(patch.target !== undefined ? { target: patch.target } : {}),
      ...(patch.strategy !== undefined ? { strategy: patch.strategy } : {}),
      ...(patch.activeViewId !== undefined ? { activeViewId: patch.activeViewId } : {}),
      steps: [],
    }, env);
  }
  const next: ProcessingPlan = processingPlanSchema.parse({
    ...existing,
    revision: existing.revision + 1,
    title: patch.title !== undefined && patch.title.trim() ? patch.title.trim() : existing.title,
    target: patch.target !== undefined ? (patch.target || undefined) : existing.target,
    strategy: patch.strategy !== undefined ? patch.strategy : existing.strategy,
    activeViewId: patch.activeViewId !== undefined ? (patch.activeViewId || undefined) : existing.activeViewId,
    updatedAt: nowIso(),
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return next;
}

export async function upsertPlanStep(
  patch: {
    stepId?: string;
    title?: string;
    phase?: PlanPhase;
    status?: PlanStepStatus;
    rationale?: string;
    verifyTip?: string;
    targetMetrics?: string;
    processHint?: string;
    targetViewId?: string;
    beforeViewId?: string;
    historyPosition?: number;
    notes?: string;
    insertAt?: number;
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ plan: ProcessingPlan; step: PlanStep; created: boolean }> {
  let plan = await readActivePlan(env);
  const ts = nowIso();
  if (!plan) {
    plan = await setActivePlan({ title: "Astrophotography Processing Plan", strategy: "", steps: [] }, env);
  }

  const idx = patch.stepId ? plan.steps.findIndex((s) => s.id === patch.stepId) : -1;
  let step: PlanStep;
  let created = false;
  const steps = [...plan.steps];

  if (idx >= 0) {
    const prev = steps[idx]!;
    step = planStepSchema.parse({
      ...prev,
      title: patch.title !== undefined && patch.title.trim() ? patch.title.trim() : prev.title,
      phase: patch.phase ?? prev.phase,
      status: patch.status ?? prev.status,
      rationale: patch.rationale !== undefined ? (patch.rationale || undefined) : prev.rationale,
      verifyTip: patch.verifyTip !== undefined ? (patch.verifyTip || undefined) : prev.verifyTip,
      targetMetrics: patch.targetMetrics !== undefined ? (patch.targetMetrics || undefined) : prev.targetMetrics,
      processHint: patch.processHint !== undefined ? (patch.processHint || undefined) : prev.processHint,
      targetViewId: patch.targetViewId !== undefined ? (patch.targetViewId || undefined) : prev.targetViewId,
      beforeViewId: patch.beforeViewId !== undefined ? (patch.beforeViewId || undefined) : prev.beforeViewId,
      historyPosition: patch.historyPosition !== undefined ? patch.historyPosition : prev.historyPosition,
      notes: patch.notes !== undefined ? (patch.notes || undefined) : prev.notes,
      updatedAt: ts,
    });
    steps[idx] = step;
  } else {
    if (!patch.title || !patch.title.trim()) {
      throw new Error("title is required when creating a new plan step");
    }
    created = true;
    step = planStepSchema.parse({
      id: patch.stepId?.trim() || shortId("step"),
      title: patch.title.trim(),
      phase: patch.phase ?? "custom",
      status: patch.status ?? "pending",
      ...(patch.rationale ? { rationale: patch.rationale } : {}),
      ...(patch.verifyTip ? { verifyTip: patch.verifyTip } : {}),
      ...(patch.targetMetrics ? { targetMetrics: patch.targetMetrics } : {}),
      ...(patch.processHint ? { processHint: patch.processHint } : {}),
      ...(patch.targetViewId ? { targetViewId: patch.targetViewId } : {}),
      ...(patch.beforeViewId ? { beforeViewId: patch.beforeViewId } : {}),
      ...(patch.historyPosition !== undefined ? { historyPosition: patch.historyPosition } : {}),
      ...(patch.notes ? { notes: patch.notes } : {}),
      comments: [],
      updatedAt: ts,
    });
    if (patch.insertAt !== undefined && patch.insertAt >= 0 && patch.insertAt <= steps.length) {
      steps.splice(patch.insertAt, 0, step);
    } else {
      steps.push(step);
    }
  }

  const next: ProcessingPlan = processingPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: ts,
    steps,
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return { plan: next, step, created };
}

export async function removePlanStep(stepId: string, env: NodeJS.ProcessEnv = process.env): Promise<ProcessingPlan> {
  const plan = await readActivePlan(env);
  if (!plan) throw new Error("No active processing plan exists");
  const steps = plan.steps.filter((s) => s.id !== stepId);
  if (steps.length === plan.steps.length) throw new Error(`Plan step not found: ${stepId}`);
  const next: ProcessingPlan = processingPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: nowIso(),
    steps,
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return next;
}

export async function reorderPlanSteps(stepIds: string[], env: NodeJS.ProcessEnv = process.env): Promise<ProcessingPlan> {
  const plan = await readActivePlan(env);
  if (!plan) throw new Error("No active processing plan exists");
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const ordered: PlanStep[] = [];
  const seen = new Set<string>();
  for (const id of stepIds) {
    const found = byId.get(id);
    if (found && !seen.has(id)) {
      ordered.push(found);
      seen.add(id);
    }
  }
  for (const s of plan.steps) {
    if (!seen.has(s.id)) ordered.push(s);
  }
  const next: ProcessingPlan = processingPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: nowIso(),
    steps: ordered,
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return next;
}

export async function addPlanComment(
  input: { text: string; author?: CommentAuthor; stepId?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ plan: ProcessingPlan; comment: PlanComment }> {
  const plan = await readActivePlan(env);
  if (!plan) throw new Error("No active processing plan exists");
  const text = input.text.trim();
  if (!text) throw new Error("Comment text must be non-empty");
  const comment: PlanComment = planCommentSchema.parse({
    id: shortId("cmt"),
    author: input.author ?? "user",
    text,
    resolved: false,
    createdAt: nowIso(),
  });

  let comments = plan.comments;
  let steps = plan.steps;
  if (input.stepId) {
    const idx = plan.steps.findIndex((s) => s.id === input.stepId);
    if (idx < 0) throw new Error(`Plan step not found: ${input.stepId}`);
    steps = [...plan.steps];
    const target = steps[idx]!;
    steps[idx] = { ...target, comments: [...target.comments, comment], updatedAt: comment.createdAt };
  } else {
    comments = [...plan.comments, comment];
  }

  const next: ProcessingPlan = processingPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: comment.createdAt,
    comments,
    steps,
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return { plan: next, comment };
}

export async function resolvePlanComment(
  input: { commentId: string; stepId?: string; resolved?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProcessingPlan> {
  const plan = await readActivePlan(env);
  if (!plan) throw new Error("No active processing plan exists");
  const targetState = input.resolved ?? true;
  let found = false;

  const updateList = (list: PlanComment[]) =>
    list.map((c) => {
      if (c.id === input.commentId) {
        found = true;
        return { ...c, resolved: targetState };
      }
      return c;
    });

  const comments = input.stepId ? plan.comments : updateList(plan.comments);
  const steps = plan.steps.map((s) => {
    if (input.stepId && s.id !== input.stepId) return s;
    if (!input.stepId && found) return s;
    const updated = updateList(s.comments);
    return updated === s.comments ? s : { ...s, comments: updated };
  });

  if (!found) throw new Error(`Comment not found: ${input.commentId}`);
  const next: ProcessingPlan = processingPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: nowIso(),
    comments,
    steps,
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return next;
}

export async function deletePlanComment(
  input: { commentId: string; stepId?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProcessingPlan> {
  const plan = await readActivePlan(env);
  if (!plan) throw new Error("No active processing plan exists");
  let removed = false;

  const filterList = (list: PlanComment[]) => {
    const out = list.filter((c) => c.id !== input.commentId);
    if (out.length !== list.length) removed = true;
    return out;
  };

  const comments = input.stepId ? plan.comments : filterList(plan.comments);
  const steps = plan.steps.map((s) => {
    if (input.stepId && s.id !== input.stepId) return s;
    return { ...s, comments: filterList(s.comments) };
  });

  if (!removed) throw new Error(`Comment not found: ${input.commentId}`);
  const next: ProcessingPlan = processingPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: nowIso(),
    comments,
    steps,
  });
  await writePlanAtomic(resolvePlanFilePath(env), next);
  return next;
}

export async function clearActivePlan(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const filePath = resolvePlanFilePath(env);
  try {
    await unlink(filePath);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") return;
    throw err;
  }
}
