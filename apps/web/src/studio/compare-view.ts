// Frameless edge-to-edge synchronized grid tile renderer & targeted DOM patcher for Bifrost Studio 2.0.
import type { StudioStrings } from "./i18n.js";
import { escapeHtml, type ComparisonSession } from "./types.js";

export interface CompareThumbState {
  status: "loading" | "ready" | "error";
  width?: number;
  height?: number;
  renderMs?: number;
  hiResReady?: boolean;
  error?: string;
}

export interface CompareUiState {
  selectedViewId: string | null;
  pairA: string | null;
  pairB: string | null;
  useCrop: boolean;
  showCrosshair: boolean;
  showInfo: boolean;
  hiResBusy: boolean;
  thumbs: Map<string, CompareThumbState>;
}

const LETTERS = ["A", "B", "C", "D", "E", "F"];

export function candidateLetter(index: number): string {
  return LETTERS[index] ?? String(index + 1);
}

/** Render edge-to-edge frameless tiles with floating translucent corner HUD pills only. */
export function renderGridStage(
  session: ComparisonSession | null,
  ui: CompareUiState,
  t: StudioStrings,
  caps: { canMessage: boolean },
  openImageCount: number,
): string {
  if (!session || session.candidates.length === 0) {
    return `<div class="stage-empty-card">
      <div class="plan-empty-title">${escapeHtml(t.cmpEmptyTitle)}</div>
      <div class="plan-empty-actions">
        ${openImageCount >= 2 ? `<button type="button" class="btn primary" data-cmp-act="build-open">${escapeHtml(t.cmpBuildFromOpenBtn(Math.min(openImageCount, 6)))}</button>` : ""}
        ${caps.canMessage ? `<button type="button" class="btn${openImageCount < 2 ? " primary" : ""}" data-cmp-act="ask-ai-compare">${escapeHtml(t.cmpAskAiCompareBtn)}</button>` : ""}
      </div>
    </div>`;
  }

  const colsClass = session.candidates.length === 3 || session.candidates.length >= 5 ? " cols-3" : " cols-2";

  const tilesHtml = session.candidates.map((cand, idx) => {
    const letter = candidateLetter(idx);
    const thumb = ui.thumbs.get(cand.viewId);
    const isSelected = ui.selectedViewId === cand.viewId;
    const isA = ui.pairA === cand.viewId;
    const isB = ui.pairB === cand.viewId;

    const overlayText = cand.exists === false
      ? t.cmpMissingView
      : thumb?.status === "error"
        ? (thumb.error ?? "Render failed")
        : thumb?.status === "ready"
          ? ""
          : t.cmpLoadingThumb;
    const overlayCls = `cmp-canvas-overlay${overlayText ? "" : " hidden"}${thumb?.status === "error" ? " warn" : ""}`;

    const tipParts = [cand.viewId];
    if (cand.width && cand.height) tipParts.push(`${cand.width}×${cand.height}`);
    if (cand.summary) tipParts.push(cand.summary);

    return `<div class="grid-tile${isSelected ? " selected" : ""}" data-cmp-card="${escapeHtml(cand.viewId)}">
      <canvas class="cmp-canvas" data-cmp-canvas="${escapeHtml(cand.viewId)}"></canvas>
      <div class="${overlayCls}" data-cmp-overlay="${escapeHtml(cand.viewId)}">${escapeHtml(overlayText)}</div>

      <button type="button" class="tile-hud-pill${isSelected ? " selected" : ""}" data-cmp-act="select" data-view-id="${escapeHtml(cand.viewId)}" title="${escapeHtml(tipParts.join(" · "))}">
        <span class="tile-hud-letter">${escapeHtml(letter)}</span>
        <span class="tile-hud-label">${escapeHtml(cand.label)}</span>
        <span class="tile-hud-hires${thumb?.hiResReady ? "" : " hidden"}" data-cmp-hires="${escapeHtml(cand.viewId)}">1:1</span>
        <span class="tile-hud-check${isSelected ? "" : " hidden"}" data-cmp-check="${escapeHtml(cand.viewId)}">✓</span>
      </button>

      <div class="tile-hud-actions">
        <button type="button" class="hud-mini-btn" data-cmp-act="inspect" data-view-id="${escapeHtml(cand.viewId)}" title="${escapeHtml(t.cmpInspectBtn)}">↗</button>
        <button type="button" class="hud-mini-btn${isA ? " active-a" : ""}" data-cmp-act="set-a" data-view-id="${escapeHtml(cand.viewId)}" title="${escapeHtml(t.cmpSetATitle)}">A</button>
        <button type="button" class="hud-mini-btn${isB ? " active-b" : ""}" data-cmp-act="set-b" data-view-id="${escapeHtml(cand.viewId)}" title="${escapeHtml(t.cmpSetBTitle)}">B</button>
      </div>

      ${cand.summary ? `<div class="cmp-tile-note${ui.showInfo ? "" : " hidden"}" data-cmp-note>${escapeHtml(cand.summary)}</div>` : ""}
    </div>`;
  }).join("");

  return `<div class="grid-stage-inner${colsClass}" data-cmp-session="${escapeHtml(session.id)}">${tilesHtml}</div>`;
}

/** Update tile badges & selection states in-place without disturbing live <canvas> nodes. */
export function patchGridStageDom(
  root: HTMLElement,
  session: ComparisonSession,
  ui: CompareUiState,
  t: StudioStrings,
): void {
  root.querySelectorAll<HTMLElement>("[data-cmp-note]").forEach((el) => {
    el.classList.toggle("hidden", !ui.showInfo);
  });

  for (const cand of session.candidates) {
    const thumb = ui.thumbs.get(cand.viewId);
    const tile = root.querySelector<HTMLElement>(`[data-cmp-card="${CSS.escape(cand.viewId)}"]`);
    if (!tile) continue;
    const isSelected = ui.selectedViewId === cand.viewId;
    tile.classList.toggle("selected", isSelected);

    const pill = tile.querySelector<HTMLButtonElement>(".tile-hud-pill");
    if (pill) pill.classList.toggle("selected", isSelected);
    const chk = tile.querySelector<HTMLElement>("[data-cmp-check]");
    if (chk) chk.classList.toggle("hidden", !isSelected);

    const aBtn = tile.querySelector<HTMLButtonElement>('[data-cmp-act="set-a"]');
    if (aBtn) aBtn.classList.toggle("active-a", ui.pairA === cand.viewId);
    const bBtn = tile.querySelector<HTMLButtonElement>('[data-cmp-act="set-b"]');
    if (bBtn) bBtn.classList.toggle("active-b", ui.pairB === cand.viewId);

    const overlay = tile.querySelector<HTMLElement>("[data-cmp-overlay]");
    if (overlay) {
      const text = cand.exists === false
        ? t.cmpMissingView
        : thumb?.status === "error"
          ? (thumb.error ?? "Render failed")
          : thumb?.status === "ready"
            ? ""
            : t.cmpLoadingThumb;
      overlay.textContent = text;
      overlay.classList.toggle("hidden", !text);
      overlay.classList.toggle("warn", thumb?.status === "error");
    }

    const hiBadge = tile.querySelector<HTMLElement>("[data-cmp-hires]");
    if (hiBadge) hiBadge.classList.toggle("hidden", !thumb?.hiResReady);
  }
}
