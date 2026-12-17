// Renderer for Bifrost Studio's collaborative Processing Plan & Review tab.
import type { StudioStrings } from "./i18n.js";
import {
  escapeHtml,
  type DensityMode,
  type PlanComment,
  type PlanPhase,
  type PlanStep,
  type PlanStepStatus,
  type PlanSummary,
  type ProcessingPlan,
} from "./types.js";

const PHASES: PlanPhase[] = ["linear", "stretch", "nebula", "stars", "polish", "custom"];
const STATUSES: PlanStepStatus[] = ["pending", "in_progress", "done", "skipped", "blocked"];

export interface PlanUiState {
  editingMeta: boolean;
  addingStep: boolean;
  editingStepId: string | null;
  openCommentStepIds: Set<string>;
  confirmClear: boolean;
}

function fmtShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

function statusSymbol(status: PlanStepStatus): string {
  if (status === "done") return "✓";
  if (status === "in_progress") return "▶";
  if (status === "skipped") return "–";
  if (status === "blocked") return "!";
  return "";
}

function renderCommentItem(c: PlanComment, t: StudioStrings, stepId?: string): string {
  const authorLabel = c.author === "user" ? t.planAuthorUser : t.planAuthorAgent;
  const authorCls = c.author === "user" ? "cmt-author-user" : "cmt-author-agent";
  const stepAttr = stepId ? ` data-step-id="${escapeHtml(stepId)}"` : "";
  return `<div class="plan-comment${c.resolved ? " resolved" : ""}">
    <div class="plan-comment-head">
      <span class="cmt-author ${authorCls}">${escapeHtml(authorLabel)}</span>
      <span class="muted mono">${escapeHtml(fmtShortTime(c.createdAt))}</span>
      <div class="topbar-spacer"></div>
      <button type="button" class="mini-pill" data-plan-act="toggle-comment" data-comment-id="${escapeHtml(c.id)}" data-resolved="${c.resolved ? "true" : "false"}"${stepAttr}>${escapeHtml(c.resolved ? t.planReopenBtn : t.planResolveBtn)}</button>
      <button type="button" class="mini-pill" data-plan-act="delete-comment" data-comment-id="${escapeHtml(c.id)}"${stepAttr}>×</button>
    </div>
    <div class="plan-comment-text">${escapeHtml(c.text)}</div>
  </div>`;
}

function phaseColor(phase: PlanPhase): string {
  if (phase === "linear") return "#469CE0";
  if (phase === "stretch") return "#EAB34B";
  if (phase === "nebula") return "#E05D5D";
  if (phase === "stars") return "#46B89A";
  if (phase === "polish") return "#A78BFA";
  return "#94A3B8";
}

function statusColor(status: PlanStepStatus): string {
  if (status === "done") return "#46B89A";
  if (status === "in_progress") return "#469CE0";
  if (status === "blocked") return "#E05D5D";
  if (status === "skipped") return "#64748B";
  return "#94A3B8";
}

function renderStepEditor(
  step: Partial<PlanStep> | null,
  t: StudioStrings,
  defaultViewId: string | null,
): string {
  const isNew = !step?.id;
  const phase = step?.phase ?? "nebula";
  const status = step?.status ?? "pending";

  return `<form class="plan-editor" data-plan-form="${isNew ? "new-step" : "edit-step"}"${step?.id ? ` data-step-id="${escapeHtml(step.id)}"` : ""}>
    <div class="plan-form-row">
      <label class="plan-field grow">
        <span>${escapeHtml(t.planFieldTitle)}</span>
        <input type="text" name="title" required maxlength="240" value="${escapeHtml(step?.title ?? "")}" placeholder="${escapeHtml(t.planStepTitlePlaceholder)}"/>
      </label>
      <div class="plan-field">
        <span>${escapeHtml(t.planFieldPhase)}</span>
        <input type="hidden" name="phase" value="${phase}"/>
        <button type="button" class="dd-trigger dd-form-trigger" data-dd-trigger="form-phase" data-value="${phase}">
          <span class="dd-dot" style="background:${phaseColor(phase)}"></span>
          <span class="dd-label">${escapeHtml(t.planPhaseLabels[phase])}</span>
          <svg class="dd-chev" viewBox="0 0 12 12" aria-hidden="true"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>
        </button>
      </div>
      <div class="plan-field">
        <span>${escapeHtml(t.planFieldStatus)}</span>
        <input type="hidden" name="status" value="${status}"/>
        <button type="button" class="dd-trigger dd-form-trigger" data-dd-trigger="form-status" data-value="${status}">
          <span class="dd-dot" style="background:${statusColor(status)}"></span>
          <span class="dd-label">${escapeHtml(t.planStatusLabels[status])}</span>
          <svg class="dd-chev" viewBox="0 0 12 12" aria-hidden="true"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>
        </button>
      </div>
    </div>
    <div class="plan-form-row">
      <label class="plan-field grow">
        <span>${escapeHtml(t.planFieldProcess)}</span>
        <input type="text" name="processHint" maxlength="160" value="${escapeHtml(step?.processHint ?? "")}" placeholder="CurvesTransformation / PixelMath / GHS"/>
      </label>
      <label class="plan-field grow">
        <span>${escapeHtml(t.planFieldView)}</span>
        <input type="text" name="targetViewId" maxlength="160" value="${escapeHtml(step?.targetViewId ?? (isNew ? (defaultViewId ?? "") : ""))}" placeholder="ViewId"/>
      </label>
    </div>
    <div class="plan-form-row">
      <label class="plan-field grow">
        <span>${escapeHtml(t.planFieldBeforeView)}</span>
        <input type="text" name="beforeViewId" maxlength="160" value="${escapeHtml(step?.beforeViewId ?? "")}" placeholder="BeforeViewId"/>
      </label>
      <label class="plan-field grow">
        <span>${escapeHtml(t.planFieldTargetMetrics)}</span>
        <input type="text" name="targetMetrics" maxlength="500" value="${escapeHtml(step?.targetMetrics ?? "")}" placeholder="Clip < 0.1%, BG spread < 1%"/>
      </label>
    </div>
    <label class="plan-field">
      <span>${escapeHtml(t.planFieldRationale)}</span>
      <textarea name="rationale" rows="2" maxlength="4000">${escapeHtml(step?.rationale ?? "")}</textarea>
    </label>
    <label class="plan-field">
      <span>${escapeHtml(t.planFieldVerifyTip)}</span>
      <textarea name="verifyTip" rows="2" maxlength="2000">${escapeHtml(step?.verifyTip ?? "")}</textarea>
    </label>
    <label class="plan-field">
      <span>${escapeHtml(t.planFieldNotes)}</span>
      <textarea name="notes" rows="2" maxlength="4000">${escapeHtml(step?.notes ?? "")}</textarea>
    </label>
    <div class="plan-form-actions">
      <button type="submit" class="btn primary">${escapeHtml(t.planSaveBtn)}</button>
      <button type="button" class="btn" data-plan-act="cancel-edit">${escapeHtml(t.planCancelBtn)}</button>
    </div>
  </form>`;
}

function renderStepCard(
  step: PlanStep,
  index: number,
  total: number,
  ui: PlanUiState,
  t: StudioStrings,
  caps: { canMessage: boolean },
  defaultViewId: string | null,
  density: DensityMode,
): string {
  if (ui.editingStepId === step.id) {
    return `<div class="plan-step editing">${renderStepEditor(step, t, defaultViewId)}</div>`;
  }

  const openCmtCount = step.comments.filter((c) => !c.resolved).length;
  const showComments = ui.openCommentStepIds.has(step.id) || openCmtCount > 0;

  const metaChips: string[] = [
    `<span class="phase-pill phase-${step.phase}">${escapeHtml(t.planPhaseLabels[step.phase])}</span>`,
  ];
  if (step.processHint) {
    metaChips.push(`<span class="proc-chip mono">${escapeHtml(step.processHint)}</span>`);
  }
  if (step.targetViewId) {
    metaChips.push(
      `<button type="button" class="link-chip mono" data-plan-act="jump-view" data-view-id="${escapeHtml(step.targetViewId)}">${escapeHtml(step.targetViewId)}</button>`,
    );
  }
  if (step.targetViewId && step.beforeViewId) {
    metaChips.push(
      `<button type="button" class="link-chip before-link-chip" data-plan-act="compare-step" data-view-id="${escapeHtml(step.targetViewId)}" data-before-id="${escapeHtml(step.beforeViewId)}">${escapeHtml(t.planCompareBeforeBtn)}</button>`,
    );
  }
  if (step.historyPosition !== undefined) {
    metaChips.push(
      `<button type="button" class="link-chip mono" data-plan-act="jump-history" data-pos="${step.historyPosition}"${step.targetViewId ? ` data-view-id="${escapeHtml(step.targetViewId)}"` : ""}>#${step.historyPosition}</button>`,
    );
  }

  const commentsHtml = showComments
    ? `<div class="step-comments-box">
        ${step.comments.map((c) => renderCommentItem(c, t, step.id)).join("")}
        <form class="cmt-composer" data-plan-form="step-comment" data-step-id="${escapeHtml(step.id)}">
          <input type="text" name="text" maxlength="4000" placeholder="${escapeHtml(t.planStepCommentPlaceholder)}" autocomplete="off"/>
          <button type="submit" class="btn" data-notify="false">${escapeHtml(t.planSaveCommentBtn)}</button>
          ${caps.canMessage ? `<button type="submit" class="btn primary" data-notify="true">${escapeHtml(t.planCommentAndNotifyBtn)}</button>` : ""}
        </form>
      </div>`
    : "";

  const isGuided = density === "guided";

  return `<article class="plan-step status-${step.status}${isGuided ? "" : " compact"}" data-step-card="${escapeHtml(step.id)}">
    <div class="plan-step-head">
      <button type="button" class="status-check status-${step.status}" data-plan-act="cycle-status" data-step-id="${escapeHtml(step.id)}" title="${escapeHtml(t.planStatusLabels[step.status])}">${statusSymbol(step.status)}</button>
      <div class="plan-step-title-wrap">
        <div class="plan-step-title-line">
          <span class="step-num mono">#${index + 1}</span>
          <span class="plan-step-title">${escapeHtml(step.title)}</span>
        </div>
        <div class="plan-step-chips">${metaChips.join("")}</div>
      </div>
      <div class="plan-step-controls">
        <button type="button" class="dd-trigger dd-status-pill" data-dd-trigger="step-status" data-step-id="${escapeHtml(step.id)}" data-value="${step.status}" aria-label="${escapeHtml(t.planFieldStatus)}">
          <span class="dd-dot" style="background:${statusColor(step.status)}"></span>
          <span class="dd-label">${escapeHtml(t.planStatusLabels[step.status])}</span>
          <svg class="dd-chev" viewBox="0 0 12 12" aria-hidden="true"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>
        </button>
        ${caps.canMessage && step.status !== "done" && step.status !== "skipped"
          ? `<button type="button" class="mini-pill run-pill" data-plan-act="run-step" data-step-id="${escapeHtml(step.id)}">${escapeHtml(t.planRunStepBtn)}</button>`
          : ""}
        <button type="button" class="mini-pill${openCmtCount > 0 ? " has-cmt" : ""}" data-plan-act="open-step-comment" data-step-id="${escapeHtml(step.id)}">${escapeHtml(t.planCommentBtn)}${step.comments.length > 0 ? ` (${step.comments.length})` : ""}</button>
        <button type="button" class="mini-pill" data-plan-act="edit-step" data-step-id="${escapeHtml(step.id)}">${escapeHtml(t.planEditBtn)}</button>
        <button type="button" class="mini-pill" data-plan-act="move-up" data-step-id="${escapeHtml(step.id)}" title="${escapeHtml(t.planMoveUpTitle)}"${index === 0 ? " disabled" : ""}>↑</button>
        <button type="button" class="mini-pill" data-plan-act="move-down" data-step-id="${escapeHtml(step.id)}" title="${escapeHtml(t.planMoveDownTitle)}"${index === total - 1 ? " disabled" : ""}>↓</button>
        <button type="button" class="mini-pill" data-plan-act="delete-step" data-step-id="${escapeHtml(step.id)}" title="${escapeHtml(t.planDeleteBtn)}">×</button>
      </div>
    </div>
    ${isGuided && step.rationale ? `<div class="plan-step-rationale">${escapeHtml(step.rationale)}</div>` : ""}
    ${isGuided && step.verifyTip ? `<div class="plan-step-verify"><span class="verify-tag">${escapeHtml(t.planVerifyLabel)}</span> ${escapeHtml(step.verifyTip)}</div>` : ""}
    ${step.targetMetrics ? `<div class="plan-step-target mono"><span class="target-tag">${escapeHtml(t.planTargetLabel)}</span> ${escapeHtml(step.targetMetrics)}</div>` : ""}
    ${step.notes ? `<div class="plan-step-notes mono">${escapeHtml(step.notes)}</div>` : ""}
    ${commentsHtml}
  </article>`;
}

export function renderPlanView(
  plan: ProcessingPlan | null,
  summary: PlanSummary | null,
  ui: PlanUiState,
  t: StudioStrings,
  caps: { canMessage: boolean; canUpdateContext: boolean },
  defaultViewId: string | null,
  density: DensityMode = "guided",
): string {
  if (!plan) {
    return `<div class="plan-empty">
      <div class="plan-empty-title">${escapeHtml(t.planEmptyTitle)}</div>
      <div class="plan-empty-sub">${escapeHtml(t.planEmptySub)}</div>
      <div class="plan-empty-actions">
        ${caps.canMessage ? `<button type="button" class="btn primary" data-plan-act="ask-ai-plan">${escapeHtml(t.planAskAiCreateBtn)}</button>` : ""}
        <button type="button" class="btn" data-plan-act="create-blank">${escapeHtml(t.planCreateBtn)}</button>
        <button type="button" class="btn" data-plan-act="reload-plan">${escapeHtml(t.planReloadBtn)}</button>
      </div>
    </div>`;
  }

  const total = summary?.total ?? plan.steps.length;
  const done = summary?.done ?? plan.steps.filter((s) => s.status === "done").length;
  const pct = summary?.percent ?? (total > 0 ? Math.round((done / total) * 100) : 0);
  const unresolved = summary?.unresolvedComments ?? 0;

  const metaSection = ui.editingMeta
    ? `<form class="plan-editor" data-plan-form="edit-meta">
        <div class="plan-form-row">
          <label class="plan-field grow">
            <span>${escapeHtml(t.planFieldTitle)}</span>
            <input type="text" name="title" required maxlength="240" value="${escapeHtml(plan.title)}"/>
          </label>
          <label class="plan-field grow">
            <span>${escapeHtml(t.planFieldTarget)}</span>
            <input type="text" name="target" maxlength="240" value="${escapeHtml(plan.target ?? "")}" placeholder="NGC 1499 · HOO"/>
          </label>
        </div>
        <label class="plan-field">
          <span>${escapeHtml(t.planFieldStrategy)}</span>
          <textarea name="strategy" rows="3" maxlength="8000">${escapeHtml(plan.strategy)}</textarea>
        </label>
        <div class="plan-form-actions">
          <button type="submit" class="btn primary">${escapeHtml(t.planSaveBtn)}</button>
          <button type="button" class="btn" data-plan-act="cancel-edit">${escapeHtml(t.planCancelBtn)}</button>
        </div>
      </form>`
    : `<div class="plan-strategy-box">
        <div class="sub-label">${escapeHtml(t.planStrategyTitle)}</div>
        <div class="plan-strategy-text">${plan.strategy ? escapeHtml(plan.strategy) : `<span class="muted">${escapeHtml(t.planStrategyEmpty)}</span>`}</div>
      </div>`;

  const clearBtn = ui.confirmClear
    ? `<button type="button" class="btn danger" data-plan-act="confirm-clear">${escapeHtml(t.planClearConfirm)}</button>
       <button type="button" class="btn" data-plan-act="cancel-clear">${escapeHtml(t.planCancelBtn)}</button>`
    : `<button type="button" class="btn" data-plan-act="request-clear">${escapeHtml(t.planClearBtn)}</button>`;

  const stepsHtml = plan.steps.length === 0
    ? `<div class="empty-note">${escapeHtml(t.planNoSteps)}</div>`
    : plan.steps.map((s, idx) => renderStepCard(s, idx, plan.steps.length, ui, t, caps, defaultViewId, density)).join("");

  return `<div class="plan-layout">
    <section class="metric-card plan-header-card">
      <div class="plan-header-top">
        <div>
          <div class="plan-title-row">
            <h2 class="plan-title">${escapeHtml(plan.title)}</h2>
            ${plan.target ? `<span class="proc-chip mono">${escapeHtml(plan.target)}</span>` : ""}
            <span class="muted mono">${escapeHtml(t.planRevBadge(plan.revision))}</span>
            ${unresolved > 0 ? `<span class="cmt-badge">${escapeHtml(t.planOpenCommentsBadge(unresolved))}</span>` : ""}
          </div>
          <div class="plan-progress-row">
            <div class="plan-progress-track"><div class="plan-progress-fill" style="width:${pct}%"></div></div>
            <span class="mono muted">${escapeHtml(t.planProgressLabel(done, total, pct))}</span>
          </div>
        </div>
        <div class="plan-header-actions">
          <button type="button" class="btn primary" data-plan-act="open-add-step">${escapeHtml(t.planAddStepBtn)}</button>
          <button type="button" class="btn" data-plan-act="edit-meta">${escapeHtml(t.planEditMetaBtn)}</button>
          ${caps.canUpdateContext ? `<button type="button" class="btn" data-plan-act="sync-ai">${escapeHtml(t.planSyncAiBtn)}</button>` : ""}
          <button type="button" class="btn" data-plan-act="reload-plan">${escapeHtml(t.planReloadBtn)}</button>
          ${clearBtn}
        </div>
      </div>
      ${metaSection}
    </section>

    <section class="metric-card plan-comments-card">
      <div class="sub-label">${escapeHtml(t.planCommentsTitle)}${plan.comments.length > 0 ? ` (${plan.comments.length})` : ""}</div>
      <div class="plan-comments-list">${plan.comments.map((c) => renderCommentItem(c, t)).join("")}</div>
      <form class="cmt-composer" data-plan-form="plan-comment">
        <input type="text" name="text" maxlength="4000" placeholder="${escapeHtml(t.planCommentPlaceholder)}" autocomplete="off"/>
        <button type="submit" class="btn" data-notify="false">${escapeHtml(t.planSaveCommentBtn)}</button>
        ${caps.canMessage ? `<button type="submit" class="btn primary" data-notify="true">${escapeHtml(t.planCommentAndNotifyBtn)}</button>` : ""}
      </form>
    </section>

    ${ui.addingStep ? `<section class="metric-card">${renderStepEditor(null, t, defaultViewId)}</section>` : ""}

    <div class="plan-steps-list">${stepsHtml}</div>
  </div>`;
}
