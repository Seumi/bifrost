import { defineTool } from "./definition.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import {
  addPlanComment,
  clearActivePlan,
  commentAuthorSchema,
  deletePlanComment,
  planPhaseSchema,
  planStatusSchema,
  readActivePlan,
  removePlanStep,
  reorderPlanSteps,
  resolvePlanComment,
  setActivePlan,
  summarizePlan,
  updatePlanMeta,
  upsertPlanStep,
} from "@bifrost/engine/application/plan-store";

const stepInputSchema = z.object({
  id: z.string().min(1).max(80).optional().describe("Optional stable step ID; auto-generated if omitted"),
  title: z.string().min(1).max(240).describe("Short imperative step title"),
  phase: planPhaseSchema.optional().describe("Processing phase: linear, stretch, nebula, stars, polish, or custom"),
  status: planStatusSchema.optional().describe("Step status: pending, in_progress, done, skipped, or blocked"),
  rationale: z.string().max(4000).optional().describe("Why this step is planned and the astrophotography reasoning"),
  verifyTip: z.string().max(2000).optional().describe("Practical visual inspection tip for learning and verifying this step (what to look for at 1:1)"),
  targetMetrics: z.string().max(500).optional().describe("Quantitative target or acceptance criterion (e.g. 'Highlight clip < 0.1%, BG spread < 1%')"),
  processHint: z.string().max(160).optional().describe("Suggested PixInsight process/script (e.g. BlurXTerminator, GHS, CurvesTransformation)"),
  targetViewId: z.string().max(160).optional().describe("Associated PixInsight view ID (after this step)"),
  beforeViewId: z.string().max(160).optional().describe("Optional PixInsight view ID before this step for 1-click Before/After learning"),
  historyPosition: z.number().int().min(0).max(4294967295).optional().describe("Optional PixInsight history index associated with this step"),
  notes: z.string().max(4000).optional().describe("Execution results, key parameters, or user notes"),
}).strict();

/**
 * Shared collaborative processing plan & review comment manager for both the AI agent and Bifrost Studio UI.
 * Persists locally under `~/.bifrost/plans/active.json` (or `BIFROST_PLAN_FILE`) and works even when PixInsight is closed.
 */
export function registerPlanTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(
    server,
    bifrost,
    "manage_plan",
    "Create, inspect, update, reorder, and review the active PixInsight processing plan (displayed live in Bifrost Studio's Plan tab). " +
      "Supports sharing overall processing strategy, tracking per-step progress (pending/in_progress/done/skipped/blocked), linking views & history positions, " +
      "and exchanging plan-level or step-level review comments between the user and agent.",
    {
      action: z.enum([
        "get", "set", "update_meta", "upsert_step", "remove_step", "reorder",
        "add_comment", "resolve_comment", "delete_comment", "clear",
      ]).describe("Plan management action"),
      title: z.string().max(240).optional().describe("For 'set'/'update_meta': plan title; for 'upsert_step': step title"),
      target: z.string().max(240).optional().describe("For 'set'/'update_meta': astronomical target or dataset name (e.g. NGC 1499 HOO)"),
      strategy: z.string().max(8000).optional().describe("For 'set'/'update_meta': overall processing philosophy, palette goal, and rationale"),
      activeViewId: z.string().max(160).optional().describe("For 'set'/'update_meta': primary working view ID"),
      preserveComments: z.boolean().optional().describe("For 'set': keep existing plan/step comments when replacing steps"),
      steps: z.array(stepInputSchema).max(64).optional().describe("For 'set': ordered list of processing steps"),
      stepId: z.string().min(1).max(80).optional().describe("For 'upsert_step'/'remove_step'/comment actions: target step ID"),
      phase: planPhaseSchema.optional().describe("For 'upsert_step': phase (linear/stretch/nebula/stars/polish/custom)"),
      status: planStatusSchema.optional().describe("For 'upsert_step': status (pending/in_progress/done/skipped/blocked)"),
      rationale: z.string().max(4000).optional().describe("For 'upsert_step': reasoning behind this step"),
      verifyTip: z.string().max(2000).optional().describe("For 'upsert_step': visual inspection tip for beginners/verification"),
      targetMetrics: z.string().max(500).optional().describe("For 'upsert_step': quantitative acceptance target"),
      processHint: z.string().max(160).optional().describe("For 'upsert_step': PixInsight process or script hint"),
      targetViewId: z.string().max(160).optional().describe("For 'upsert_step': view ID linked to this step"),
      beforeViewId: z.string().max(160).optional().describe("For 'upsert_step': optional view ID prior to this step for Before/After comparison"),
      historyPosition: z.number().int().min(0).max(4294967295).optional().describe("For 'upsert_step': PixInsight history index"),
      notes: z.string().max(4000).optional().describe("For 'upsert_step': execution notes or parameter summary"),
      insertAt: z.number().int().min(0).max(64).optional().describe("For 'upsert_step' (new step): 0-based insertion index"),
      stepIds: z.array(z.string().min(1)).max(64).optional().describe("For 'reorder': desired ordered list of step IDs"),
      text: z.string().max(4000).optional().describe("For 'add_comment': review comment text"),
      author: commentAuthorSchema.optional().describe("For 'add_comment': 'user' or 'agent' (defaults to 'agent' when omitted by model)"),
      commentId: z.string().min(1).max(80).optional().describe("For 'resolve_comment'/'delete_comment': target comment ID"),
      resolved: z.boolean().optional().describe("For 'resolve_comment': mark comment resolved (default true) or reopen (false)"),
    },
    async (args) => {
      try {
        if (args.action === "get") {
          const plan = await readActivePlan();
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        if (args.action === "set") {
          if (!args.title || !args.title.trim()) throw new Error("title is required for action='set'");
          const plan = await setActivePlan({
            title: args.title,
            ...(args.target !== undefined ? { target: args.target } : {}),
            ...(args.strategy !== undefined ? { strategy: args.strategy } : {}),
            ...(args.activeViewId !== undefined ? { activeViewId: args.activeViewId } : {}),
            ...(args.steps !== undefined ? { steps: args.steps } : {}),
            ...(args.preserveComments !== undefined ? { preserveComments: args.preserveComments } : {}),
          });
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        if (args.action === "update_meta") {
          const plan = await updatePlanMeta({
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.target !== undefined ? { target: args.target } : {}),
            ...(args.strategy !== undefined ? { strategy: args.strategy } : {}),
            ...(args.activeViewId !== undefined ? { activeViewId: args.activeViewId } : {}),
          });
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        if (args.action === "upsert_step") {
          const { plan, step, created } = await upsertPlanStep({
            ...(args.stepId !== undefined ? { stepId: args.stepId } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.phase !== undefined ? { phase: args.phase } : {}),
            ...(args.status !== undefined ? { status: args.status } : {}),
            ...(args.rationale !== undefined ? { rationale: args.rationale } : {}),
            ...(args.verifyTip !== undefined ? { verifyTip: args.verifyTip } : {}),
            ...(args.targetMetrics !== undefined ? { targetMetrics: args.targetMetrics } : {}),
            ...(args.processHint !== undefined ? { processHint: args.processHint } : {}),
            ...(args.targetViewId !== undefined ? { targetViewId: args.targetViewId } : {}),
            ...(args.beforeViewId !== undefined ? { beforeViewId: args.beforeViewId } : {}),
            ...(args.historyPosition !== undefined ? { historyPosition: args.historyPosition } : {}),
            ...(args.notes !== undefined ? { notes: args.notes } : {}),
            ...(args.insertAt !== undefined ? { insertAt: args.insertAt } : {}),
          });
          return jsonContent({ plan, step, created, summary: summarizePlan(plan) });
        }

        if (args.action === "remove_step") {
          if (!args.stepId) throw new Error("stepId is required for action='remove_step'");
          const plan = await removePlanStep(args.stepId);
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        if (args.action === "reorder") {
          if (!args.stepIds || args.stepIds.length === 0) throw new Error("stepIds is required for action='reorder'");
          const plan = await reorderPlanSteps(args.stepIds);
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        if (args.action === "add_comment") {
          if (!args.text || !args.text.trim()) throw new Error("text is required for action='add_comment'");
          const { plan, comment } = await addPlanComment({
            text: args.text,
            author: args.author ?? "agent",
            ...(args.stepId !== undefined ? { stepId: args.stepId } : {}),
          });
          return jsonContent({ plan, comment, summary: summarizePlan(plan) });
        }

        if (args.action === "resolve_comment") {
          if (!args.commentId) throw new Error("commentId is required for action='resolve_comment'");
          const plan = await resolvePlanComment({
            commentId: args.commentId,
            ...(args.stepId !== undefined ? { stepId: args.stepId } : {}),
            ...(args.resolved !== undefined ? { resolved: args.resolved } : {}),
          });
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        if (args.action === "delete_comment") {
          if (!args.commentId) throw new Error("commentId is required for action='delete_comment'");
          const plan = await deletePlanComment({
            commentId: args.commentId,
            ...(args.stepId !== undefined ? { stepId: args.stepId } : {}),
          });
          return jsonContent({ plan, summary: summarizePlan(plan) });
        }

        await clearActivePlan();
        return jsonContent({ plan: null, summary: summarizePlan(null) });
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
    false,
    { title: "Manage Processing Plan" },
  );
}
