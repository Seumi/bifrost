// Bifrost Studio 3.0 — Astrophotography Darkroom Workbench
// Dual-audience design: Guided visual teaching for beginners + high-density quantitative tools for veterans.
// Built on SEP-1865 MCP Apps SDK (@modelcontextprotocol/ext-apps).
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { AstroCanvasViewer, loadImageElement, type LoadedFrame } from "./canvas-viewer.js";
import { attachChartInteractivity } from "./chart-interactive.js";
import { renderExpandedChartModal, renderMetricsDashboard, type ChartModalKind } from "./charts.js";
import {
  candidateLetter,
  patchGridStageDom,
  renderGridStage,
  type CompareThumbState,
  type CompareUiState,
} from "./compare-view.js";
import {
  detectInitialLocale,
  getStrings,
  saveLocalePreference,
  type Locale,
  type StudioStrings,
} from "./i18n.js";
import { renderPlanView, type PlanUiState } from "./plan-view.js";
import { analyzeNoiseSpectrumFromRgba } from "./noise-spectrum.js";
import { hydrateProScopes } from "./pro-scopes.js";
import { SyncedCompareController } from "./synced-compare.js";
import {
  escapeHtml,
  extractData,
  extractErrorMessage,
  extractInlineImageUrl,
  normalizeRect,
  type AvailableEngineInfo,
  type CanvasAnnotation,
  type ComparisonSession,
  type DensityMode,
  type DiagnosticsStage,
  type DrawerKind,
  type FrameClipStats,
  type FrameDiagnostics,
  type GradientData,
  type HeroScopeMode,
  type HistogramData,
  type HistoryPayload,
  type InspectFilter,
  type MediaKind,
  type MetricsBundle,
  type NeutralityData,
  type NoiseData,
  type NoiseSpectrumData,
  type OpenImageItem,
  type PixelProbe,
  type PlanPhase,
  type PlanStepStatus,
  type PlanSummary,
  type ProcessingPlan,
  type PsfData,
  type RenderPayload,
  type RoiLiveStats,
  type RuntimeIdentity,
  type StageMode,
  type StfMode,
  type StudioHostInfo,
  type StudioInitData,
  type StudioMediaItem,
  type ToolResultLike,
  type WcsData,
} from "./types.js";

const PRISM_SVG = `<svg viewBox="0 0 128 128" aria-hidden="true">
  <defs>
    <linearGradient id="st-beam" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#CBD5E1"/>
      <stop offset="40%" stop-color="#F8FAFC"/>
      <stop offset="100%" stop-color="#FFFFFF"/>
    </linearGradient>
    <linearGradient id="st-prism-l" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#475569"/>
      <stop offset="48%" stop-color="#1E293B"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
    <linearGradient id="st-prism-r" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#64748B"/>
      <stop offset="45%" stop-color="#334155"/>
      <stop offset="100%" stop-color="#1E293B"/>
    </linearGradient>
    <linearGradient id="st-rim" x1="0.1" y1="0" x2="0.9" y2="1">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="45%" stop-color="#E2E8F0"/>
      <stop offset="100%" stop-color="#CBD5E1"/>
    </linearGradient>
    <linearGradient id="st-inner" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.50"/>
      <stop offset="60%" stop-color="#F8FAFC" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#F1F5F9" stop-opacity="0.14"/>
    </linearGradient>
    <linearGradient id="st-ha" x1="0" y1="0.5" x2="1" y2="0.2">
      <stop offset="0%" stop-color="#E54D5A"/>
      <stop offset="100%" stop-color="#C83242"/>
    </linearGradient>
    <linearGradient id="st-sii" x1="0" y1="0.5" x2="1" y2="0.3">
      <stop offset="0%" stop-color="#F2B94B"/>
      <stop offset="100%" stop-color="#DC8E1E"/>
    </linearGradient>
    <linearGradient id="st-oiii" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#3BB9A6"/>
      <stop offset="100%" stop-color="#1F8E80"/>
    </linearGradient>
    <linearGradient id="st-blue" x1="0" y1="0.4" x2="1" y2="0.7">
      <stop offset="0%" stop-color="#4A90E2"/>
      <stop offset="100%" stop-color="#2A66BD"/>
    </linearGradient>
    <clipPath id="st-prism-clip">
      <polygon points="62,18 25,103 99,103"/>
    </clipPath>
  </defs>
  <path d="M 28,28 L 29.4,32.6 L 34,34 L 29.4,35.4 L 28,40 L 26.6,35.4 L 22,34 L 26.6,32.6 Z" fill="#EAB34B"/>
  <circle cx="102" cy="24" r="1.9" fill="#94A3B8"/>
  <line x1="6" y1="77" x2="46.68" y2="61.54" stroke="#1E293B" stroke-opacity="0.72" stroke-width="7.2" stroke-linecap="round"/>
  <line x1="6" y1="77" x2="46.68" y2="61.54" stroke="url(#st-beam)" stroke-width="3.8" stroke-linecap="round"/>
  <path d="M 72.93,51.00 L 75.93,50.00 C 95.70,41.78 109.82,37.58 123.00,34.00 L 123.50,44.00 C 110.97,46.82 97.59,50.08 78.63,56.20 L 75.63,55.20 Z" fill="url(#st-ha)"/>
  <path d="M 76.06,58.20 L 79.06,57.20 C 97.94,52.12 111.42,49.38 124.00,47.00 L 124.00,57.00 C 112.17,58.55 99.49,60.31 81.76,63.40 L 78.76,62.40 Z" fill="url(#st-sii)"/>
  <path d="M 79.20,65.40 L 82.20,64.40 C 99.75,62.77 112.29,61.83 124.00,61.00 L 123.20,71.00 C 112.48,71.07 100.99,71.07 84.90,70.60 L 81.90,69.60 Z" fill="url(#st-oiii)"/>
  <path d="M 82.33,72.60 L 85.33,71.60 C 100.82,74.05 111.88,75.13 122.20,76.00 L 120.20,86.00 C 111.22,84.48 101.60,82.56 88.12,78.00 L 85.12,77.00 Z" fill="url(#st-blue)"/>
  <polygon points="62,18 25,103 99,103" fill="#0F172A" stroke="#1E293B" stroke-width="6.8" stroke-linejoin="round"/>
  <g clip-path="url(#st-prism-clip)">
    <polygon points="62,18 25,103 62,103" fill="url(#st-prism-l)"/>
    <polygon points="62,18 62,103 99,103" fill="url(#st-prism-r)"/>
    <polygon points="42.24,61.10 76.93,50.00 89.12,78.00 40.41,65.30" fill="url(#st-inner)"/>
    <line x1="62" y1="18" x2="62" y2="103" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="1.5"/>
  </g>
  <polygon points="62,18 25,103 99,103" fill="none" stroke="url(#st-rim)" stroke-width="3.0" stroke-linejoin="round"/>
</svg>`;

const ICONS = {
  split: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5"/><line x1="8" y1="2" x2="8" y2="14"/></svg>`,
  sidebar: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><line x1="6.2" y1="2.5" x2="6.2" y2="13.5"/></svg>`,
  swap: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><polyline points="5.5,3 2.5,5.5 5.5,8"/><line x1="2.8" y1="5.5" x2="13.2" y2="5.5"/><polyline points="10.5,8 13.5,10.5 10.5,13"/><line x1="13.2" y1="10.5" x2="2.8" y2="10.5"/></svg>`,
  roi: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5.5V3.5a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2"/></svg>`,
  clip: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.4L13.8 12.8H2.2Z"/><line x1="8" y1="6.4" x2="8" y2="9.4"/><circle cx="8" cy="11.2" r="0.65" fill="currentColor" stroke="none"/></svg>`,
  grid3x3: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="2.2" width="3" height="3" rx="0.5"/><rect x="6.5" y="2.2" width="3" height="3" rx="0.5"/><rect x="10.8" y="2.2" width="3" height="3" rx="0.5"/><rect x="2.2" y="6.5" width="3" height="3" rx="0.5"/><rect x="6.5" y="6.5" width="3" height="3" rx="0.5"/><rect x="10.8" y="6.5" width="3" height="3" rx="0.5"/><rect x="2.2" y="10.8" width="3" height="3" rx="0.5"/><rect x="6.5" y="10.8" width="3" height="3" rx="0.5"/><rect x="10.8" y="10.8" width="3" height="3" rx="0.5"/></svg>`,
  crosshair: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="4"/><line x1="8" y1="1.5" x2="8" y2="4"/><line x1="8" y1="12" x2="8" y2="14.5"/><line x1="1.5" y1="8" x2="4" y2="8"/><line x1="12" y1="8" x2="14.5" y2="8"/></svg>`,
  plan: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5l1.2 1.2L6.5 3.4M8.5 4.5H13.5M3 8.5l1.2 1.2 2.3-2.3M8.5 8.5H13.5M3.5 12.5h.5M8.5 12.5H13.5"/></svg>`,
  metrics: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><polyline points="1.8,9.5 4.6,9.5 6.3,4 9.5,12 11.4,7.5 14.2,7.5"/></svg>`,
  versions: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8.5" cy="8" r="5.2"/><polyline points="8.5,5.2 8.5,8.2 10.8,9.6"/><polyline points="2.2,5.6 3.5,7.4 5.2,6.2"/></svg>`,
  refresh: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.6"/><polyline points="13.5,2.5 13.5,5.5 10.5,5.5"/></svg>`,
  more: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/></svg>`,
  density: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><line x1="2.5" y1="4.5" x2="13.5" y2="4.5"/><circle cx="6" cy="4.5" r="1.5"/><line x1="2.5" y1="11.5" x2="13.5" y2="11.5"/><circle cx="10.5" cy="11.5" r="1.5"/></svg>`,
  pin: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="6.5" r="3"/><path d="M8 9.5v4.5"/></svg>`,
  sync: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="8.5" rx="1.4"/><line x1="5.5" y1="13.5" x2="10.5" y2="13.5"/><line x1="8" y1="11.5" x2="8" y2="13.5"/></svg>`,
  globe: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><ellipse cx="8" cy="8" rx="2.7" ry="5.8"/><line x1="2.4" y1="8" x2="13.6" y2="8"/></svg>`,
  hires: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><line x1="10.4" y1="10.4" x2="13.8" y2="13.8"/></svg>`,
  info: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><line x1="8" y1="7.2" x2="8" y2="11"/><circle cx="8" cy="4.8" r="0.6" fill="currentColor" stroke="none"/></svg>`,
  expand: `<svg class="ui-ico" viewBox="0 0 16 16" aria-hidden="true"><polyline points="2.5,6 2.5,2.5 6,2.5"/><polyline points="10,2.5 13.5,2.5 13.5,6"/><polyline points="13.5,10 13.5,13.5 10,13.5"/><polyline points="6,13.5 2.5,13.5 2.5,10"/></svg>`,
  chevron: `<svg class="dd-chev" viewBox="0 0 12 12" aria-hidden="true"><polyline points="3,4.5 6,7.5 9,4.5"/></svg>`,
  check: `<svg class="dd-check" viewBox="0 0 14 14" aria-hidden="true"><polyline points="2.5,7.2 5.7,10.4 11.5,3.8"/></svg>`,
};

interface DropdownOption {
  value: string;
  label: string;
  labelHtml?: string;
  hint?: string;
  swatchHtml?: string;
  labelColor?: string;
  indent?: boolean;
  groupHeader?: string;
  isDivider?: boolean;
  isAction?: boolean;
}

const DEFAULT_HOST_INFO: StudioHostInfo = {
  engine: "pixinsight",
  displayName: "PixInsight",
  capabilities: {
    multiView: true,
    previews: true,
    history: true,
    syncHostStf: true,
    nativeMeasure: true,
    stfModes: ["auto", "auto_unlinked", "asis", "view"],
  },
};

const MEDIA_KIND_COLORS: Record<MediaKind, string> = {
  reference: "#EAB34B",
  temp: "#469CE0",
  diagram: "#A78BFA",
};

const MASK_TEMP_RE = /(^|[_-])(mask|tmp|temp|scratch|debug|clone_tmp)($|[_-\d])|(mask|colormask|rangemask|starmask|lummask)$/i;

function isMaskOrTempView(img: OpenImageItem): boolean {
  return img.visible === false || MASK_TEMP_RE.test(img.id);
}

function classifyHostImages(images: OpenImageItem[]): { working: OpenImageItem[]; masksTemp: OpenImageItem[] } {
  const working: OpenImageItem[] = [];
  const masksTemp: OpenImageItem[] = [];
  for (const img of images) {
    if (isMaskOrTempView(img)) masksTemp.push(img);
    else working.push(img);
  }
  return { working, masksTemp };
}

function mediaDotHtml(kind: MediaKind): string {
  return `<span class="dd-dot" style="background:${MEDIA_KIND_COLORS[kind]}"></span>`;
}

interface ActiveDropdown {
  trigger: HTMLElement;
  key: string;
  currentValue: string;
  options: DropdownOption[];
  onSelect: (value: string) => void;
}

let activeDropdown: ActiveDropdown | null = null;
let expandedChartKind: ChartModalKind | null = null;
let latestStarAuditA: import("./types.js").StarPostAuditData | null = null;
let chartHoverCtrl: { hide: () => void } | null = null;

function inspectSwatchHtml(mode: InspectFilter): string {
  if (mode === "rgb") return "";
  if (mode === "r") return `<span class="dd-dot" style="background:var(--ch-r)"></span>`;
  if (mode === "g") return `<span class="dd-dot" style="background:var(--ch-g)"></span>`;
  if (mode === "b") return `<span class="dd-dot" style="background:var(--ch-b)"></span>`;
  if (mode === "l") return `<span class="dd-dot dd-dot-lum"></span>`;
  return `<span class="dd-dot dd-dot-clip"></span>`;
}

function inspectLabelHtml(mode: InspectFilter): string | undefined {
  if (mode === "rgb") {
    return `<span class="ch-r">R</span><span class="ch-g">G</span><span class="ch-b">B</span>`;
  }
  return undefined;
}

function inspectAccentColor(mode: InspectFilter): string | undefined {
  if (mode === "r") return "var(--ch-r)";
  if (mode === "g") return "var(--ch-g)";
  if (mode === "b") return "var(--ch-b)";
  if (mode === "l") return "var(--text-strong)";
  if (mode === "clipping") return "var(--accent-red)";
  return undefined;
}

const PLAN_PHASE_COLORS: Record<PlanPhase, string> = {
  linear: "#469CE0",
  stretch: "#EAB34B",
  nebula: "#E05D5D",
  stars: "#46B89A",
  polish: "#A78BFA",
  custom: "#94A3B8",
};

const PLAN_STATUS_COLORS: Record<PlanStepStatus, string> = {
  pending: "#94A3B8",
  in_progress: "#469CE0",
  done: "#46B89A",
  skipped: "#64748B",
  blocked: "#E05D5D",
};

const DENSITY_STORAGE_KEY = "bifrost-studio-density";
const LEFT_DRAWER_STORAGE_KEY = "bifrost-studio-left-drawer";

function detectInitialLeftDrawer(): boolean {
  try {
    const saved = window.localStorage.getItem(LEFT_DRAWER_STORAGE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
  } catch {}
  return typeof window !== "undefined" ? window.innerWidth >= 820 : false;
}

function saveLeftDrawerPreference(open: boolean): void {
  try {
    window.localStorage.setItem(LEFT_DRAWER_STORAGE_KEY, open ? "1" : "0");
  } catch {}
}

function detectInitialDensity(): DensityMode {
  try {
    const saved = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    if (saved === "guided" || saved === "pro") return saved;
  } catch {}
  return "guided";
}

function saveDensityPreference(density: DensityMode): void {
  try {
    window.localStorage.setItem(DENSITY_STORAGE_KEY, density);
  } catch {}
}

function normalizeDrawer(raw: string | undefined): DrawerKind {
  if (raw === "plan" || raw === "metrics" || raw === "versions") return raw;
  if (raw === "views" || raw === "history") return "versions";
  return "none";
}

interface StudioState {
  locale: Locale;
  localePinned: boolean;
  density: DensityMode;
  shellMode: "inline" | "studio";
  stageMode: StageMode;
  mediaImportTarget: "A" | "B";
  inspectFilter: InspectFilter;
  clipOverlay: boolean;
  leftDrawerOpen: boolean;
  activeDrawer: DrawerKind;
  host: StudioHostInfo;
  availableEngines: AvailableEngineInfo[];
  connected: boolean;
  runtime: RuntimeIdentity | null;
  connectionError: string | null;
  images: OpenImageItem[];
  mediaItems: StudioMediaItem[];
  activeMediaId: string | null;
  compareMediaId: string | null;
  checkedCompareIds: Set<string>;
  activeViewId: string | null;
  compareViewId: string | null;
  compareIsPinned: boolean;
  compareCandidates: string[];
  stfMode: StfMode;
  activeCropRect: [number, number, number, number] | null;
  roiRect: [number, number, number, number] | null;
  roiLiveStats: RoiLiveStats | null;
  measuringRoi32: boolean;
  renderingFrame: boolean;
  measuringStage: DiagnosticsStage | null;
  noiseProbe1x1: { key: string; specA: NoiseSpectrumData; specB: NoiseSpectrumData | null } | null;
  probingNoise1x1: boolean;
  frameClipStats: FrameClipStats | null;
  frameDiagA: FrameDiagnostics | null;
  frameDiagB: FrameDiagnostics | null;
  diagnosticsStage: DiagnosticsStage;
  diagnosticsStagePinned: boolean;
  metricsPdfLogY: boolean;
  metricsHeroScope: HeroScopeMode;
  metricsVecGain2x: boolean;
  aberrationTileSize: 256 | 384;
  aberrationShowBefore: boolean;
  aberrationTilesA: Array<{ rect: [number, number, number, number]; dataUrl: string | null }>;
  aberrationTilesB: Array<{ rect: [number, number, number, number]; dataUrl: string | null }>;
  lastRenderA: RenderPayload | null;
  hoverPixel: PixelProbe | null;
  compareHoverPixel: { x: number; y: number } | null;
  zoomPct: number;
  blinkShowingB: boolean;
  busyLabel: string | null;
  menuOpen: boolean;
  annotations: CanvasAnnotation[];
  annotationsVisible: boolean;
  activeAnnotationId: string | null;
  metrics: MetricsBundle | null;
  metricsNeutralityMode: "linear" | "poststretch";
  metricsHistLogAxis: boolean;
  metricsGradChannelIdx: number;
  history: HistoryPayload | null;
  selectedHistoryIdx: number | null;
  plan: ProcessingPlan | null;
  planSummary: PlanSummary | null;
  planUi: PlanUiState;
  comparison: ComparisonSession | null;
  compareUi: CompareUiState;
  canMessage: boolean;
  canUpdateContext: boolean;
  canFullscreen: boolean;
  displayMode: string;
}

const state: StudioState = {
  locale: detectInitialLocale(),
  localePinned: false,
  density: detectInitialDensity(),
  shellMode: "inline",
  stageMode: "single",
  mediaImportTarget: "A",
  inspectFilter: "rgb",
  clipOverlay: false,
  leftDrawerOpen: detectInitialLeftDrawer(),
  activeDrawer: "none",
  host: DEFAULT_HOST_INFO,
  availableEngines: [],
  connected: true,
  runtime: null,
  connectionError: null,
  images: [],
  mediaItems: [],
  activeMediaId: null,
  compareMediaId: null,
  checkedCompareIds: new Set<string>(),
  activeViewId: null,
  compareViewId: null,
  compareIsPinned: false,
  compareCandidates: [],
  stfMode: "auto",
  activeCropRect: null,
  roiRect: null,
  roiLiveStats: null,
  measuringRoi32: false,
  renderingFrame: false,
  measuringStage: null,
  noiseProbe1x1: null,
  probingNoise1x1: false,
  frameClipStats: null,
  frameDiagA: null,
  frameDiagB: null,
  diagnosticsStage: "color",
  diagnosticsStagePinned: false,
  metricsPdfLogY: false,
  metricsHeroScope: "histogram",
  metricsVecGain2x: false,
  aberrationTileSize: 256,
  aberrationShowBefore: false,
  aberrationTilesA: [],
  aberrationTilesB: [],
  lastRenderA: null,
  hoverPixel: null,
  compareHoverPixel: null,
  zoomPct: 100,
  blinkShowingB: false,
  busyLabel: null,
  menuOpen: false,
  annotations: [],
  annotationsVisible: true,
  activeAnnotationId: null,
  metrics: null,
  metricsNeutralityMode: "linear",
  metricsHistLogAxis: true,
  metricsGradChannelIdx: 0,
  history: null,
  selectedHistoryIdx: null,
  plan: null,
  planSummary: null,
  planUi: {
    editingMeta: false,
    addingStep: false,
    editingStepId: null,
    openCommentStepIds: new Set<string>(),
    confirmClear: false,
  },
  comparison: null,
  compareUi: {
    selectedViewId: null,
    pairA: null,
    pairB: null,
    useCrop: true,
    showCrosshair: true,
    showInfo: false,
    hiResBusy: false,
    thumbs: new Map<string, CompareThumbState>(),
  },
  canMessage: false,
  canUpdateContext: false,
  canFullscreen: false,
  displayMode: "inline",
};

const app = new App({ name: "Bifrost Studio", version: "0.2.0" }, {}, { autoResize: true });

let viewer: AstroCanvasViewer | null = null;
let syncedCompare: SyncedCompareController | null = null;
let renderSeq = 0;
let compareRenderSeq = 0;
let compareHiResSeq = 0;
let aberrationSeq = 0;
let starThumbSeq = 0;
let toastTimer: number | null = null;
let planPollTimer: number | null = null;
let initializedFromHost = false;
let lastViewListHtml = "";
let lastMediaListHtml = "";
let lastRoiFloatHtml = "";
let lastRoiScreenBox: { x: number; y: number; w: number; h: number } | null = null;
let roiDraggingNow = false;
let lastSyncedStage: StageMode | null = null;

function pulseClass(el: HTMLElement, cls: string): void {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// Per-view client caches so switching views / re-opening 3x3 / toggling drawers never recomputes unchanged views.
let globalHostEpoch = 0;
const viewCacheEpoch = new Map<string, number>();
const metricsCache = new Map<string, MetricsBundle>();
const aberrationTileCache = new Map<string, Array<{ rect: [number, number, number, number]; dataUrl: string }>>();
const starThumbCache = new Map<string, string>();

function getViewEpoch(viewId: string): number {
  return viewCacheEpoch.get(viewId) ?? globalHostEpoch;
}

function bumpViewCache(viewId: string | null | undefined): void {
  if (!viewId) return;
  const next = Math.max(globalHostEpoch, getViewEpoch(viewId)) + 1;
  viewCacheEpoch.set(viewId, next);
  for (const key of Array.from(metricsCache.keys())) {
    if (key.startsWith(`${viewId}@`)) metricsCache.delete(key);
  }
  for (const key of Array.from(aberrationTileCache.keys())) {
    if (key.startsWith(`host:${viewId}|`)) aberrationTileCache.delete(key);
  }
  for (const key of Array.from(starThumbCache.keys())) {
    if (key.startsWith(`${viewId}|`)) starThumbCache.delete(key);
  }
  if (state.metrics?.viewId === viewId) state.metrics = null;
}

function bumpAllHostCaches(): void {
  globalHostEpoch += 1;
  viewCacheEpoch.clear();
  metricsCache.clear();
  starThumbCache.clear();
  for (const key of Array.from(aberrationTileCache.keys())) {
    if (key.startsWith("host:")) aberrationTileCache.delete(key);
  }
  state.metrics = null;
}

function getCachedMetrics(viewId: string | null): MetricsBundle | null {
  if (!viewId) return null;
  const key = `${viewId}@${getViewEpoch(viewId)}`;
  return metricsCache.get(key) ?? null;
}

function setCachedMetrics(viewId: string, bundle: MetricsBundle): void {
  const key = `${viewId}@${getViewEpoch(viewId)}`;
  metricsCache.delete(key);
  metricsCache.set(key, bundle);
  while (metricsCache.size > 16) {
    const oldest = metricsCache.keys().next().value;
    if (oldest !== undefined) metricsCache.delete(oldest);
    else break;
  }
  if (state.activeViewId === viewId) state.metrics = bundle;
}

function hasStageMetrics(bundle: MetricsBundle | null, stage: DiagnosticsStage): boolean {
  if (!bundle) return false;
  if (stage === "color") return Boolean(bundle.histogram);
  if (stage === "linear") return Boolean(bundle.noise && bundle.gradient && bundle.neutrality);
  return Boolean(bundle.psf);
}

function setCachedAberrationTiles(
  key: string,
  tiles: Array<{ rect: [number, number, number, number]; dataUrl: string }>,
): void {
  aberrationTileCache.delete(key);
  aberrationTileCache.set(key, tiles);
  while (aberrationTileCache.size > 24) {
    const oldest = aberrationTileCache.keys().next().value;
    if (oldest !== undefined) aberrationTileCache.delete(oldest);
    else break;
  }
}

function t(): StudioStrings {
  return getStrings(state.locale);
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing UI element #${id}`);
  return el;
}

function buildSkeleton(): void {
  const root = document.getElementById("app") ?? document.body;
  root.innerHTML = `<div id="shell" class="studio-shell">
    <header class="topbar">
      <div class="tb-group tb-identity">
        <button type="button" id="btnLeftDrawer" class="btn left-rail-toggle">
          ${ICONS.sidebar}<span id="bdgLeftCount" class="drawer-btn-badge mono hidden"></span>
        </button>

        <div class="brand-mark" title="Bifrost Studio">
          ${PRISM_SVG}
          <span id="connDot" class="conn-dot"></span>
        </div>

        <div id="engineSwitchGroup" class="seg-group engine-seg hidden"></div>

        <div class="bar-sep"></div>

        <!-- Explicit Active Target A -->
        <button type="button" id="viewDd" class="dd-trigger view-dd" aria-haspopup="listbox" aria-expanded="false">
          <span class="slot-badge slot-a">A</span>
          <span id="viewDdSwatch"></span>
          <span id="viewDdLabel" class="dd-label mono"></span>
          ${ICONS.chevron}
        </button>

        <!-- Explicit Comparison Target B + Swap (visible in A/B and 3x3 modes) -->
        <div id="compareBWrap" class="compare-b-wrap hidden">
          <span class="vs-sep">vs</span>
          <button type="button" id="viewBDd" class="dd-trigger view-b-dd" aria-haspopup="listbox" aria-expanded="false">
            <span class="slot-badge slot-b">B</span>
            <span id="viewBDdSwatch"></span>
            <span id="viewBDdLabel" class="dd-label mono"></span>
            ${ICONS.chevron}
          </button>
          <button type="button" class="btn icon-btn" id="btnSwapAB">${ICONS.swap}</button>
        </div>

        <button type="button" id="stepChip" class="step-chip hidden"></button>
      </div>

      <div class="tb-group tb-nav">
        <div class="seg-group" id="drawerGroup">
          <button type="button" class="seg-btn" data-drawer="plan">${ICONS.plan}<span class="drawer-btn-label" id="lblDrawerPlan"></span><span class="drawer-btn-badge mono" id="bdgDrawerPlan"></span></button>
          <button type="button" class="seg-btn" data-drawer="metrics">${ICONS.metrics}<span class="drawer-btn-label" id="lblDrawerMetrics"></span></button>
          <button type="button" class="seg-btn" data-drawer="versions">${ICONS.versions}<span class="drawer-btn-label" id="lblDrawerVersions"></span><span class="drawer-btn-badge mono" id="bdgDrawerVersions"></span></button>
        </div>

        <button type="button" class="btn icon-btn" id="btnRefreshTop">${ICONS.refresh}</button>

        <div class="menu-wrap">
          <button type="button" class="btn icon-btn" id="btnMoreMenu">${ICONS.more}</button>
          <div id="moreMenu" class="menu-popover" inert>
            <button type="button" class="menu-item" data-menu-act="density"><span class="menu-item-main">${ICONS.density}<span id="mDensityLabel"></span></span><span id="mDensityState" class="menu-pill"></span></button>
            <button type="button" class="menu-item hidden" id="mAnnotations" data-menu-act="toggle-annotations"><span class="menu-item-main">${ICONS.pin}<span id="mAnnotationsLabel"></span></span><span class="menu-item-hint">A</span></button>
            <button type="button" class="menu-item" id="mSyncStf" data-menu-act="sync-stf"><span class="menu-item-main">${ICONS.sync}<span id="mSyncStfLabel"></span></span></button>
            <button type="button" class="menu-item hidden" id="mFetchHiRes" data-menu-act="fetch-hires"><span class="menu-item-main">${ICONS.hires}<span id="mFetchHiResLabel"></span></span></button>
            <button type="button" class="menu-item hidden" id="mGridCrop" data-menu-act="grid-crop"><span class="menu-item-main">${ICONS.roi}<span id="mGridCropLabel"></span></span></button>
            <button type="button" class="menu-item hidden" id="mGridInfo" data-menu-act="grid-info"><span class="menu-item-main">${ICONS.info}<span id="mGridInfoLabel"></span></span><span class="menu-item-hint">I</span></button>
            <div class="menu-divider"></div>
            <button type="button" class="menu-item" data-menu-act="lang"><span class="menu-item-main">${ICONS.globe}<span id="mLangLabel"></span></span><span id="mLangVal" class="menu-pill"></span></button>
            <button type="button" class="menu-item hidden" id="mFullscreen" data-menu-act="fullscreen"><span class="menu-item-main">${ICONS.expand}<span id="mFullscreenLabel"></span></span></button>
          </div>
        </div>
      </div>
    </header>

    <!-- Axis 2 & 3: Unified 4-Peer Stage Mode Switcher + Contextual Inspection Tools -->
    <div class="subbar">
      <div class="seg-group stage-seg" id="stageModeGroup">
        <button type="button" class="seg-btn active" data-stage="single" id="stSingle"></button>
        <button type="button" class="seg-btn" data-stage="ab" id="stAb"></button>
        <button type="button" class="seg-btn" data-stage="grid" id="stGrid"></button>
        <button type="button" class="seg-btn" data-stage="aberration" id="stAberration"></button>
      </div>

      <div class="bar-sep"></div>

      <div class="subbar-tools">
        <button type="button" id="stfDd" class="dd-trigger stf-dd" aria-haspopup="listbox" aria-expanded="false">
          <span id="stfDdLabel" class="dd-label"></span>
          ${ICONS.chevron}
        </button>

        <button type="button" id="inspectDd" class="dd-trigger inspect-dd" aria-haspopup="listbox" aria-expanded="false">
          <span id="inspectDdSwatch"></span>
          <span id="inspectDdLabel" class="dd-label"></span>
          ${ICONS.chevron}
        </button>

        <button type="button" class="btn clip-toggle" id="btnClipOverlay">${ICONS.clip}<span id="btnClipOverlayLabel"></span></button>
        <button type="button" class="btn" id="btnRoi">${ICONS.roi}<span id="btnRoiLabel"></span></button>
        <button type="button" class="btn hidden" id="btnCrosshair">${ICONS.crosshair}<span id="btnCrosshairLabel"></span></button>
        <button type="button" class="btn hidden" id="btnFetchHiResBar">${ICONS.hires}<span id="btnFetchHiResBarLabel"></span></button>

        <div id="aberrationTools" class="ab-inline-tools hidden">
          <div class="seg-group" id="aberrationSizeGroup">
            <button type="button" class="seg-btn active" data-ab-size="256">256px</button>
            <button type="button" class="seg-btn" data-ab-size="384">384px</button>
          </div>
          <button type="button" class="btn hidden" id="btnAberrationBlink"></button>
          <button type="button" class="btn icon-btn" id="btnAberrationRefresh">${ICONS.refresh}</button>
        </div>
      </div>

      <div class="topbar-spacer"></div>
      <span id="subbarStatus" class="subbar-status mono hidden"></span>
    </div>

    <div class="studio-body">
      <div id="leftDrawerBackdrop" class="left-drawer-backdrop"></div>
      <aside id="leftDrawer" class="left-drawer" aria-hidden="true" inert>
        <div class="left-drawer-inner">
          <div class="drawer-header">
            <span id="leftDrawerTitle" class="drawer-title"></span>
            <div class="drawer-header-right">
              <button type="button" class="mini-pill" id="btnStepPrev" title="上一张 ([)">‹</button>
              <button type="button" class="mini-pill" id="btnStepNext" title="下一张 (])">›</button>
              <button type="button" class="mini-pill" id="btnCloseLeftDrawer">×</button>
            </div>
          </div>
          <div class="left-drawer-scroll">
            <section class="versions-section">
              <div class="versions-sec-head">
                <span id="versionsBranchTitle" class="sub-label"></span>
              </div>
              <div id="viewList" class="view-list"></div>
            </section>

            <section class="versions-section">
              <div class="versions-sec-head">
                <span id="versionsMediaTitle" class="sub-label"></span>
                <button type="button" class="mini-pill" id="btnImportMediaSide"></button>
              </div>
              <div id="mediaList" class="view-list"></div>
            </section>
          </div>
          <div class="left-drawer-footer">
            <div class="drawer-actions-row">
              <button type="button" class="btn primary" id="btnCompareBranches"></button>
              <button type="button" class="btn" id="btnPinCurrent"></button>
              <button type="button" class="btn hidden" id="btnReopenCompare"></button>
            </div>
            <div id="leftDrawerHint" class="left-drawer-hint muted"></div>
          </div>
        </div>
      </aside>

      <main class="stage-pane">
        <div id="singleStage" class="single-stage">
          <canvas id="canvas" class="viewer-canvas"></canvas>
          <div id="stageFloatActions" class="stage-float-actions">
            <button type="button" class="stage-float-btn hidden" id="btnResetCrop"></button>
          </div>
          <div id="roiFloatingBar" class="roi-float-bar" aria-hidden="true"></div>
          <div id="annotationCard" class="annotation-card hidden"></div>
          <div id="dropOverlay" class="drop-overlay hidden"></div>
          <div id="stageOverlay" class="stage-overlay">
            <div id="overlayTitle"></div>
            <div id="overlaySub" class="muted"></div>
            <div class="overlay-actions">
              <button type="button" class="btn primary" id="btnOverlayRefresh"></button>
              <button type="button" class="btn" id="btnOverlayImport"></button>
            </div>
          </div>
        </div>

        <div id="gridStage" class="grid-stage hidden"></div>
        <div id="aberrationStage" class="aberration-stage hidden">
          <div class="aberration-body">
            <div id="aberrationGrid" class="aberration-grid"></div>
          </div>
        </div>
        <div id="busyPill" class="busy-pill" aria-live="polite"></div>
      </main>

      <aside id="drawerPane" class="drawer-pane" aria-hidden="true" inert>
        <div class="drawer-inner">
          <div class="drawer-header">
            <span id="drawerTitle" class="drawer-title"></span>
            <div class="drawer-header-right">
              <div class="seg-group density-seg" id="densityGroup">
                <button type="button" class="seg-btn" data-density="guided"></button>
                <button type="button" class="seg-btn" data-density="pro"></button>
              </div>
              <button type="button" class="mini-pill" id="btnCloseDrawer">×</button>
            </div>
          </div>

          <div id="drawerPlan" class="drawer-scroll hidden">
            <div id="planContent"></div>
          </div>

          <div id="drawerMetrics" class="drawer-scroll hidden">
            <div class="drawer-actions-row metrics-toolbar">
              <div class="seg-group" id="diagStageGroup">
                <button type="button" class="seg-btn active" data-diag-stage="color"></button>
                <button type="button" class="seg-btn" data-diag-stage="linear"></button>
                <button type="button" class="seg-btn" data-diag-stage="stars"></button>
              </div>
              <button type="button" class="btn primary" id="btnRunMetrics"></button>
            </div>
            <div id="metricsContent"></div>
          </div>

          <div id="drawerVersions" class="drawer-scroll hidden">
            <section class="versions-section" id="secVersionsHistory">
              <div class="versions-sec-head">
                <span id="versionsHistTitle" class="sub-label"></span>
                <span id="histMeta" class="mono muted"></span>
              </div>
              <div class="drawer-actions-row">
                <button type="button" class="btn" id="btnHistUndo" disabled></button>
                <button type="button" class="btn" id="btnHistRedo" disabled></button>
                <button type="button" class="btn" id="btnHistRefresh"></button>
                <button type="button" class="btn" id="btnSyncStf"></button>
              </div>
              <div id="historyContent"></div>
            </section>
          </div>
        </div>
      </aside>
    </div>

    <footer class="status-strip">
      <div class="strip-left">
        <button type="button" id="btnZoomChip" class="zoom-chip">100%</button>
        <span id="dockTelemetry" class="dock-telemetry mono"></span>
        <button type="button" id="btnClipChip" class="clip-chip hidden"></button>
        <span id="dockHiRes" class="dock-telemetry mono hidden"></span>
      </div>
      <div id="stripRight" class="strip-right hidden">
        <div id="stripContext" class="strip-context"></div>
        <span id="dockToast" class="dock-toast mono"></span>
      </div>
    </footer>
    <input type="file" id="mediaFileInput" class="hidden" accept="image/jpeg,image/png,image/webp,image/gif" multiple/>
    <div id="floatingPopover" class="dd-menu" role="listbox" aria-hidden="true"></div>
    <div id="chartTooltip" class="chart-tooltip" role="tooltip" aria-hidden="true"></div>
    <div id="chartModal" class="chart-modal-backdrop" aria-hidden="true">
      <div class="chart-modal-dialog" role="dialog" aria-modal="true">
        <button type="button" id="btnCloseChartModal" class="chart-modal-close" aria-label="Close">×</button>
        <div id="chartModalBody" class="chart-modal-body"></div>
      </div>
    </div>
  </div>`;
}

function stfLabel(mode: StfMode): string {
  const s = t();
  if (mode === "auto") return s.stfAuto;
  if (mode === "auto_unlinked") return s.stfUnlinked;
  if (mode === "asis") return s.stfAsIs;
  return s.stfView;
}

function inspectLabel(mode: InspectFilter): string {
  const s = t();
  if (mode === "rgb") return s.inspectRgb;
  if (mode === "r") return s.inspectR;
  if (mode === "g") return s.inspectG;
  if (mode === "b") return s.inspectB;
  if (mode === "l") return s.inspectL;
  return s.inspectClip;
}

function closeDropdown(): void {
  if (!activeDropdown) return;
  activeDropdown.trigger.setAttribute("aria-expanded", "false");
  activeDropdown.trigger.classList.remove("open");
  activeDropdown = null;
  const pop = $("floatingPopover");
  pop.classList.remove("is-open");
  pop.setAttribute("aria-hidden", "true");
}

function openDropdown(cfg: ActiveDropdown): void {
  if (activeDropdown && activeDropdown.key === cfg.key && activeDropdown.trigger === cfg.trigger) {
    closeDropdown();
    return;
  }
  if (state.menuOpen) {
    state.menuOpen = false;
    const moreMenu = $("moreMenu");
    moreMenu.classList.remove("is-open");
    moreMenu.setAttribute("inert", "");
    $("btnMoreMenu").classList.remove("active");
  }
  closeDropdown();
  activeDropdown = cfg;
  cfg.trigger.setAttribute("aria-expanded", "true");
  cfg.trigger.classList.add("open");

  const pop = $("floatingPopover");
  pop.classList.remove("is-open");
  pop.innerHTML = cfg.options.map((opt) => {
    if (opt.isDivider) return `<div class="dd-divider"></div>`;
    if (opt.groupHeader) return `<div class="dd-group-head">${escapeHtml(opt.groupHeader)}</div>`;
    const selected = !opt.isAction && opt.value === cfg.currentValue;
    const style = opt.labelColor ? ` style="color:${opt.labelColor}"` : "";
    return `<button type="button" class="dd-opt${selected ? " selected" : ""}${opt.indent ? " indent" : ""}${opt.isAction ? " dd-action" : ""}" role="option" aria-selected="${selected}" data-dd-val="${escapeHtml(opt.value)}">
      <span class="dd-opt-main">
        ${opt.swatchHtml ?? ""}
        <span class="dd-opt-label"${style}>${opt.labelHtml ?? escapeHtml(opt.label)}</span>
      </span>
      <span class="dd-opt-right">
        ${opt.hint ? `<span class="dd-opt-hint mono">${escapeHtml(opt.hint)}</span>` : ""}
        ${selected ? ICONS.check : ""}
      </span>
    </button>`;
  }).join("");

  pop.style.left = "0px";
  pop.style.top = "0px";
  const rect = cfg.trigger.getBoundingClientRect();
  const margin = 8;
  const minW = Math.max(rect.width, 148);
  pop.style.minWidth = `${Math.min(minW, window.innerWidth - margin * 2)}px`;
  const popRect = pop.getBoundingClientRect();
  const measuredW = Math.max(popRect.width, minW);
  const measuredH = popRect.height;

  let left = rect.left;
  if (left + measuredW > window.innerWidth - margin) {
    left = Math.max(margin, rect.right - measuredW);
  }
  if (left < margin) left = margin;

  let top = rect.bottom + 5;
  let flippedUp = false;
  if (top + measuredH > window.innerHeight - margin && rect.top - measuredH - 5 >= margin) {
    top = rect.top - measuredH - 5;
    flippedUp = true;
  }
  pop.dataset.placement = flippedUp ? "top" : "bottom";
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(Math.max(margin, top))}px`;
  pop.setAttribute("aria-hidden", "false");
  void pop.offsetWidth;
  pop.classList.add("is-open");
}

function applyStaticLabels(): void {
  const s = t();
  const hostName = state.host.displayName;
  document.documentElement.lang = state.locale === "zh" ? "zh-CN" : "en";
  viewer?.setBadgeLabels({ aPrefix: s.badgeActiveA, bPrefix: s.badgeRefB, blinkPrefix: s.badgeBlinkB });

  $("stSingle").textContent = s.stageSingle;
  $("stSingle").title = s.stageSingleTitle;
  $("stAb").textContent = s.stageAb;
  $("stAb").title = s.stageAbTitle;
  $("stGrid").textContent = s.stageGrid;
  $("stGrid").title = s.stageGridTitle;
  $("stAberration").textContent = s.stageAberration;
  $("stAberration").title = s.stageAberrationTitle;

  $("btnSwapAB").title = s.swapABTitle;
  $("btnAberrationBlink").title = s.aberrationBlinkHint;
  $("btnAberrationRefresh").title = s.aberrationRefreshTitle;
  $("stfDd").title = s.stfGroupTitle;
  $("inspectDd").title = s.inspectSelectTitle;
  $("btnClipOverlayLabel").textContent = s.inspectClip;
  $("btnClipOverlay").title = s.clipStatusTitle;

  $("btnRoiLabel").textContent = s.btnRoi;
  $("btnRoi").title = s.btnRoiTitle;
  $("btnCrosshairLabel").textContent = s.cmpCrosshairBtn;
  $("btnCrosshair").title = s.cmpCrosshairTitle;
  $("btnFetchHiResBarLabel").textContent = s.cmpFetchHiResBtn;
  $("btnFetchHiResBar").title = s.cmpFetchHiResTitle;
  $("btnResetCrop").textContent = s.btnFullFrame;
  $("btnResetCrop").title = s.btnFullFrameTitle;
  $("btnRefreshTop").title = s.hostRefreshTitle(hostName);
  $("btnMoreMenu").title = s.menuMoreTitle;
  $("btnZoomChip").title = s.btnZoom11Title;
  $("btnClipChip").title = s.clipStatusTitle;

  document.querySelectorAll<HTMLButtonElement>("#densityGroup [data-density]").forEach((btn) => {
    const mode = btn.dataset.density as DensityMode;
    btn.textContent = mode === "guided" ? s.densityGuided : s.densityPro;
    btn.title = s.densityToggleTitle;
  });

  $("lblDrawerPlan").textContent = s.drawerPlan;
  $("lblDrawerMetrics").textContent = s.drawerMetrics;
  $("lblDrawerVersions").textContent = s.drawerVersions;

  $("mDensityLabel").textContent = s.menuDensityTitle;
  $("mSyncStfLabel").textContent = s.menuSyncStfHost(hostName);
  $("mFetchHiResLabel").textContent = s.cmpFetchHiResBtn;
  $("mGridInfoLabel").textContent = s.cmpInfoBtn;
  $("mLangLabel").textContent = s.menuLangTitle;
  $("mLangVal").textContent = s.menuLangValue;
  $("mFullscreenLabel").textContent = s.btnExpand;

  $("btnCloseDrawer").title = s.drawerCloseTitle;
  $("btnLeftDrawer").title = s.leftDrawerToggleTitle;
  $("leftDrawerTitle").textContent = s.leftDrawerTitle;
  $("leftDrawerHint").textContent = s.leftDrawerShortcutHint;
  $("versionsHistTitle").textContent = s.versionsHistoryTitle;
  $("versionsBranchTitle").textContent = s.groupWorkingViews(hostName);
  $("versionsMediaTitle").textContent = s.groupExternalMedia;
  $("btnImportMediaSide").textContent = s.mediaImportShortBtn;
  $("btnPinCurrent").textContent = s.versionsPinCurrentBtn;
  $("btnReopenCompare").textContent = s.versionsOpenCompareBtn;
  $("btnSyncStf").textContent = s.menuSyncStfHost(hostName);
  $("btnSyncStf").title = s.btnSyncStfTitle;
  $("btnOverlayRefresh").textContent = s.hostRefreshBtn(hostName);
  $("btnOverlayImport").textContent = s.mediaImportShortBtn;
  $("dropOverlay").textContent = s.dropMediaHint;
  $("btnRunMetrics").textContent = s.diagRunShortBtn;
  const stageLabels: Record<DiagnosticsStage, string> = {
    color: s.diagStageColor,
    linear: s.diagStageLinear,
    stars: s.diagStageStars,
  };
  document.querySelectorAll<HTMLButtonElement>("#diagStageGroup [data-diag-stage]").forEach((btn) => {
    btn.textContent = stageLabels[btn.dataset.diagStage as DiagnosticsStage];
  });
  $("btnHistUndo").textContent = s.histUndo;
  $("btnHistRedo").textContent = s.histRedo;
  $("btnHistRefresh").textContent = s.histReload;
  $("dockHiRes").textContent = s.cmpHiResBusy;
}

function syncStripRightVisibility(): void {
  const hasCtx = $("stripContext").childElementCount > 0;
  const hasToast = ($("dockToast").textContent ?? "").trim().length > 0;
  $("stripRight").classList.toggle("hidden", !hasCtx && !hasToast);
}

function showToast(msg: string, ms = 2400): void {
  const el = $("dockToast");
  el.textContent = msg;
  syncStripRightVisibility();
  pulseClass(el, "toast-pop");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.textContent = "";
    el.classList.remove("toast-pop");
    syncStripRightVisibility();
  }, ms);
}

function setBusy(label: string | null): void {
  state.busyLabel = label;
  const pill = $("busyPill");
  if (label) {
    pill.textContent = label;
    pill.classList.add("is-open");
  } else {
    pill.classList.remove("is-open");
  }
}

function getActiveALabel(): string {
  const activeMedia = state.activeMediaId ? state.mediaItems.find((m) => m.id === state.activeMediaId) ?? null : null;
  return activeMedia ? activeMedia.label : (state.activeViewId || t().noOpenViewsOption);
}

function getCompareBLabel(): string | null {
  if (state.compareIsPinned) return viewer?.getFrameB()?.label ?? `${getActiveALabel()} (${t().pinnedSuffix})`;
  if (state.compareMediaId) return state.mediaItems.find((m) => m.id === state.compareMediaId)?.label ?? null;
  if (state.compareViewId) return state.compareViewId;
  return viewer?.getFrameB()?.label ?? null;
}

function updateTelemetryText(): void {
  const s = t();
  const inGrid = state.stageMode === "grid";
  $("btnZoomChip").textContent = `${state.zoomPct}%`;

  const parts: string[] = [];
  if (inGrid) {
    if (state.compareHoverPixel) {
      parts.push(`x:${state.compareHoverPixel.x} y:${state.compareHoverPixel.y}`);
    }
    if (state.comparison) {
      parts.push(`${state.comparison.candidates.length} views`);
    }
  } else {
    if (state.hoverPixel) {
      const p = state.hoverPixel;
      parts.push(`x:${p.x} y:${p.y}`);
      parts.push(`R ${p.r.toFixed(2)} G ${p.g.toFixed(2)} B ${p.b.toFixed(2)} · L ${p.l.toFixed(2)}`);
    } else if (state.lastRenderA) {
      const r = state.lastRenderA;
      parts.push(`${r.sourceWidth}×${r.sourceHeight}`);
      if (r.renderMs !== undefined) parts.push(`${r.renderMs}ms`);
      const fb = viewer?.getFrameB();
      if (fb) {
        parts.push(state.blinkShowingB ? `${s.badgeBlinkB}: ${fb.label}` : `${s.badgeRefB}: ${fb.label}`);
      }
    }
  }
  $("dockTelemetry").textContent = parts.join(" · ");

  // Live highlight/shadow clipping alert pill
  const clipEl = $("btnClipChip");
  const clip = state.stageMode === "single" || state.stageMode === "ab" ? state.frameClipStats : null;
  if (clip && (clip.highlightClipPct >= 0.05 || clip.shadowClipPct >= 0.5 || state.clipOverlay)) {
    const segs: string[] = [];
    if (clip.highlightClipPct >= 0.01 || state.clipOverlay) {
      segs.push(s.clipStatusHigh(clip.highlightClipPct.toFixed(clip.highlightClipPct < 1 ? 2 : 1)));
    }
    if (clip.shadowClipPct >= 0.1 || state.clipOverlay) {
      segs.push(s.clipStatusShadow(clip.shadowClipPct.toFixed(clip.shadowClipPct < 1 ? 2 : 1)));
    }
    clipEl.textContent = segs.join(" · ");
    clipEl.classList.toggle("active", state.clipOverlay);
    clipEl.classList.toggle("warn", clip.highlightClipPct >= 0.25 || clip.shadowClipPct >= 1.5);
    clipEl.classList.remove("hidden");
  } else {
    clipEl.classList.add("hidden");
  }
}

function renderAnnotationCard(): void {
  const card = $("annotationCard");
  if ((state.stageMode !== "single" && state.stageMode !== "ab") || !state.annotationsVisible || state.annotations.length === 0) {
    card.classList.add("hidden");
    return;
  }
  const idx = state.activeAnnotationId
    ? state.annotations.findIndex((a) => a.id === state.activeAnnotationId)
    : -1;
  if (idx < 0) {
    card.classList.add("hidden");
    return;
  }
  const ann = state.annotations[idx]!;
  const total = state.annotations.length;
  const s = t();
  const hasLoc = Boolean(ann.rect || (typeof ann.x === "number" && typeof ann.y === "number"));

  card.className = `annotation-card kind-${ann.kind}`;
  card.innerHTML = `<div class="ann-card-head">
      <span class="ann-num mono">${idx + 1}/${total}</span>
      <span class="ann-title">${escapeHtml(ann.label)}</span>
      <div class="topbar-spacer"></div>
      ${total > 1 ? `<button type="button" class="mini-pill" data-ann-act="prev">‹</button><button type="button" class="mini-pill" data-ann-act="next">›</button>` : ""}
      ${hasLoc ? `<button type="button" class="mini-pill" data-ann-act="focus">${escapeHtml(s.annotationFocusBtn)}</button>` : ""}
      <button type="button" class="mini-pill" data-ann-act="close" title="×">×</button>
    </div>
    ${ann.note ? `<div class="ann-card-body">${escapeHtml(ann.note)}</div>` : ""}`;
}

function applyHostContext(ctx: ReturnType<App["getHostContext"]>): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    const scopeOpts = { pdfLogY: state.metricsPdfLogY, vecGain2x: state.metricsVecGain2x };
    if (state.frameDiagA) {
      hydrateProScopes($("metricsContent"), state.frameDiagA, scopeOpts);
      if (expandedChartKind) hydrateProScopes($("chartModalBody"), state.frameDiagA, scopeOpts);
    }
  }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  if (ctx.displayMode) state.displayMode = ctx.displayMode;
  if (!state.localePinned && typeof ctx.locale === "string" && ctx.locale.length > 0) {
    const nextLocale = detectInitialLocale(ctx.locale);
    if (nextLocale !== state.locale) {
      state.locale = nextLocale;
      applyStaticLabels();
      renderGridSection(true);
      renderPlanSection();
      renderMetricsView();
      renderHistoryView();
    }
  }
  const modes = ctx.availableDisplayModes ?? [];
  state.canFullscreen = modes.includes("fullscreen");
  syncChrome();
}

function refreshCapabilities(): void {
  const caps = app.getHostCapabilities();
  state.canMessage = Boolean(caps?.message);
  state.canUpdateContext = Boolean(caps?.updateModelContext);
  syncChrome();
}

function getSelectedGridCandidate(): { idx: number; letter: string; viewId: string; label: string } | null {
  if (!state.comparison || !state.compareUi.selectedViewId) return null;
  const idx = state.comparison.candidates.findIndex((c) => c.viewId === state.compareUi.selectedViewId);
  if (idx < 0) return null;
  const cand = state.comparison.candidates[idx]!;
  return { idx, letter: candidateLetter(idx), viewId: cand.viewId, label: cand.label };
}

function syncRoiFloatingBar(): void {
  const bar = $("roiFloatingBar");
  const inCanvas = state.stageMode === "single" || state.stageMode === "ab";
  const roi = inCanvas ? state.roiRect : null;
  const box = lastRoiScreenBox;

  if (!roi || !box || roiDraggingNow) {
    bar.classList.remove("is-open");
    bar.setAttribute("aria-hidden", "true");
    return;
  }

  const stage = $("singleStage");
  const sw = stage.clientWidth || 640;
  const sh = stage.clientHeight || 420;
  // Hide cleanly if the selection rectangle has been panned completely off-canvas
  if (box.x + box.w < 4 || box.x > sw - 4 || box.y + box.h < 4 || box.y > sh - 4) {
    bar.classList.remove("is-open");
    bar.setAttribute("aria-hidden", "true");
    return;
  }

  const s = t();
  const isExternal = Boolean(state.activeMediaId);
  const items: string[] = [
    `<button type="button" class="btn" data-roi-act="inspect">${escapeHtml(s.roiLocalDiagBtn)}</button>`,
  ];
  if (!isExternal) {
    items.push(`<button type="button" class="btn" data-roi-act="crop">${escapeHtml(s.roiCrop)}</button>`);
    if (state.host.capabilities.previews) {
      items.push(`<button type="button" class="btn" data-roi-act="preview">${escapeHtml(s.roiPreviewShort)}</button>`);
    }
  }
  if (state.canUpdateContext || state.canMessage) {
    items.push(`<span class="roi-float-sep"></span>`);
    if (state.canUpdateContext) {
      items.push(`<button type="button" class="btn primary" data-strip-act="attach">${escapeHtml(s.dockAttachToChatBtn)}</button>`);
    } else {
      items.push(`<button type="button" class="btn primary" data-strip-act="send-roi">${escapeHtml(s.dockSendRoiBtn)}</button>`);
    }
  }
  items.push(`<button type="button" class="btn roi-float-close" data-roi-act="clear" title="Esc">×</button>`);

  const html = items.join("");
  if (html !== lastRoiFloatHtml) {
    bar.innerHTML = html;
    lastRoiFloatHtml = html;
  }

  const barRect = bar.getBoundingClientRect();
  const bw = barRect.width || 240;
  const bh = barRect.height || 34;
  const margin = 8;
  const gap = 8;

  // Prefer right-aligned right beneath the bottom-right corner where the drag gesture ended
  let left = box.x + box.w - bw;
  if (left < margin) left = Math.max(margin, box.x);
  if (left + bw > sw - margin) left = Math.max(margin, sw - bw - margin);

  let top = box.y + box.h + gap;
  let placement: "bottom" | "top" = "bottom";
  if (top + bh > sh - margin) {
    const above = box.y - bh - gap;
    if (above >= margin) {
      top = above;
      placement = "top";
    } else {
      // ROI spans near full canvas height: tuck cleanly inside bottom-right of the ROI box
      top = Math.max(margin, Math.min(sh - bh - margin, box.y + box.h - bh - margin));
    }
  }

  bar.dataset.placement = placement;
  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(top)}px`;
  bar.setAttribute("aria-hidden", "false");
  bar.classList.add("is-open");
}

function syncDock(): void {
  const s = t();
  const ctxEl = $("stripContext");
  const inGrid = state.stageMode === "grid";
  const inCanvas = state.stageMode === "single" || state.stageMode === "ab";
  const picked = inGrid ? getSelectedGridCandidate() : null;
  const pills: string[] = [];

  if (inCanvas && state.annotations.length > 0) {
    pills.push(
      `<button type="button" class="strip-btn${state.annotationsVisible ? " active" : ""}" data-strip-act="toggle-ann">${escapeHtml(s.annotationsToggleLabel(state.annotations.length, state.annotationsVisible))}</button>`,
    );
  }

  if (picked) {
    pills.push(
      `<span class="strip-badge badge-pick">${escapeHtml(`${picked.letter} · ${picked.label}`)}</span>`,
    );
    if (state.canUpdateContext) {
      pills.push(`<button type="button" class="strip-btn" data-strip-act="attach">${escapeHtml(s.dockAttachToChatBtn)}</button>`);
    }
    pills.push(`<button type="button" class="strip-btn primary" data-strip-act="adopt-pick">${escapeHtml(s.cmpSetPrimaryBtn)}</button>`);
    pills.push(`<button type="button" class="strip-btn" data-strip-act="clear-pick">×</button>`);
  }

  ctxEl.innerHTML = pills.join("");
  syncStripRightVisibility();
  syncRoiFloatingBar();
  $("dockHiRes").classList.toggle("hidden", !(inGrid && state.compareUi.hiResBusy));
}

function syncChrome(): void {
  const s = t();
  const hostName = state.host.displayName;
  const mode = state.stageMode;
  const inSingle = mode === "single";
  const inAb = mode === "ab";
  const inGrid = mode === "grid";
  const inAberration = mode === "aberration";
  const inCanvas = inSingle || inAb;
  const activeMedia = state.activeMediaId ? state.mediaItems.find((m) => m.id === state.activeMediaId) ?? null : null;
  const isExternal = Boolean(activeMedia);

  const shell = $("shell");
  shell.classList.toggle("mode-studio", state.shellMode === "studio" || state.displayMode === "fullscreen");
  shell.classList.toggle("drawer-open", state.activeDrawer !== "none");
  shell.classList.toggle("left-drawer-open", state.leftDrawerOpen);
  shell.dataset.density = state.density;
  shell.dataset.stage = mode;

  const leftDrawer = $("leftDrawer");
  leftDrawer.classList.toggle("is-open", state.leftDrawerOpen);
  leftDrawer.toggleAttribute("inert", !state.leftDrawerOpen);
  leftDrawer.setAttribute("aria-hidden", String(!state.leftDrawerOpen));
  $("leftDrawerBackdrop").classList.toggle("is-open", state.leftDrawerOpen);
  $("btnLeftDrawer").classList.toggle("active", state.leftDrawerOpen);

  const engGroup = $("engineSwitchGroup");
  if (state.availableEngines.length > 1) {
    engGroup.classList.remove("hidden");
    engGroup.title = s.engineSwitchTitle;
    const html = state.availableEngines.map((eng) => {
      const active = eng.engine === state.host.engine;
      const dotCls = eng.connected ? "live" : (eng.cliAvailable ? "ready" : "off");
      const shortName = eng.engine === "pixinsight" ? "PI" : eng.displayName;
      const tip = `${eng.displayName}${eng.connected ? (eng.mode ? ` (${eng.mode.toUpperCase()})` : " · Live") : (eng.cliAvailable ? " · CLI Auto" : "")}`;
      return `<button type="button" class="seg-btn${active ? " active" : ""}" data-engine="${escapeHtml(eng.engine)}" title="${escapeHtml(tip)}"><span class="eng-dot ${dotCls}"></span><span>${escapeHtml(shortName)}</span></button>`;
    }).join("");
    if (engGroup.dataset.sig !== html) {
      engGroup.innerHTML = html;
      engGroup.dataset.sig = html;
    }
  } else {
    engGroup.classList.add("hidden");
  }

  // Connection status dot
  const dot = $("connDot");
  dot.classList.remove("ok", "err");
  if (state.connected) {
    dot.classList.add("ok");
    const inst = state.runtime?.instanceId !== undefined ? `#${state.runtime.instanceId}` : "";
    dot.title = `${hostName} · ${s.connConnected}${inst ? ` (${inst})` : ""}`;
  } else {
    dot.classList.add("err");
    dot.title = state.connectionError ?? s.hostConnDisconnected(hostName);
  }

  // Unified 4-Peer Stage Mode Switcher & Stage Panes
  document.querySelectorAll<HTMLButtonElement>("#stageModeGroup [data-stage]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.stage === mode);
  });
  ($("stAberration") as HTMLButtonElement).disabled = !activeMedia && !state.activeViewId;

  $("singleStage").classList.toggle("hidden", !inCanvas);
  $("gridStage").classList.toggle("hidden", !inGrid);
  $("aberrationStage").classList.toggle("hidden", !inAberration);
  if (lastSyncedStage !== null && lastSyncedStage !== mode) {
    const stageEl = inCanvas ? $("singleStage") : inGrid ? $("gridStage") : $("aberrationStage");
    pulseClass(stageEl, "stage-enter");
  }
  lastSyncedStage = mode;

  // Explicit A & B pickers in Topbar
  $("viewDd").classList.toggle("hidden", inGrid);
  const showCompareB = inAb || inAberration;
  $("compareBWrap").classList.toggle("hidden", !showCompareB);
  const bLabel = getCompareBLabel();
  const bMedia = !state.compareIsPinned && state.compareMediaId
    ? state.mediaItems.find((m) => m.id === state.compareMediaId) ?? null
    : null;
  $("viewBDdSwatch").innerHTML = bMedia ? mediaDotHtml(bMedia.kind) : "";
  $("viewBDdLabel").textContent = bLabel ?? s.selectBPlaceholder;
  $("viewBDd").title = bLabel ? `${s.badgeRefB}: ${bLabel}` : s.selectBPlaceholder;
  const canSwap = !state.compareIsPinned && Boolean(state.compareViewId || state.compareMediaId) && Boolean(state.activeViewId || state.activeMediaId);
  ($("btnSwapAB") as HTMLButtonElement).disabled = !canSwap;

  // Subtle active plan step pill in Single mode topbar
  const stepChip = $("stepChip");
  const activeStepIdx = state.plan?.steps.findIndex((st) => st.status === "in_progress") ?? -1;
  if (inSingle && state.plan && activeStepIdx >= 0) {
    const activeStep = state.plan.steps[activeStepIdx]!;
    stepChip.textContent = `${activeStepIdx + 1}/${state.plan.steps.length} · ${activeStep.title}`;
    stepChip.title = `${activeStep.title}`;
    stepChip.classList.remove("hidden");
  } else {
    stepChip.classList.add("hidden");
  }

  // Sub-bar Contextual Inspection Tools
  const stfBtn = $("stfDd") as HTMLButtonElement;
  stfBtn.disabled = !inGrid && isExternal;
  $("stfDdLabel").textContent = !inGrid && isExternal ? s.stfExternalLabel : stfLabel(state.stfMode);

  const inspectDd = $("inspectDd");
  inspectDd.classList.toggle("hidden", !inCanvas);
  inspectDd.dataset.filter = state.inspectFilter;
  const inspectSwatch = inspectSwatchHtml(state.inspectFilter);
  const inspectSwatchEl = $("inspectDdSwatch");
  inspectSwatchEl.innerHTML = inspectSwatch;
  inspectSwatchEl.classList.toggle("hidden", !inspectSwatch);
  const inspectLbl = $("inspectDdLabel");
  const richHtml = inspectLabelHtml(state.inspectFilter);
  if (richHtml) {
    inspectLbl.innerHTML = richHtml;
    inspectLbl.style.color = "";
  } else {
    inspectLbl.textContent = inspectLabel(state.inspectFilter);
    inspectLbl.style.color = inspectAccentColor(state.inspectFilter) ?? "";
  }

  $("btnClipOverlay").classList.toggle("hidden", !inCanvas);
  $("btnClipOverlay").classList.toggle("active", state.clipOverlay);
  $("btnRoi").classList.toggle("hidden", !inCanvas);
  $("btnRoi").classList.toggle("active", Boolean(viewer?.isRoiToolActive()));
  $("btnCrosshair").classList.toggle("hidden", !inGrid);
  $("btnCrosshair").classList.toggle("active", state.compareUi.showCrosshair);
  $("btnFetchHiResBar").classList.toggle("hidden", !inGrid || !state.comparison);
  $("aberrationTools").classList.toggle("hidden", !inAberration);
  $("btnResetCrop").classList.toggle("hidden", !inCanvas || isExternal || !state.activeCropRect);

  // Right-aligned sub-bar context badge (Grid title or live 3x3 A/B indicator)
  const subStatus = $("subbarStatus");
  subStatus.classList.remove("slot-a", "slot-b");
  if (inGrid && state.comparison) {
    subStatus.textContent = state.comparison.title;
    subStatus.classList.remove("hidden");
  } else if (inAberration) {
    const hasB = state.aberrationTilesB.some((tile) => Boolean(tile.dataUrl));
    const showingB = state.aberrationShowBefore && hasB;
    const shownName = showingB ? (bLabel ?? getActiveALabel()) : getActiveALabel();
    subStatus.textContent = s.abViewingStatus(showingB ? "B" : "A", shownName);
    subStatus.classList.add(showingB ? "slot-b" : "slot-a");
    subStatus.classList.remove("hidden");
  } else {
    subStatus.classList.add("hidden");
  }

  // Overflow menu visibility & concise labels
  const moreMenu = $("moreMenu");
  moreMenu.classList.toggle("is-open", state.menuOpen);
  moreMenu.toggleAttribute("inert", !state.menuOpen);
  $("btnMoreMenu").classList.toggle("active", state.menuOpen);
  $("mDensityState").textContent = state.density === "guided" ? s.menuDensityGuidedShort : s.menuDensityProShort;
  $("mAnnotations").classList.toggle("hidden", !inCanvas || state.annotations.length === 0);
  $("mAnnotationsLabel").textContent = state.annotationsVisible ? s.menuAnnotationsHideShort : s.menuAnnotationsShowShort;
  $("mSyncStf").classList.toggle("hidden", inGrid || isExternal || !state.activeViewId || !state.host.capabilities.syncHostStf);
  $("mFetchHiRes").classList.toggle("hidden", !inGrid || !state.comparison);
  $("mGridCrop").classList.toggle("hidden", !inGrid || !state.comparison?.rect);
  $("mGridCropLabel").textContent = state.compareUi.useCrop ? s.cmpUseFullBtn : s.cmpUseCropBtn;
  const hasGridNotes = Boolean(state.comparison?.candidates.some((c) => c.summary));
  $("mGridInfo").classList.toggle("hidden", !inGrid || !hasGridNotes);
  $("mFullscreen").classList.toggle("hidden", !state.canFullscreen);
  $("mFullscreenLabel").textContent = state.displayMode === "fullscreen" ? s.btnExitFull : s.btnExpand;

  // Density toggle inside drawer header
  document.querySelectorAll<HTMLButtonElement>("#densityGroup [data-density]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.density === state.density);
  });
  $("densityGroup").classList.toggle("hidden", state.activeDrawer === "versions");

  // 3 Orthogonal Right Drawers: Plan / Diagnostics / Versions (with icons + compact badges)
  const planTotal = state.planSummary?.total ?? state.plan?.steps.length ?? 0;
  const planDone = state.planSummary?.done ?? 0;
  const planOpen = state.planSummary?.unresolvedComments ?? 0;
  const planBadge = `${planTotal > 0 ? `${planDone}/${planTotal}` : ""}${planOpen > 0 ? `·${planOpen}` : ""}`;
  const totalSources = state.images.length + state.mediaItems.length;
  const verBadge = totalSources > 0 ? `${totalSources}` : "";
  const histBadge = state.history && state.history.totalEntries ? `${state.history.position}/${state.history.totalEntries}` : "";

  $("bdgLeftCount").textContent = verBadge;
  $("bdgLeftCount").classList.toggle("hidden", !verBadge);
  $("bdgDrawerPlan").textContent = planBadge;
  $("bdgDrawerPlan").classList.toggle("hidden", !planBadge);
  $("bdgDrawerVersions").textContent = histBadge;
  $("bdgDrawerVersions").classList.toggle("hidden", !histBadge);

  const drawerTitles: Record<Exclude<DrawerKind, "none">, string> = {
    plan: `${s.drawerPlan}${planBadge ? ` ${planBadge}` : ""}`,
    metrics: s.drawerMetrics,
    versions: `${s.drawerVersions}${histBadge ? ` ${histBadge}` : ""}`,
  };
  document.querySelectorAll<HTMLButtonElement>("#drawerGroup [data-drawer]").forEach((btn) => {
    const dk = btn.dataset.drawer as Exclude<DrawerKind, "none">;
    btn.classList.toggle("active", dk === state.activeDrawer);
    btn.title = drawerTitles[dk];
  });

  const drawerPane = $("drawerPane");
  const drawerOpen = state.activeDrawer !== "none";
  drawerPane.classList.toggle("is-open", drawerOpen);
  drawerPane.toggleAttribute("inert", !drawerOpen);
  drawerPane.setAttribute("aria-hidden", String(!drawerOpen));
  $("drawerPlan").classList.toggle("hidden", state.activeDrawer !== "plan");
  $("drawerMetrics").classList.toggle("hidden", state.activeDrawer !== "metrics");
  $("drawerVersions").classList.toggle("hidden", state.activeDrawer !== "versions");
  if (state.activeDrawer !== "none") {
    $("drawerTitle").textContent = drawerTitles[state.activeDrawer];
  }

  // Primary view custom dropdown label & swatch
  const viewSwatch = $("viewDdSwatch");
  const viewLbl = $("viewDdLabel");
  if (activeMedia) {
    viewSwatch.innerHTML = mediaDotHtml(activeMedia.kind);
    viewLbl.textContent = activeMedia.label;
    $("viewDd").title = `${activeMedia.label} (${s.mediaKindLabels[activeMedia.kind]})`;
  } else {
    viewSwatch.innerHTML = "";
    viewLbl.textContent = state.activeViewId || s.noOpenViewsOption;
    $("viewDd").title = state.activeViewId || s.noOpenViewsOption;
  }

  // Diagnostics stage tabs & 32-bit measure button
  document.querySelectorAll<HTMLButtonElement>("#diagStageGroup [data-diag-stage]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.diagStage === state.diagnosticsStage);
  });
  const runMetricsBtn = $("btnRunMetrics") as HTMLButtonElement;
  runMetricsBtn.classList.toggle("hidden", isExternal || !state.host.capabilities.nativeMeasure);

  // Versions drawer — History (host-gated), Working/Masks views, and Reference/External media
  $("secVersionsHistory").classList.toggle("hidden", isExternal || !state.host.capabilities.history);
  $("btnSyncStf").classList.toggle("hidden", isExternal || !state.host.capabilities.syncHostStf);

  const validChecked = Array.from(state.checkedCompareIds).filter((id) =>
    id.startsWith("media:")
      ? state.mediaItems.some((m) => `media:${m.id}` === id)
      : state.images.some((i) => i.id === id),
  );
  const cmpBtn = $("btnCompareBranches") as HTMLButtonElement;
  const cmpCount = validChecked.length >= 2 ? validChecked.length : Math.min(totalSources, 6);
  cmpBtn.disabled = totalSources < 2;
  cmpBtn.textContent = s.versionsCompareCheckedBtn(cmpCount);
  $("btnReopenCompare").classList.toggle("hidden", !state.comparison || inGrid);
  ($("btnPinCurrent") as HTMLButtonElement).disabled = !viewer?.getFrameA();

  const viewList = $("viewList");
  const renderHostRow = (img: OpenImageItem, tag?: string) => {
    const isA = !state.activeMediaId && state.activeViewId === img.id;
    const isB = !state.compareIsPinned && !state.compareMediaId && state.compareViewId === img.id;
    const isChecked = state.checkedCompareIds.has(img.id);
    const fmt = `${img.geometry.width}×${img.geometry.height} · ${img.sample.bits}${img.sample.floatingPoint ? "f" : "i"}${img.astrometry.hasSolution ? " · WCS" : ""}${tag ? ` · ${tag}` : ""}`;
    return `<div class="view-row${isA ? " active-a" : ""}" data-select-a="${escapeHtml(img.id)}">
      <input type="checkbox" class="branch-chk" data-check-branch="${escapeHtml(img.id)}"${isChecked ? " checked" : ""} aria-label="Compare ${escapeHtml(img.id)}"/>
      <div class="view-row-info">
        <div class="view-row-name" title="${escapeHtml(img.id)}">${escapeHtml(img.id)}</div>
        <div class="view-row-meta">${escapeHtml(fmt)}</div>
      </div>
      ${isA ? `<span class="row-badge-a">${escapeHtml(s.rowActiveABadge)}</span>` : ""}
      <button type="button" class="view-tag-btn${isB ? " active-b" : ""}" data-select-b="${escapeHtml(img.id)}" title="${escapeHtml(s.compareBTitle)}">${escapeHtml(isB ? s.versionsBeforeActive : s.versionsSetBeforeBtn)}</button>
    </div>`;
  };

  let nextViewListHtml: string;
  if (state.images.length === 0) {
    nextViewListHtml = `<div class="empty-note">${escapeHtml(state.connected ? s.hostNoOpenImagesSide(hostName) : (state.connectionError ?? s.hostNotRunningSide(hostName)))}</div>`;
  } else {
    const { working, masksTemp } = classifyHostImages(state.images);
    const blocks: string[] = working.map((img) => renderHostRow(img));
    if (masksTemp.length > 0) {
      blocks.push(`<div class="versions-subhead">${escapeHtml(s.groupMasksTemp)} (${masksTemp.length})</div>`);
      for (const img of masksTemp) {
        blocks.push(renderHostRow(img, img.visible === false ? s.mediaBadgeHidden : s.mediaBadgeMask));
      }
    }
    nextViewListHtml = blocks.join("");
  }
  if (nextViewListHtml !== lastViewListHtml) {
    viewList.innerHTML = nextViewListHtml;
    lastViewListHtml = nextViewListHtml;
  }

  const mediaList = $("mediaList");
  const nextMediaListHtml =
    state.mediaItems.length === 0
      ? `<div class="empty-note">${escapeHtml(s.dropMediaHint)}</div>`
      : state.mediaItems.map((m) => {
          const key = `media:${m.id}`;
          const isA = state.activeMediaId === m.id;
          const isB = !state.compareIsPinned && state.compareMediaId === m.id;
          const isChecked = state.checkedCompareIds.has(key);
          const dims = m.width && m.height ? `${m.width}×${m.height} · ` : "";
          const meta = `${dims}${s.mediaKindLabels[m.kind]}`;
          return `<div class="view-row${isA ? " active-a" : ""}" data-select-media="${escapeHtml(m.id)}">
        <input type="checkbox" class="branch-chk" data-check-branch="${escapeHtml(key)}"${isChecked ? " checked" : ""} aria-label="Compare ${escapeHtml(m.label)}"/>
        ${mediaDotHtml(m.kind)}
        <div class="view-row-info">
          <div class="view-row-name" title="${escapeHtml(m.label)}">${escapeHtml(m.label)}</div>
          <div class="view-row-meta">${escapeHtml(meta)}</div>
        </div>
        ${isA ? `<span class="row-badge-a">${escapeHtml(s.rowActiveABadge)}</span>` : ""}
        <button type="button" class="view-tag-btn${isB ? " active-b" : ""}" data-select-media-b="${escapeHtml(m.id)}">${escapeHtml(isB ? s.versionsBeforeActive : s.versionsSetBeforeBtn)}</button>
        <button type="button" class="media-row-del" data-remove-media="${escapeHtml(m.id)}" title="${escapeHtml(s.mediaRemoveTitle)}">×</button>
      </div>`;
        }).join("");
  if (nextMediaListHtml !== lastMediaListHtml) {
    mediaList.innerHTML = nextMediaListHtml;
    lastMediaListHtml = nextMediaListHtml;
  }

  renderAnnotationCard();
  updateTelemetryText();
  syncDock();
}

function showOverlay(title: string, sub: string): void {
  $("overlayTitle").textContent = title;
  $("overlaySub").textContent = sub;
  $("stageOverlay").classList.remove("hidden");
}

function hideOverlay(): void {
  $("stageOverlay").classList.add("hidden");
}

const DUAL_ENGINE_TOOLS = new Set([
  "list_open_images",
  "bifrost_app_render",
  "measure_image",
  "get_history",
  "seek_history",
  "manage_windows",
]);

async function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
): Promise<{ data: T | null; error: string | null; raw: ToolResultLike }> {
  const finalArgs =
    state.availableEngines.length > 1 &&
    DUAL_ENGINE_TOOLS.has(name) &&
    !("engine" in args) &&
    (state.host.engine === "pixinsight" || state.host.engine === "siril" || state.host.engine === "saspro")
      ? { ...args, engine: state.host.engine }
      : args;
  const raw = (await app.callServerTool({ name, arguments: finalArgs })) as ToolResultLike;
  return { data: extractData<T>(raw), error: extractErrorMessage(raw), raw };
}

async function switchHostEngine(nextEngine: "pixinsight" | "siril" | "saspro"): Promise<void> {
  if (nextEngine === state.host.engine) return;
  const targetInfo = state.availableEngines.find((e) => e.engine === nextEngine);
  const label = targetInfo?.displayName ?? (nextEngine === "siril" ? "Siril" : nextEngine === "saspro" ? "SASpro" : "PixInsight");
  setBusy(t().busySwitchingEngine(label));
  try {
    const { raw, error } = await callTool<StudioInitData>("bifrost_app_switch_engine", { engine: nextEngine });
    if (error) {
      showToast(t().toastEngineSwitchFailed(error), 3200);
      return;
    }
    bumpAllHostCaches();
    lastViewListHtml = "";
    viewer?.setFrameA(null);
    viewer?.setFrameB(null);
    viewer?.setRoiRect(null);
    state.roiRect = null;
    state.roiLiveStats = null;
    state.history = null;
    await handleIncomingToolResult(raw);
    showToast(t().toastEngineSwitched(label));
  } finally {
    setBusy(null);
  }
}

async function fetchViewFrame(
  viewId: string,
  options: { stf?: StfMode; rect?: [number, number, number, number] | null; maxEdge?: number } = {},
): Promise<{ payload: RenderPayload; frame: LoadedFrame }> {
  const args: Record<string, unknown> = {
    viewId,
    stf: options.stf ?? state.stfMode,
    maxEdge: options.maxEdge ?? 1600,
    quality: 90,
  };
  if (options.rect) args.rect = [...options.rect];

  const { data, error } = await callTool<RenderPayload>("bifrost_app_render", args);
  if (error || !data?.dataUrl) throw new Error(error ?? `Unable to render ${viewId}`);

  const img = await loadImageElement(data.dataUrl);
  const sourceWidth = data.sourceWidth || data.width || img.naturalWidth;
  const sourceHeight = data.sourceHeight || data.height || img.naturalHeight;
  const cropRect = normalizeRect(data.cropRect, sourceWidth, sourceHeight);
  const payload: RenderPayload = {
    ...data,
    viewId: data.viewId || viewId,
    width: data.width || img.naturalWidth,
    height: data.height || img.naturalHeight,
    sourceWidth,
    sourceHeight,
    cropRect,
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  };
  return {
    payload,
    frame: {
      label: payload.viewId,
      image: img,
      width: payload.width,
      height: payload.height,
      sourceWidth: payload.sourceWidth,
      sourceHeight: payload.sourceHeight,
      cropRect: payload.cropRect,
    },
  };
}

async function loadMediaFrame(item: StudioMediaItem): Promise<{ payload: RenderPayload; frame: LoadedFrame }> {
  const img = await loadImageElement(item.dataUrl);
  const w = img.naturalWidth || item.width || 1;
  const h = img.naturalHeight || item.height || 1;
  item.width = w;
  item.height = h;
  const cropRect: [number, number, number, number] = [0, 0, w, h];
  return {
    payload: {
      viewId: item.label,
      dataUrl: item.dataUrl,
      width: w,
      height: h,
      sourceWidth: w,
      sourceHeight: h,
      cropRect,
      stfMode: "asis",
      warnings: [],
    },
    frame: {
      label: item.label,
      image: img,
      width: w,
      height: h,
      sourceWidth: w,
      sourceHeight: h,
      cropRect,
    },
  };
}

async function importLocalMediaFiles(files: FileList | File[]): Promise<void> {
  const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
  if (list.length === 0) return;
  let lastId: string | null = null;
  for (const file of list) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
    const label = file.name.replace(/\.[^.]+$/, "") || file.name;
    const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    state.mediaItems.push({
      id,
      label,
      kind: "reference",
      dataUrl,
      bytes: file.size,
      localUpload: true,
    });
    lastId = id;
    showToast(t().mediaToastAdded(label));
  }
  if (lastId) {
    if (state.mediaImportTarget === "B") {
      state.mediaImportTarget = "A";
      state.compareIsPinned = false;
      state.compareViewId = null;
      state.compareMediaId = lastId;
      state.stageMode = "ab";
      syncChrome();
      await renderActiveViews(true);
      return;
    }
    state.activeMediaId = lastId;
    state.activeCropRect = null;
    if (state.stageMode === "grid") state.stageMode = "single";
    viewer?.setRoiRect(null);
    syncChrome();
    if (state.stageMode === "aberration") await openAberrationInspector();
    else await renderActiveViews(false);
  }
}

async function renderActiveViews(preserveViewport = false): Promise<void> {
  const s = t();
  const hostName = state.host.displayName;
  const activeMedia = state.activeMediaId ? state.mediaItems.find((m) => m.id === state.activeMediaId) ?? null : null;

  if (!activeMedia && !state.activeViewId) {
    viewer?.setFrameA(null);
    showOverlay(
      state.connected ? s.hostNoImageTitle(hostName) : s.hostDisconnectedTitle(hostName),
      state.connected ? s.hostNoImageSub(hostName) : (state.connectionError ?? s.hostDisconnectedSub(hostName)),
    );
    syncChrome();
    return;
  }

  const seq = ++renderSeq;
  state.renderingFrame = true;
  if (state.activeDrawer === "metrics" && !state.frameDiagA) {
    renderMetricsView();
  }
  setBusy(s.busyRendering(activeMedia ? activeMedia.label : state.activeViewId!));
  try {
    const prevFrameA = viewer?.getFrameA() ?? null;
    const prevRender = state.lastRenderA;

    const resA = activeMedia
      ? await loadMediaFrame(activeMedia)
      : await fetchViewFrame(state.activeViewId!, {
          stf: state.stfMode,
          rect: state.activeCropRect,
        });
    if (seq !== renderSeq) return;

    // Automatic pixel-change cache invalidation + Before-frame memory for host edits
    const sameCropRect = Boolean(
      prevRender &&
      prevRender.cropRect[0] === resA.payload.cropRect[0] &&
      prevRender.cropRect[1] === resA.payload.cropRect[1] &&
      prevRender.cropRect[2] === resA.payload.cropRect[2] &&
      prevRender.cropRect[3] === resA.payload.cropRect[3],
    );
    const hostPixelsChanged = Boolean(
      !activeMedia &&
      prevRender &&
      sameCropRect &&
      prevRender.viewId === resA.payload.viewId &&
      prevRender.stfMode === resA.payload.stfMode &&
      prevRender.dataUrl &&
      prevRender.dataUrl !== resA.payload.dataUrl,
    );
    if (hostPixelsChanged) {
      bumpViewCache(resA.payload.viewId);
    }
    if (
      hostPixelsChanged &&
      !state.compareIsPinned &&
      !state.compareViewId &&
      !state.compareMediaId &&
      prevFrameA
    ) {
      viewer?.setFrameB({ ...prevFrameA, label: `${prevFrameA.label} (${s.autoBeforeLabel})` });
      showToast(s.toastAutoBeforeReady, 3200);
    }

    if (!activeMedia) {
      state.connected = true;
      state.connectionError = null;
    }
    state.lastRenderA = resA.payload;
    viewer?.setFrameA(resA.frame, preserveViewport);
    hideOverlay();

    if (!state.compareIsPinned && state.compareMediaId) {
      const refMedia = state.mediaItems.find((m) => m.id === state.compareMediaId);
      if (refMedia) {
        try {
          const resB = await loadMediaFrame(refMedia);
          if (seq !== renderSeq) return;
          viewer?.setFrameB(resB.frame);
          viewer?.setCompareMode(state.stageMode === "ab" ? "split" : "single");
        } catch (err) {
          showToast(t().toastCompareBError(err instanceof Error ? err.message : String(err)));
        }
      }
    } else if (!state.compareIsPinned && state.compareViewId) {
      try {
        const resB = await fetchViewFrame(state.compareViewId, {
          stf: state.stfMode,
          rect: activeMedia ? null : state.activeCropRect,
        });
        if (seq !== renderSeq) return;
        viewer?.setFrameB(resB.frame);
        viewer?.setCompareMode(state.stageMode === "ab" ? "split" : "single");
      } catch (err) {
        showToast(t().toastCompareBError(err instanceof Error ? err.message : String(err)));
      }
    }
  } catch (err) {
    if (seq !== renderSeq) return;
    showOverlay(t().overlayRenderFailed, err instanceof Error ? err.message : String(err));
  } finally {
    if (seq === renderSeq) {
      state.renderingFrame = false;
      setBusy(null);
      syncChrome();
      if (state.activeDrawer === "metrics" && !state.frameDiagA) {
        renderMetricsView();
      }
    }
  }
}

async function refreshOpenImages(autoLoadFirst = false, invalidateCaches = false): Promise<void> {
  const hostName = state.host.displayName;
  if (invalidateCaches) bumpAllHostCaches();
  setBusy(t().busyRefreshing);
  try {
    const { data, error } = await callTool<{ images?: OpenImageItem[]; runtime?: RuntimeIdentity | null }>("list_open_images", {});
    if (error) {
      state.connected = false;
      state.connectionError = error;
      state.images = [];
      if (!state.activeMediaId) {
        showOverlay(t().hostDisconnectedTitle(hostName), error);
      }
      return;
    }
    state.connected = true;
    state.connectionError = null;
    state.images = data?.images ?? [];
    if (data?.runtime) state.runtime = data.runtime;

    const ids = new Set(state.images.map((i) => i.id));
    if (state.activeViewId && !ids.has(state.activeViewId) && !state.activeViewId.includes("->")) {
      state.activeViewId = state.images[0]?.id ?? null;
      state.activeCropRect = null;
    } else if (!state.activeViewId && autoLoadFirst && state.images.length > 0) {
      state.activeViewId = state.images[0]!.id;
    }
    if (state.compareViewId && !ids.has(state.compareViewId)) {
      state.compareViewId = null;
      if (!state.compareIsPinned && !state.compareMediaId) {
        viewer?.setFrameB(null);
        if (state.stageMode === "ab") viewer?.setCompareMode("single");
      }
    }

    if (state.stageMode === "grid" && state.comparison) {
      await renderGridThumbnails(false);
    } else if (state.stageMode === "aberration" && (state.activeMediaId || state.activeViewId)) {
      await openAberrationInspector(invalidateCaches);
    } else if (state.activeMediaId || state.activeViewId) {
      await renderActiveViews(true);
    } else {
      state.stageMode = "single";
      viewer?.setFrameA(null);
      showOverlay(t().hostNoImageTitle(hostName), t().hostNoImageSub(hostName));
    }
  } finally {
    setBusy(null);
    syncChrome();
  }
}

// --- 3x3 Native 1:1 Aberration Inspector ---

function computeAberrationRects(sw: number, sh: number, size: number): Array<[number, number, number, number]> {
  const s = Math.max(64, Math.min(size, Math.floor(Math.min(sw, sh) / 3)));
  const inset = Math.min(48, Math.round(Math.min(sw, sh) * 0.02));
  const xs = [inset, Math.max(0, Math.round((sw - s) * 0.5)), Math.max(0, sw - s - inset)];
  const ys = [inset, Math.max(0, Math.round((sh - s) * 0.5)), Math.max(0, sh - s - inset)];
  const rects: Array<[number, number, number, number]> = [];
  for (const y0 of ys) {
    for (const x0 of xs) {
      rects.push([x0, y0, Math.min(sw, x0 + s), Math.min(sh, y0 + s)]);
    }
  }
  return rects;
}

function cropElementToDataUrl(img: HTMLImageElement, rect: [number, number, number, number]): string {
  const w = Math.max(1, rect[2] - rect[0]);
  const h = Math.max(1, rect[3] - rect[1]);
  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const octx = off.getContext("2d");
  if (!octx) return "";
  octx.drawImage(img, rect[0], rect[1], w, h, 0, 0, w, h);
  return off.toDataURL("image/jpeg", 0.94);
}

function renderAberrationGridDom(): void {
  const s = t();
  const bLabel = getCompareBLabel();
  const hasBefore = state.aberrationTilesB.some((tile) => Boolean(tile.dataUrl));
  const showingB = state.aberrationShowBefore && hasBefore;

  const blinkBtn = $("btnAberrationBlink");
  blinkBtn.classList.toggle("hidden", !hasBefore);
  blinkBtn.classList.toggle("active", showingB);
  if (bLabel) {
    blinkBtn.textContent = showingB ? s.abBlinkActiveBtn(bLabel) : s.abBlinkBtn(bLabel);
  }

  const subStatus = $("subbarStatus");
  if (state.stageMode === "aberration") {
    subStatus.classList.remove("slot-a", "slot-b", "hidden");
    const shownName = showingB ? (bLabel ?? getActiveALabel()) : getActiveALabel();
    subStatus.textContent = s.abViewingStatus(showingB ? "B" : "A", shownName);
    subStatus.classList.add(showingB ? "slot-b" : "slot-a");
  }

  document.querySelectorAll<HTMLButtonElement>("#aberrationSizeGroup [data-ab-size]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.abSize) === state.aberrationTileSize);
  });

  const cachedMetrics = !state.activeMediaId ? getCachedMetrics(state.activeViewId) : null;
  const psf = cachedMetrics?.psf;
  const zoneFwhm: Record<number, number | null> = {
    0: psf?.zones.tl.fwhmPx ?? null,
    2: psf?.zones.tr.fwhmPx ?? null,
    4: psf?.zones.center.fwhmPx ?? null,
    6: psf?.zones.bl.fwhmPx ?? null,
    8: psf?.zones.br.fwhmPx ?? null,
  };

  const tiles = showingB ? state.aberrationTilesB : state.aberrationTilesA;
  const grid = $("aberrationGrid");
  grid.innerHTML = s.aberrationTileLabels.map((lbl, idx) => {
    const tile = tiles[idx];
    const fwhm = zoneFwhm[idx];
    const fwhmHtml = fwhm !== null && fwhm !== undefined ? `<span class="ab-fwhm mono">${fwhm.toFixed(2)}px</span>` : "";
    const body = tile?.dataUrl
      ? `<img src="${tile.dataUrl}" class="ab-img" alt="${escapeHtml(lbl)}" draggable="false"/>`
      : `<div class="ab-loading">${escapeHtml(s.cmpLoadingThumb)}</div>`;
    return `<button type="button" class="ab-tile${idx === 4 ? " ab-center" : ""}" data-ab-idx="${idx}" title="${escapeHtml(lbl)}">
      ${body}
      <span class="ab-tag">${escapeHtml(lbl)}${fwhmHtml}</span>
    </button>`;
  }).join("");
}

function patchAberrationTileDom(idx: number, dataUrl: string): void {
  const tileBtn = $("aberrationGrid").querySelector<HTMLElement>(`[data-ab-idx="${idx}"]`);
  if (!tileBtn) return;
  const existingImg = tileBtn.querySelector<HTMLImageElement>("img.ab-img");
  if (existingImg) {
    existingImg.src = dataUrl;
    return;
  }
  const loading = tileBtn.querySelector(".ab-loading");
  const img = document.createElement("img");
  img.src = dataUrl;
  img.className = "ab-img";
  img.alt = tileBtn.title;
  img.draggable = false;
  if (loading) loading.replaceWith(img);
  else tileBtn.prepend(img);
}

async function openAberrationInspector(forceRefresh = false): Promise<void> {
  const activeMedia = state.activeMediaId ? state.mediaItems.find((m) => m.id === state.activeMediaId) ?? null : null;
  if (!activeMedia && !state.activeViewId) return;

  const seq = ++aberrationSeq;
  state.stageMode = "aberration";
  state.aberrationShowBefore = false;

  const tileSize = state.aberrationTileSize;

  if (activeMedia) {
    const cacheKey = `media:${activeMedia.id}|${tileSize}`;
    const cached = !forceRefresh ? aberrationTileCache.get(cacheKey) : undefined;
    if (cached) {
      state.aberrationTilesA = cached;
      state.aberrationTilesB = [];
      syncChrome();
      renderAberrationGridDom();
      return;
    }
    const img = await loadImageElement(activeMedia.dataUrl);
    if (seq !== aberrationSeq) return;
    const sw = img.naturalWidth || 1;
    const sh = img.naturalHeight || 1;
    const rects = computeAberrationRects(sw, sh, tileSize);
    const cropped = rects.map((rect) => ({ rect, dataUrl: cropElementToDataUrl(img, rect) }));
    setCachedAberrationTiles(cacheKey, cropped);
    state.aberrationTilesA = cropped;
    state.aberrationTilesB = [];
    syncChrome();
    renderAberrationGridDom();
    return;
  }

  const viewId = state.activeViewId!;
  const beforeId = !state.compareIsPinned && state.compareViewId && state.compareViewId !== viewId
    ? state.compareViewId
    : null;
  const keyA = `host:${viewId}|${state.stfMode}|${tileSize}|${getViewEpoch(viewId)}`;
  const keyB = beforeId ? `host:${beforeId}|${state.stfMode}|${tileSize}|${getViewEpoch(beforeId)}` : null;

  const cachedA = !forceRefresh ? aberrationTileCache.get(keyA) : undefined;
  const cachedB = !forceRefresh && keyB ? aberrationTileCache.get(keyB) : undefined;

  let sw = state.lastRenderA?.viewId === viewId ? state.lastRenderA.sourceWidth : 0;
  let sh = state.lastRenderA?.viewId === viewId ? state.lastRenderA.sourceHeight : 0;
  if (sw <= 0 || sh <= 0) {
    const imgMeta = state.images.find((i) => i.id === viewId);
    sw = imgMeta?.geometry.width ?? 2048;
    sh = imgMeta?.geometry.height ?? 2048;
  }
  const rects = computeAberrationRects(sw, sh, tileSize);

  state.aberrationTilesA = cachedA ? cachedA.map((item) => ({ ...item })) : rects.map((rect) => ({ rect, dataUrl: null }));
  state.aberrationTilesB = cachedB ? cachedB.map((item) => ({ ...item })) : [];
  syncChrome();
  renderAberrationGridDom();

  // Instant 0ms return when both A (and optional Before B) are already cached!
  if (cachedA && (!beforeId || cachedB)) {
    return;
  }

  if (!cachedA) {
    setBusy(t().aberrationLoading);
    try {
      await Promise.all(rects.map(async (rect, idx) => {
        try {
          const { data, error } = await callTool<RenderPayload>("bifrost_app_render", {
            viewId,
            stf: state.stfMode,
            rect: [...rect],
            maxEdge: tileSize,
            quality: 94,
          });
          if (seq !== aberrationSeq || error || !data?.dataUrl) return;
          state.aberrationTilesA[idx] = { rect, dataUrl: data.dataUrl };
          if (!state.aberrationShowBefore) patchAberrationTileDom(idx, data.dataUrl);
        } catch {}
      }));
      if (seq === aberrationSeq && state.aberrationTilesA.every((item) => Boolean(item.dataUrl))) {
        setCachedAberrationTiles(
          keyA,
          state.aberrationTilesA.map((item) => ({ rect: item.rect, dataUrl: item.dataUrl! })),
        );
      }
    } finally {
      if (seq === aberrationSeq) setBusy(null);
    }
  }

  // Silently preload Before B tiles in background so Space blinks all 9 tiles without blocking or flickering A.
  if (seq === aberrationSeq && beforeId && keyB && !cachedB) {
    const tilesB: Array<{ rect: [number, number, number, number]; dataUrl: string | null }> = rects.map((rect) => ({ rect, dataUrl: null }));
    state.aberrationTilesB = tilesB;
    await Promise.all(rects.map(async (rect, idx) => {
      try {
        const { data, error } = await callTool<RenderPayload>("bifrost_app_render", {
          viewId: beforeId,
          stf: state.stfMode,
          rect: [...rect],
          maxEdge: tileSize,
          quality: 94,
        });
        if (seq !== aberrationSeq || error || !data?.dataUrl) return;
        tilesB[idx] = { rect, dataUrl: data.dataUrl };
      } catch {}
    }));
    if (seq === aberrationSeq) {
      if (tilesB.every((item) => Boolean(item.dataUrl))) {
        setCachedAberrationTiles(
          keyB,
          tilesB.map((item) => ({ rect: item.rect, dataUrl: item.dataUrl! })),
        );
      }
      renderAberrationGridDom();
    }
  }
}

function closeAberrationInspector(): void {
  if (state.stageMode !== "aberration") return;
  state.stageMode = "single";
  state.aberrationShowBefore = false;
  aberrationSeq += 1;
  viewer?.setCompareMode("single");
  syncChrome();
  viewer?.draw();
}

function autoPickCompareBIfMissing(): boolean {
  if (state.compareIsPinned || state.compareViewId || state.compareMediaId) return true;
  if (viewer?.getFrameB()) {
    state.compareIsPinned = true;
    return true;
  }
  const otherHost = state.images.find((img) => state.activeMediaId || img.id !== state.activeViewId);
  if (otherHost) {
    state.compareViewId = otherHost.id;
    state.compareMediaId = null;
    state.compareIsPinned = false;
    return true;
  }
  const otherMedia = state.mediaItems.find((m) => m.id !== state.activeMediaId);
  if (otherMedia) {
    state.compareMediaId = otherMedia.id;
    state.compareViewId = null;
    state.compareIsPinned = false;
    return true;
  }
  return false;
}

async function setStageMode(next: StageMode): Promise<void> {
  if (next === state.stageMode && next !== "aberration") return;
  if (next !== "aberration") {
    state.aberrationShowBefore = false;
    aberrationSeq += 1;
  }

  if (next === "single") {
    state.stageMode = "single";
    viewer?.setCompareMode("single");
    syncChrome();
    if (!viewer?.getFrameA() && (state.activeViewId || state.activeMediaId)) {
      await renderActiveViews(false);
    } else {
      viewer?.draw();
    }
    return;
  }

  if (next === "ab") {
    const hasB = autoPickCompareBIfMissing();
    state.stageMode = "ab";
    if (!hasB) {
      viewer?.setCompareMode("single");
      syncChrome();
      showToast(t().toastNeedSecondView, 3200);
      return;
    }
    syncChrome();
    const bLabel = getCompareBLabel();
    const curB = viewer?.getFrameB();
    if (!viewer?.getFrameA() || (!state.compareIsPinned && bLabel && curB?.label !== bLabel)) {
      await renderActiveViews(true);
    }
    viewer?.setCompareMode(viewer.getFrameB() ? "split" : "single");
    syncChrome();
    return;
  }

  if (next === "grid") {
    if (state.comparison && state.comparison.candidates.length >= 2) {
      state.stageMode = "grid";
      syncChrome();
      renderGridSection(false);
      syncedCompare?.drawAll();
      if (state.compareUi.thumbs.size === 0) void renderGridThumbnails(true);
    } else if (state.images.length + state.mediaItems.length >= 2) {
      launchCompareFromBranches();
    } else {
      state.stageMode = "grid";
      syncChrome();
      renderGridSection(true);
    }
    return;
  }

  if (next === "aberration") {
    await openAberrationInspector();
  }
}

async function swapAB(): Promise<void> {
  if (state.compareIsPinned) return;
  if (!state.compareViewId && !state.compareMediaId) return;
  const prevAView = state.activeViewId;
  const prevAMedia = state.activeMediaId;
  const prevBView = state.compareViewId;
  const prevBMedia = state.compareMediaId;

  if (prevBMedia) {
    state.activeMediaId = prevBMedia;
  } else if (prevBView) {
    state.activeMediaId = null;
    state.activeViewId = prevBView;
  }

  if (prevAMedia) {
    state.compareMediaId = prevAMedia;
    state.compareViewId = null;
  } else if (prevAView) {
    state.compareViewId = prevAView;
    state.compareMediaId = null;
  }

  state.activeCropRect = null;
  viewer?.setRoiRect(null);
  syncChrome();
  if (state.stageMode === "aberration") {
    await openAberrationInspector();
  } else {
    await renderActiveViews(true);
  }
  if (state.activeDrawer === "metrics") {
    renderMetricsView();
    if (!state.activeMediaId && state.host.capabilities.nativeMeasure && !hasStageMetrics(getCachedMetrics(state.activeViewId), state.diagnosticsStage)) {
      void runDiagnostics();
    }
  }
  if (state.activeDrawer === "versions" && !state.activeMediaId && state.host.capabilities.history) {
    void loadHistory();
  }
  showToast(t().toastSwappedAB);
}

function toggleLeftDrawer(force?: boolean): void {
  const next = force !== undefined ? force : !state.leftDrawerOpen;
  if (next === state.leftDrawerOpen) return;
  state.leftDrawerOpen = next;
  saveLeftDrawerPreference(next);
  syncChrome();
  viewer?.draw();
  syncedCompare?.drawAll();
}

function stepActiveView(delta: -1 | 1): void {
  const { working, masksTemp } = classifyHostImages(state.images);
  const ordered: Array<{ kind: "host" | "media"; id: string }> = [
    ...working.map((img) => ({ kind: "host" as const, id: img.id })),
    ...masksTemp.map((img) => ({ kind: "host" as const, id: img.id })),
    ...state.mediaItems.map((m) => ({ kind: "media" as const, id: m.id })),
  ];
  if (ordered.length < 2) return;
  const curIdx = ordered.findIndex((item) =>
    item.kind === "media"
      ? state.activeMediaId === item.id
      : !state.activeMediaId && state.activeViewId === item.id,
  );
  const nextIdx = (curIdx + delta + ordered.length) % ordered.length;
  const target = ordered[nextIdx]!;
  state.activeCropRect = null;
  viewer?.setRoiRect(null);
  if (state.stageMode === "grid") state.stageMode = "single";
  if (target.kind === "media") {
    state.activeMediaId = target.id;
    syncChrome();
    if (state.stageMode === "aberration") void openAberrationInspector();
    else void renderActiveViews(false);
    if (state.activeDrawer === "metrics") renderMetricsView();
  } else {
    state.activeMediaId = null;
    state.activeViewId = target.id;
    syncChrome();
    if (state.stageMode === "aberration") void openAberrationInspector();
    else void renderActiveViews(false);
    if (state.activeDrawer === "metrics") {
      renderMetricsView();
      if (state.host.capabilities.nativeMeasure && !hasStageMetrics(getCachedMetrics(target.id), state.diagnosticsStage)) {
        void runDiagnostics();
      }
    }
    if (state.activeDrawer === "versions" && state.host.capabilities.history) void loadHistory();
  }
}

async function jumpToZoneCrop(zoneKey: "tl" | "tr" | "center" | "bl" | "br"): Promise<void> {
  const s = t();
  const labelMap: Record<typeof zoneKey, string> = {
    tl: s.psfZoneTL,
    tr: s.psfZoneTR,
    center: s.psfZoneCenter,
    bl: s.psfZoneBL,
    br: s.psfZoneBR,
  };
  const sw = state.lastRenderA?.sourceWidth ?? state.metrics?.psf?.width ?? 4096;
  const sh = state.lastRenderA?.sourceHeight ?? state.metrics?.psf?.height ?? 4096;
  const size = Math.min(512, Math.floor(Math.min(sw, sh) * 0.35));
  const inset = Math.min(48, Math.round(Math.min(sw, sh) * 0.02));
  let x0 = Math.round((sw - size) * 0.5);
  let y0 = Math.round((sh - size) * 0.5);
  if (zoneKey === "tl" || zoneKey === "bl") x0 = inset;
  if (zoneKey === "tr" || zoneKey === "br") x0 = Math.max(0, sw - size - inset);
  if (zoneKey === "tl" || zoneKey === "tr") y0 = inset;
  if (zoneKey === "bl" || zoneKey === "br") y0 = Math.max(0, sh - size - inset);
  const rect: [number, number, number, number] = [x0, y0, Math.min(sw, x0 + size), Math.min(sh, y0 + size)];

  state.stageMode = "single";
  state.aberrationShowBefore = false;
  viewer?.setCompareMode("single");
  if (state.activeMediaId) {
    syncChrome();
    viewer?.focusSourceRect(rect);
  } else {
    state.activeCropRect = rect;
    syncChrome();
    await renderActiveViews(false);
  }
  showToast(s.toastZoneCrop(labelMap[zoneKey]));
}

// --- On-Demand Multi-Branch Synchronized Compare Sub-view ---

function renderGridSection(forceRebuild = false): void {
  const container = $("gridStage");
  const existingSession = container.querySelector<HTMLElement>("[data-cmp-session]")?.dataset.cmpSession ?? null;

  if (!forceRebuild && state.comparison && existingSession === state.comparison.id) {
    patchGridStageDom(container, state.comparison, state.compareUi, t());
    syncChrome();
    return;
  }

  container.innerHTML = renderGridStage(
    state.comparison,
    state.compareUi,
    t(),
    { canMessage: state.canMessage },
    state.images.length,
  );
  if (state.comparison) {
    syncedCompare?.attachCanvases(container);
  }
  syncChrome();
}

async function fetchGridHiResTiles(visibleNorm: [number, number, number, number]): Promise<void> {
  const session = state.comparison;
  if (!session || session.candidates.length === 0) return;
  const seq = ++compareHiResSeq;
  state.compareUi.hiResBusy = true;
  syncDock();

  try {
    await Promise.all(session.candidates.map(async (cand) => {
      if (cand.exists === false || cand.viewId.startsWith("media:")) return;
      const prev = state.compareUi.thumbs.get(cand.viewId);
      const sw = prev?.width ?? cand.width ?? 0;
      const sh = prev?.height ?? cand.height ?? 0;
      if (sw <= 0 || sh <= 0) return;
      const x0 = Math.max(0, Math.min(sw - 2, Math.floor(visibleNorm[0] * sw)));
      const y0 = Math.max(0, Math.min(sh - 2, Math.floor(visibleNorm[1] * sh)));
      const x1 = Math.max(x0 + 2, Math.min(sw, Math.ceil(visibleNorm[2] * sw)));
      const y1 = Math.max(y0 + 2, Math.min(sh, Math.ceil(visibleNorm[3] * sh)));
      try {
        const effectiveStf = cand.stf ?? state.stfMode;
        const { data, error } = await callTool<RenderPayload>("bifrost_app_render", {
          viewId: cand.viewId,
          stf: effectiveStf,
          rect: [x0, y0, x1, y1],
          maxEdge: 1200,
          quality: 92,
        });
        if (seq !== compareHiResSeq || error || !data?.dataUrl) return;
        const img = await loadImageElement(data.dataUrl);
        if (seq !== compareHiResSeq) return;
        const cropRect = normalizeRect(data.cropRect, sw, sh);
        syncedCompare?.setHiResTile(cand.viewId, cropRect, img);
        const cur = state.compareUi.thumbs.get(cand.viewId);
        if (cur) {
          cur.hiResReady = true;
          cur.renderMs = data.renderMs;
        }
        renderGridSection(false);
      } catch {}
    }));
  } finally {
    if (seq === compareHiResSeq) {
      state.compareUi.hiResBusy = false;
      syncDock();
    }
  }
}

async function renderGridThumbnails(resetViewport = false): Promise<void> {
  const session = state.comparison;
  if (!session || session.candidates.length === 0) return;
  const seq = ++compareRenderSeq;
  compareHiResSeq += 1;
  state.compareUi.hiResBusy = false;
  syncedCompare?.resetSession(resetViewport);
  const rect = state.compareUi.useCrop ? session.rect : null;

  for (const cand of session.candidates) {
    if (cand.exists === false) continue;
    state.compareUi.thumbs.set(cand.viewId, { status: "loading", hiResReady: false });
  }
  renderGridSection(false);

  await Promise.all(session.candidates.map(async (cand) => {
    if (cand.exists === false) return;
    try {
      if (cand.viewId.startsWith("media:")) {
        const mediaId = cand.viewId.slice("media:".length);
        const mediaItem = state.mediaItems.find((m) => m.id === mediaId);
        if (!mediaItem) {
          state.compareUi.thumbs.set(cand.viewId, { status: "error", error: "Media unavailable" });
        } else {
          const img = await loadImageElement(mediaItem.dataUrl);
          if (seq !== compareRenderSeq) return;
          const sw = img.naturalWidth || 1;
          const sh = img.naturalHeight || 1;
          mediaItem.width = sw;
          mediaItem.height = sh;
          state.compareUi.thumbs.set(cand.viewId, {
            status: "ready",
            width: sw,
            height: sh,
            hiResReady: true,
          });
          syncedCompare?.setBaseFrame(cand.viewId, sw, sh, [0, 0, sw, sh], img);
        }
        renderGridSection(false);
        return;
      }

      const effectiveStf = cand.stf ?? state.stfMode;
      const args: Record<string, unknown> = {
        viewId: cand.viewId,
        stf: effectiveStf,
        maxEdge: 960,
        quality: 88,
      };
      if (rect) args.rect = [...rect];
      const { data, error } = await callTool<RenderPayload>("bifrost_app_render", args);
      if (seq !== compareRenderSeq) return;
      if (error || !data?.dataUrl) {
        state.compareUi.thumbs.set(cand.viewId, { status: "error", error: error ?? "Render failed" });
      } else {
        const img = await loadImageElement(data.dataUrl);
        if (seq !== compareRenderSeq) return;
        const sw = data.sourceWidth || data.width || img.naturalWidth;
        const sh = data.sourceHeight || data.height || img.naturalHeight;
        const cropRect = normalizeRect(data.cropRect, sw, sh);
        state.compareUi.thumbs.set(cand.viewId, {
          status: "ready",
          width: sw,
          height: sh,
          renderMs: data.renderMs,
          hiResReady: false,
        });
        syncedCompare?.setBaseFrame(cand.viewId, sw, sh, cropRect, img);
      }
    } catch (err) {
      if (seq !== compareRenderSeq) return;
      state.compareUi.thumbs.set(cand.viewId, {
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
    renderGridSection(false);
  }));
}

function activateComparison(session: ComparisonSession | null, triggerRender = true): void {
  const prevId = state.comparison?.id ?? null;
  state.comparison = session;
  if (!session) {
    state.compareUi.selectedViewId = null;
    state.compareUi.pairA = null;
    state.compareUi.pairB = null;
    state.compareUi.hiResBusy = false;
    state.compareUi.thumbs.clear();
    syncedCompare?.resetSession(true);
    renderGridSection(true);
    return;
  }
  const isNew = session.id !== prevId;
  if (isNew) {
    state.compareUi.selectedViewId = null;
    state.stfMode = session.stf;
    state.compareUi.useCrop = Boolean(session.rect);
    state.compareUi.hiResBusy = false;
    state.compareUi.pairA = session.candidates[0]?.viewId ?? null;
    state.compareUi.pairB = session.candidates[1]?.viewId ?? null;
    state.compareUi.thumbs.clear();
    syncedCompare?.resetSession(true);
  }
  renderGridSection(isNew);
  if (triggerRender) void renderGridThumbnails(isNew);
}

function launchCompareFromBranches(): void {
  const checkedHost = state.images.filter((i) => state.checkedCompareIds.has(i.id));
  const checkedMedia = state.mediaItems.filter((m) => state.checkedCompareIds.has(`media:${m.id}`));
  const checkedCount = checkedHost.length + checkedMedia.length;

  const candidates = checkedCount >= 2
    ? [
        ...checkedHost.map((img) => ({
          viewId: img.id,
          label: img.id,
          width: img.geometry.width,
          height: img.geometry.height,
          exists: true,
        })),
        ...checkedMedia.map((m) => ({
          viewId: `media:${m.id}`,
          label: m.label,
          width: m.width,
          height: m.height,
          exists: true,
        })),
      ].slice(0, 6)
    : [
        ...state.images.map((img) => ({
          viewId: img.id,
          label: img.id,
          width: img.geometry.width,
          height: img.geometry.height,
          exists: true,
        })),
        ...state.mediaItems.map((m) => ({
          viewId: `media:${m.id}`,
          label: m.label,
          width: m.width,
          height: m.height,
          exists: true,
        })),
      ].slice(0, 6);

  if (candidates.length < 2) return;
  state.aberrationShowBefore = false;
  state.stageMode = "grid";
  activateComparison({
    id: `local_${Date.now()}`,
    title: `${candidates.length} ${t().drawerVersions}`,
    stf: state.stfMode,
    rect: null,
    candidates,
    createdAt: new Date().toISOString(),
  }, true);
  syncChrome();
}

async function exitCompareToDarkroom(targetViewId?: string, beforeViewId?: string): Promise<void> {
  if (targetViewId) {
    if (targetViewId.startsWith("media:")) {
      state.activeMediaId = targetViewId.slice("media:".length);
    } else {
      state.activeMediaId = null;
      state.activeViewId = targetViewId;
    }
    state.activeCropRect = null;
  }
  if (beforeViewId && beforeViewId !== targetViewId) {
    state.compareIsPinned = false;
    if (beforeViewId.startsWith("media:")) {
      state.compareMediaId = beforeViewId.slice("media:".length);
      state.compareViewId = null;
    } else {
      state.compareViewId = beforeViewId;
      state.compareMediaId = null;
    }
    state.stageMode = "ab";
  } else {
    state.stageMode = "single";
    viewer?.setCompareMode("single");
  }
  syncChrome();
  if (targetViewId || beforeViewId || !viewer?.getFrameA()) {
    await renderActiveViews(false);
  } else {
    viewer?.draw();
  }
}

// --- Right Drawers (Plan / Diagnostics / Versions) ---

function inferDiagnosticsStageFromPlan(): DiagnosticsStage {
  const activeStep = state.plan?.steps.find((st) => st.status === "in_progress");
  if (activeStep?.phase === "linear") return "linear";
  if (activeStep?.phase === "stars") return "stars";
  return "color";
}

function openDrawer(kind: DrawerKind): void {
  const opening = state.activeDrawer !== kind;
  state.activeDrawer = opening ? kind : "none";
  if (opening && kind === "metrics" && !state.activeMediaId && !state.diagnosticsStagePinned) {
    state.diagnosticsStage = inferDiagnosticsStageFromPlan();
  }
  syncChrome();
  if (state.activeDrawer === "plan") {
    void loadPlan(false);
  } else if (state.activeDrawer === "metrics") {
    renderMetricsView();
    if (!state.activeMediaId && state.host.capabilities.nativeMeasure) {
      const cached = getCachedMetrics(state.activeViewId);
      if (!hasStageMetrics(cached, state.diagnosticsStage)) {
        void runDiagnostics();
      }
    }
  } else if (state.activeDrawer === "versions") {
    if (!state.activeMediaId && state.host.capabilities.history) void loadHistory();
    if (state.images.length === 0 && state.connected) void refreshOpenImages(false);
  }
}

function setDensityMode(next: DensityMode): void {
  if (state.density === next) return;
  state.density = next;
  saveDensityPreference(next);
  renderPlanSection();
  renderMetricsView();
  syncChrome();
}

async function runDiagnostics(stageOverride?: DiagnosticsStage, force = false): Promise<void> {
  const s = t();
  if (!state.activeViewId) {
    $("metricsContent").innerHTML = `<div class="empty-state">${escapeHtml(s.metricsSelectFirst)}</div>`;
    return;
  }
  const stage = stageOverride ?? state.diagnosticsStage;
  const viewId = state.activeViewId;
  const existing = getCachedMetrics(viewId);
  if (!force && hasStageMetrics(existing, stage)) {
    state.metrics = existing;
    renderMetricsView();
    return;
  }
  state.measuringStage = stage;
  if (state.activeDrawer === "metrics") renderMetricsView();
  setBusy(s.metricsMeasuring(viewId));

  const histReq = state.roiRect
    ? { kind: "histogram", includeLuminance: true, rect: [...state.roiRect] }
    : { kind: "histogram", includeLuminance: true };

  const metricsReq: Array<Record<string, unknown>> = [];
  if (stage === "color") {
    metricsReq.push(histReq);
    if (!existing?.wcs) metricsReq.push({ kind: "wcs" });
  } else if (stage === "linear") {
    metricsReq.push(
      { kind: "noise" },
      histReq,
      { kind: "neutrality", mode: state.metricsNeutralityMode, signalChannel: "R" },
      { kind: "gradient", gridSize: 5, boxFraction: 0.04 },
    );
    if (!existing?.wcs) metricsReq.push({ kind: "wcs" });
  } else {
    metricsReq.push({ kind: "psf", psfType: "moffat", maxStars: 500, sensitivity: 0.1, radialProfiles: 5 });
    if (!existing?.wcs) metricsReq.push({ kind: "wcs" });
  }

  try {
    const { data, error } = await callTool<{
      measurements?: Array<{ kind: string; ok: boolean; data?: unknown; error?: { message?: string } }>;
    }>("measure_image", { viewIds: [viewId], metrics: metricsReq });

    if (!data?.measurements) {
      showToast(error ?? s.metricsFailed);
      return;
    }

    const bundle: MetricsBundle = existing
      ? { ...existing, measuredAt: Date.now(), errors: [] }
      : { viewId, measuredAt: Date.now(), errors: [] };

    for (const m of data.measurements) {
      if (!m.ok) {
        bundle.errors.push({ kind: m.kind, message: m.error?.message ?? s.metricsFailed });
        continue;
      }
      if (m.kind === "histogram") bundle.histogram = m.data as HistogramData;
      else if (m.kind === "noise") bundle.noise = m.data as NoiseData;
      else if (m.kind === "psf") bundle.psf = m.data as PsfData;
      else if (m.kind === "gradient") bundle.gradient = m.data as GradientData;
      else if (m.kind === "neutrality") bundle.neutrality = m.data as NeutralityData;
      else if (m.kind === "wcs") bundle.wcs = m.data as WcsData;
    }

    setCachedMetrics(viewId, bundle);
    if (state.stageMode === "aberration" && stage === "stars") {
      renderAberrationGridDom();
    }
  } finally {
    if (state.measuringStage === stage) state.measuringStage = null;
    setBusy(null);
    if (state.activeDrawer === "metrics") renderMetricsView();
  }
}

async function measureRoiIn32Bit(): Promise<void> {
  if (!state.activeViewId || !state.roiRect || state.measuringRoi32) return;
  const viewId = state.activeViewId;
  state.measuringRoi32 = true;
  renderMetricsView();
  try {
    const { data, error } = await callTool<{
      measurements?: Array<{ kind: string; ok: boolean; data?: unknown; error?: { message?: string } }>;
    }>("measure_image", {
      viewIds: [viewId],
      metrics: [{ kind: "histogram", includeLuminance: true, rect: [...state.roiRect] }],
    });
    const histItem = data?.measurements?.find((m) => m.kind === "histogram" && m.ok);
    if (!histItem?.data) {
      showToast(error ?? t().metricsFailed);
      return;
    }
    const base = getCachedMetrics(viewId) ?? { viewId, measuredAt: Date.now(), errors: [] };
    setCachedMetrics(viewId, { ...base, histogram: histItem.data as HistogramData, measuredAt: Date.now() });
    showToast(t().toastRoiMeasured);
  } finally {
    state.measuringRoi32 = false;
    renderMetricsView();
  }
}

async function fetchStarEvidenceThumbs(
  viewId: string,
  stars: Array<{ x: number; y: number }>,
): Promise<void> {
  const seq = ++starThumbSeq;
  const epoch = getViewEpoch(viewId);
  const imgMeta = state.images.find((i) => i.id === viewId);
  const sw = (state.lastRenderA?.viewId === viewId ? state.lastRenderA.sourceWidth : 0) || imgMeta?.geometry.width || 4096;
  const sh = (state.lastRenderA?.viewId === viewId ? state.lastRenderA.sourceHeight : 0) || imgMeta?.geometry.height || 4096;

  await Promise.all(stars.map(async (st) => {
    const rx = Math.round(st.x);
    const ry = Math.round(st.y);
    const coordKey = `${rx},${ry}`;
    const cacheKey = `${viewId}|${state.stfMode}|${coordKey}|${epoch}`;
    if (starThumbCache.has(cacheKey)) return;
    const half = 15;
    const x0 = Math.max(0, rx - half);
    const y0 = Math.max(0, ry - half);
    const x1 = Math.min(sw, rx + half + 1);
    const y1 = Math.min(sh, ry + half + 1);
    if (x1 - x0 < 6 || y1 - y0 < 6) return;
    try {
      const { data, error } = await callTool<RenderPayload>("bifrost_app_render", {
        viewId,
        stf: state.stfMode,
        rect: [x0, y0, x1, y1],
        maxEdge: 128,
        quality: 96,
      });
      if (seq !== starThumbSeq || error || !data?.dataUrl) return;
      starThumbCache.set(cacheKey, data.dataUrl);
      while (starThumbCache.size > 64) {
        const oldest = starThumbCache.keys().next().value;
        if (oldest !== undefined) starThumbCache.delete(oldest);
        else break;
      }
      if (state.activeViewId !== viewId || state.activeMediaId || state.diagnosticsStage !== "stars") return;
      const el = $("metricsContent").querySelector<HTMLElement>(`[data-star-thumb="${coordKey}"]`);
      if (!el) return;
      if (el.tagName === "IMG") {
        (el as HTMLImageElement).src = data.dataUrl;
      } else {
        const img = document.createElement("img");
        img.src = data.dataUrl;
        img.className = "star-px-thumb";
        img.dataset.starThumb = coordKey;
        img.draggable = false;
        el.replaceWith(img);
      }
    } catch {}
  }));
}

function currentNoiseProbeKey(): string {
  const epochA = state.activeViewId ? getViewEpoch(state.activeViewId) : 0;
  const epochB = state.compareViewId ? getViewEpoch(state.compareViewId) : 0;
  const roiKey = state.roiRect ? state.roiRect.map((n) => Math.round(n)).join(",") : "auto";
  const cropKey = state.activeCropRect ? state.activeCropRect.map((n) => Math.round(n)).join(",") : "full";
  return `${state.activeMediaId ?? ""}|${state.activeViewId ?? ""}:${epochA}|${state.compareMediaId ?? ""}|${state.compareViewId ?? ""}:${epochB}|${state.compareIsPinned ? 1 : 0}|${state.stfMode}|${cropKey}|${roiKey}`;
}

function resolveNoiseSpectra(): { specA: NoiseSpectrumData | null; specB: NoiseSpectrumData | null } {
  const key = currentNoiseProbeKey();
  if (state.noiseProbe1x1 && state.noiseProbe1x1.key === key) {
    return { specA: state.noiseProbe1x1.specA, specB: state.noiseProbe1x1.specB };
  }
  const specA = viewer?.getNoiseSpectrumA(state.roiRect) ?? null;
  const specB = specA ? (viewer?.getNoiseSpectrumB(state.roiRect) ?? null) : null;
  return { specA, specB };
}

async function analyzeNative1x1Patch(
  viewId: string,
  rect: [number, number, number, number],
  regionSource: "auto" | "roi",
): Promise<NoiseSpectrumData | null> {
  const { data, error } = await callTool<RenderPayload>("bifrost_app_render", {
    viewId,
    stf: state.stfMode,
    rect: [...rect],
    maxEdge: 768,
    quality: 98,
  });
  if (error || !data?.dataUrl) return null;
  const img = await loadImageElement(data.dataUrl);
  const w = Math.max(1, data.width || img.naturalWidth);
  const h = Math.max(1, data.height || img.naturalHeight);
  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const ctx = off.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const cropW = Math.max(1, rect[2] - rect[0]);
  const pxScale = cropW / w;
  const spec = analyzeNoiseSpectrumFromRgba(imgData.data, w, h, pxScale, null, regionSource);
  if (!spec) return null;
  spec.isNativeProbe = true;
  return spec;
}

async function probeNoiseSpectrumNative1x1(): Promise<void> {
  if (state.probingNoise1x1 || state.activeMediaId || !state.activeViewId) return;
  const frameA = viewer?.getFrameA();
  if (!frameA) return;
  const previewSpec = viewer?.getNoiseSpectrumA(state.roiRect);
  const sw = frameA.sourceWidth;
  const sh = frameA.sourceHeight;

  let probeRect: [number, number, number, number];
  let regionSource: "auto" | "roi" = "auto";

  if (state.roiRect) {
    regionSource = "roi";
    const [rx0, ry0, rx1, ry1] = state.roiRect;
    const rw = Math.max(64, rx1 - rx0);
    const rh = Math.max(64, ry1 - ry0);
    const cap = 768;
    const cx = (rx0 + rx1) * 0.5;
    const cy = (ry0 + ry1) * 0.5;
    const tw = Math.min(cap, rw, sw);
    const th = Math.min(cap, rh, sh);
    const x0 = Math.max(0, Math.min(sw - tw, Math.round(cx - tw * 0.5)));
    const y0 = Math.max(0, Math.min(sh - th, Math.round(cy - th * 0.5)));
    probeRect = [x0, y0, Math.min(sw, x0 + Math.round(tw)), Math.min(sh, y0 + Math.round(th))];
  } else {
    const [cx0, cy0, cx1, cy1] = frameA.cropRect;
    const cw = Math.max(1, cx1 - cx0);
    const ch = Math.max(1, cy1 - cy0);
    const sr = previewSpec?.sampleRect ?? [0, 0, frameA.width, frameA.height];
    const centerX = cx0 + (((sr[0] + sr[2]) * 0.5) / Math.max(1, frameA.width)) * cw;
    const centerY = cy0 + (((sr[1] + sr[3]) * 0.5) / Math.max(1, frameA.height)) * ch;
    const tile = Math.min(512, sw, sh);
    const x0 = Math.max(0, Math.min(sw - tile, Math.round(centerX - tile * 0.5)));
    const y0 = Math.max(0, Math.min(sh - tile, Math.round(centerY - tile * 0.5)));
    probeRect = [x0, y0, Math.min(sw, x0 + tile), Math.min(sh, y0 + tile)];
  }

  const key = currentNoiseProbeKey();
  const activeId = state.activeViewId;
  const compareId = !state.compareIsPinned && !state.compareMediaId ? state.compareViewId : null;
  const frameB = viewer?.getFrameB();
  const canProbeB = Boolean(compareId && frameB && frameB.sourceWidth === sw && frameB.sourceHeight === sh);

  state.probingNoise1x1 = true;
  renderMetricsView();
  try {
    const [specA, specB] = await Promise.all([
      analyzeNative1x1Patch(activeId, probeRect, regionSource),
      canProbeB && compareId ? analyzeNative1x1Patch(compareId, probeRect, regionSource) : Promise.resolve(null),
    ]);
    if (specA && currentNoiseProbeKey() === key) {
      state.noiseProbe1x1 = { key, specA, specB };
    }
  } finally {
    state.probingNoise1x1 = false;
    renderMetricsView();
  }
}

function renderExpandedChartIfOpen(): void {
  if (!expandedChartKind) return;
  const modal = $("chartModal");
  const body = $("chartModalBody");
  const isExternal = Boolean(state.activeMediaId);
  const matchedMetrics = !isExternal ? getCachedMetrics(state.activeViewId) : null;
  const { specA: noiseSpecA, specB: noiseSpecB } = resolveNoiseSpectra();
  const html = renderExpandedChartModal(expandedChartKind, matchedMetrics, t(), {
    histLogAxis: state.metricsHistLogAxis,
    pdfLogY: state.metricsPdfLogY,
    heroScope: state.metricsHeroScope,
    vecGain2x: state.metricsVecGain2x,
    gradChannelIdx: state.metricsGradChannelIdx,
    density: state.density,
    frameDiagA: state.frameDiagA,
    noiseSpecA,
    noiseSpecB,
    canProbeNoiseNative: !isExternal && Boolean(state.activeViewId),
    probingNoiseNative: state.probingNoise1x1,
    starAuditA: latestStarAuditA ?? viewer?.getStarAuditA() ?? null,
    roiStats: state.roiLiveStats,
    measuringRoi32: state.measuringRoi32,
    canMeasure32: !isExternal && state.host.capabilities.nativeMeasure,
    hostName: state.host.displayName,
  });
  if (!html) {
    closeChartModal();
    return;
  }
  body.innerHTML = html;
  hydrateProScopes(body, state.frameDiagA, { pdfLogY: state.metricsPdfLogY, vecGain2x: state.metricsVecGain2x });
  $("btnCloseChartModal").title = t().chartModalCloseTitle;
  modal.setAttribute("aria-hidden", "false");
  modal.classList.add("is-open");
}

function openChartModal(kind: ChartModalKind): void {
  chartHoverCtrl?.hide();
  expandedChartKind = kind;
  renderExpandedChartIfOpen();
}

function closeChartModal(): void {
  if (!expandedChartKind) return;
  expandedChartKind = null;
  chartHoverCtrl?.hide();
  const modal = $("chartModal");
  modal.classList.remove("is-open");
  modal.setAttribute("aria-hidden", "true");
}

function renderMetricsView(): void {
  const s = t();
  const content = $("metricsContent");
  const isExternal = Boolean(state.activeMediaId);
  const matchedMetrics = !isExternal ? getCachedMetrics(state.activeViewId) : null;
  state.metrics = matchedMetrics;
  const beforeLabel = viewer?.getFrameB()?.label ?? null;

  let starAuditA = null;
  let starAuditB = null;
  const nativeThumbs = new Map<string, string>();
  const missingThumbStars: Array<{ x: number; y: number }> = [];

  if (state.diagnosticsStage === "stars") {
    const nativeAudit = !isExternal && matchedMetrics?.psf?.postProcessing && matchedMetrics.psf.postProcessing.starCount > 0
      ? matchedMetrics.psf.postProcessing
      : null;
    starAuditA = nativeAudit ?? viewer?.getStarAuditA() ?? null;
    if (starAuditA) {
      if (starAuditA.precision === "float32" && !state.compareIsPinned && state.compareViewId) {
        const beforeNative = getCachedMetrics(state.compareViewId)?.psf?.postProcessing;
        if (beforeNative && beforeNative.starCount > 0) starAuditB = beforeNative;
      } else if (starAuditA.precision === "display8") {
        starAuditB = viewer?.getStarAuditB() ?? null;
      }
      if (!isExternal && state.activeViewId) {
        const epoch = getViewEpoch(state.activeViewId);
        for (const st of starAuditA.worstStars) {
          const coordKey = `${Math.round(st.x)},${Math.round(st.y)}`;
          const cacheKey = `${state.activeViewId}|${state.stfMode}|${coordKey}|${epoch}`;
          const cachedUrl = starThumbCache.get(cacheKey);
          if (cachedUrl) nativeThumbs.set(coordKey, cachedUrl);
          else missingThumbStars.push({ x: st.x, y: st.y });
        }
      }
    }
  }
  latestStarAuditA = starAuditA;

  const showNoiseSpec = state.diagnosticsStage === "color" || state.diagnosticsStage === "linear";
  const resolvedNoise = showNoiseSpec ? resolveNoiseSpectra() : { specA: null, specB: null };
  const noiseSpecA = resolvedNoise.specA;
  const noiseSpecB = resolvedNoise.specB;
  const loadingFrame = state.renderingFrame && !state.frameDiagA;
  const loadingNativeStage = !isExternal ? state.measuringStage : null;
  const loadingThisStage = loadingFrame || loadingNativeStage === state.diagnosticsStage;

  const runBtn = $("btnRunMetrics") as HTMLButtonElement;
  if (runBtn) {
    runBtn.disabled = Boolean(isExternal || !state.activeViewId || !state.host.capabilities.nativeMeasure || state.measuringStage !== null);
  }

  if (!loadingThisStage && !matchedMetrics && !state.roiLiveStats && !state.frameDiagA && !starAuditA && !noiseSpecA) {
    content.innerHTML = `<div class="empty-state">${escapeHtml(state.activeViewId ? s.metricsClickPrompt(state.activeViewId) : s.metricsEmptyPrompt)}</div>`;
    renderExpandedChartIfOpen();
    return;
  }

  content.innerHTML = renderMetricsDashboard(matchedMetrics, s, {
    stage: state.diagnosticsStage,
    histLogAxis: state.metricsHistLogAxis,
    pdfLogY: state.metricsPdfLogY,
    heroScope: state.metricsHeroScope,
    vecGain2x: state.metricsVecGain2x,
    gradChannelIdx: state.metricsGradChannelIdx,
    density: state.density,
    frameDiagA: state.frameDiagA,
    frameDiagB: state.frameDiagB,
    noiseSpecA,
    noiseSpecB,
    canProbeNoiseNative: !isExternal && Boolean(state.activeViewId),
    probingNoiseNative: state.probingNoise1x1,
    starAuditA,
    starAuditB,
    starThumbs: nativeThumbs,
    beforeLabel,
    roiStats: state.roiLiveStats,
    measuringRoi32: state.measuringRoi32,
    canMeasure32: !isExternal && state.host.capabilities.nativeMeasure,
    hostName: state.host.displayName,
    externalNotice: isExternal && state.diagnosticsStage === "linear" ? s.mediaExternalMetricsNote : null,
    loadingFrame,
    loadingNativeStage,
  });
  hydrateProScopes(content, state.frameDiagA, { pdfLogY: state.metricsPdfLogY, vecGain2x: state.metricsVecGain2x });

  renderExpandedChartIfOpen();

  if (!isExternal && state.activeViewId && missingThumbStars.length > 0) {
    void fetchStarEvidenceThumbs(state.activeViewId, missingThumbStars);
  }
}

async function loadHistory(): Promise<void> {
  const s = t();
  if (!state.activeViewId) {
    $("historyContent").innerHTML = `<div class="empty-state">${escapeHtml(s.histSelectFirst)}</div>`;
    return;
  }
  const viewId = state.activeViewId;
  $("historyContent").innerHTML = `<div class="empty-state">${escapeHtml(s.histLoading(viewId))}</div>`;
  const { data, error } = await callTool<HistoryPayload>("get_history", {
    viewId,
    includeEntries: true,
    offset: 0,
    limit: 100,
    sourceLimit: 2048,
  });
  if (error || !data) {
    $("historyContent").innerHTML = `<div class="metric-errors">${escapeHtml(error ?? t().histReadFailed)}</div>`;
    return;
  }
  state.history = data;
  renderHistoryView();
}

function renderHistoryView(): void {
  const s = t();
  const h = state.history;
  const undoBtn = $("btnHistUndo") as HTMLButtonElement;
  const redoBtn = $("btnHistRedo") as HTMLButtonElement;
  const meta = $("histMeta");
  const container = $("historyContent");

  if (!h) {
    undoBtn.disabled = true;
    redoBtn.disabled = true;
    meta.textContent = "";
    container.innerHTML = `<div class="empty-state">${escapeHtml(state.activeViewId ? s.histNoneLoaded : s.histEmpty)}</div>`;
    return;
  }

  undoBtn.disabled = !h.canUndo;
  redoBtn.disabled = !h.canRedo;
  meta.textContent = `#${h.position}${h.totalEntries !== undefined ? `/${h.totalEntries}` : ""}`;

  const entries = h.entries ?? [];
  const rows: string[] = [];

  rows.push(`<div class="history-item${h.position === 0 ? " current" : ""}" data-seek-pos="0">
    <span class="history-pos">#0</span>
    <span class="history-proc">${escapeHtml(s.histInitial)}</span>
    <span class="muted">${escapeHtml(h.position === 0 ? s.histCurrent : s.histSeek)}</span>
  </div>`);

  entries.forEach((entry, idx) => {
    const pos = (entry.containerIndex ?? idx) + 1;
    const isCurrent = h.position === pos;
    const isFuture = pos > h.position;
    const expanded = state.selectedHistoryIdx === pos && entry.source;
    rows.push(`<div class="history-item${isCurrent ? " current" : ""}${isFuture ? " future" : ""}" data-seek-pos="${pos}">
      <span class="history-pos">#${pos}</span>
      <span class="history-proc">${escapeHtml(entry.processId)}</span>
      ${entry.source ? `<button type="button" class="mini-pill" data-toggle-src="${pos}">${escapeHtml(expanded ? s.histHideCode : s.histShowCode)}</button>` : ""}
    </div>${expanded && entry.source ? `<pre class="history-src">${escapeHtml(entry.source)}</pre>` : ""}`);
  });

  container.innerHTML = `<div class="history-list">${rows.join("")}</div>`;
}

async function seekHistoryPosition(position: number): Promise<void> {
  if (!state.activeViewId) return;
  setBusy(t().busySeeking(position));
  try {
    const { error } = state.host.engine === "siril" || state.host.engine === "saspro"
      ? await callTool("seek_history", { viewId: state.activeViewId, position })
      : await callTool("seek_history", {
          target: { kind: "position", viewId: state.activeViewId, position },
        });
    if (error) {
      showToast(t().toastSeekFailed(error));
      return;
    }
    showToast(t().toastSeekDone(position));
    bumpViewCache(state.activeViewId);
    await loadHistory();
    if (state.stageMode === "grid") state.stageMode = "single";
    if (state.stageMode === "aberration") await openAberrationInspector(true);
    else await renderActiveViews(true);
  } finally {
    setBusy(null);
  }
}

function renderPlanSection(): void {
  $("planContent").innerHTML = renderPlanView(
    state.plan,
    state.planSummary,
    state.planUi,
    t(),
    { canMessage: state.canMessage, canUpdateContext: state.canUpdateContext },
    state.activeViewId,
    state.density,
  );
  syncChrome();
}

function isPlanInputFocused(): boolean {
  const active = document.activeElement;
  if (!active) return false;
  const wrap = document.getElementById("drawerPlan");
  if (!wrap || !wrap.contains(active)) return false;
  const tag = active.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select";
}

async function loadPlan(silent = false): Promise<void> {
  if (silent && (state.planUi.editingMeta || state.planUi.addingStep || state.planUi.editingStepId || isPlanInputFocused())) {
    return;
  }
  const prevRev = state.plan?.revision ?? -1;
  const { data, error } = await callTool<{ plan: ProcessingPlan | null; summary: PlanSummary | null }>("manage_plan", {
    action: "get",
  });
  if (error) {
    if (!silent) showToast(t().planToastFailed(error));
    return;
  }
  const nextPlan = data?.plan ?? null;
  const nextRev = nextPlan?.revision ?? -1;
  if (silent && nextRev === prevRev && Boolean(nextPlan) === Boolean(state.plan)) return;
  state.plan = nextPlan;
  state.planSummary = data?.summary ?? null;
  renderPlanSection();
}

async function callPlanAction(args: Record<string, unknown>, successToast?: string): Promise<boolean> {
  const { data, error } = await callTool<{ plan: ProcessingPlan | null; summary: PlanSummary | null }>("manage_plan", args);
  if (error) {
    showToast(t().planToastFailed(error));
    return false;
  }
  state.plan = data?.plan ?? null;
  state.planSummary = data?.summary ?? null;
  renderPlanSection();
  if (successToast) showToast(successToast);
  return true;
}

async function syncPlanToContext(): Promise<void> {
  if (!state.canUpdateContext || !state.plan) return;
  const s = t();
  const done = state.planSummary?.done ?? state.plan.steps.filter((st) => st.status === "done").length;
  const total = state.planSummary?.total ?? state.plan.steps.length;
  const unresolved = state.planSummary?.unresolvedComments ?? 0;
  try {
    await app.updateModelContext({
      content: [{
        type: "text",
        text: s.planSyncContextSummary(state.plan.title, done, total, unresolved),
        _meta: { "com.google.antigravity/ui": { label: s.planContextPillLabel(state.plan.title) } },
      }],
      structuredContent: { plan: state.plan, summary: state.planSummary },
    });
    showToast(s.planToastSynced);
  } catch (err) {
    showToast(s.planToastFailed(err instanceof Error ? err.message : String(err)));
  }
}

function startPlanAutoSync(): void {
  if (planPollTimer !== null) return;
  planPollTimer = window.setInterval(() => {
    if (state.activeDrawer === "plan" || state.plan !== null) {
      void loadPlan(true);
    }
  }, 3500);
}

// --- Bottom Status Strip Context Actions ---

async function handleRoiInlineAction(action: string): Promise<void> {
  const s = t();
  const roi = state.roiRect;
  const viewId = state.activeViewId;
  if (action === "clear") {
    viewer?.setRoiRect(null);
    return;
  }
  if (!roi || !viewId) return;
  if (action === "inspect") {
    state.activeDrawer = "metrics";
    syncChrome();
    renderMetricsView();
    return;
  }
  if (action === "crop") {
    state.activeCropRect = [...roi];
    viewer?.setRoiRect(null);
    viewer?.setRoiToolActive(false);
    await renderActiveViews(false);
    return;
  }
  if (action === "preview") {
    setBusy(s.busyCreatingPreview);
    try {
      const { error } = await callTool("manage_previews", { viewId, action: "create", rect: [...roi] });
      if (error) showToast(s.toastPreviewFailed(error));
      else {
        showToast(s.toastPreviewCreated(viewId));
        await refreshOpenImages(false);
      }
    } finally {
      setBusy(null);
    }
  }
}

async function handleStripAttach(): Promise<void> {
  if (!state.canUpdateContext) return;
  const s = t();
  if (state.stageMode === "grid" && state.comparison) {
    const picked = getSelectedGridCandidate();
    if (!picked) return;
    try {
      await app.updateModelContext({
        content: [{
          type: "text",
          text: s.cmpAttachContext(state.comparison.title, picked.letter, picked.label, picked.viewId, ""),
          _meta: { "com.google.antigravity/ui": { label: s.cmpContextPillLabel(picked.letter, picked.label) } },
        }],
        structuredContent: {
          comparisonId: state.comparison.id,
          comparisonTitle: state.comparison.title,
          selectedLetter: picked.letter,
          selectedViewId: picked.viewId,
          selectedLabel: picked.label,
        },
      });
      showToast(s.cmpToastChoiceAttached(picked.label));
    } catch (err) {
      showToast(s.toastAttachFailed(err instanceof Error ? err.message : String(err)));
    }
    return;
  }

  const activeMedia = state.activeMediaId ? state.mediaItems.find((m) => m.id === state.activeMediaId) ?? null : null;
  const activeName = activeMedia ? activeMedia.label : state.activeViewId;
  const roi = state.roiRect;
  if (roi && activeName) {
    const coords = `[${roi.join(", ")}]`;
    const dims = `${roi[2] - roi[0]}x${roi[3] - roi[1]}`;
    const stats = state.roiLiveStats;
    const statsSuffix = stats
      ? ` (mean R=${stats.mean.r.toFixed(3)} G=${stats.mean.g.toFixed(3)} B=${stats.mean.b.toFixed(3)} L=${stats.mean.l.toFixed(3)}, stdDev L=${stats.stdDev.l.toFixed(3)}, clip lo=${stats.shadowClipPct.toFixed(2)}% hi=${stats.highlightClipPct.toFixed(2)}%)`
      : "";
    const hasVisualOverlay = state.inspectFilter !== "rgb" || state.clipOverlay;
    const overlayNote = hasVisualOverlay
      ? ` [view=${state.inspectFilter}${state.clipOverlay ? "+clipping" : ""}]`
      : "";

    interface CapturedRoiShot {
      captureUri?: string;
      captureFilename?: string;
      captureFilePath?: string;
      mimeType: string;
      base64?: string;
      width?: number;
      height?: number;
      bytes?: number;
    }

    let capture: CapturedRoiShot | null = null;
    setBusy(s.busyCapturingRoi);
    try {
      if (!activeMedia && state.activeViewId && !hasVisualOverlay) {
        // Render native 1:1 crop directly from PixInsight/Siril and register bifrost://roi/{id}
        const { data } = await callTool<{
          dataUrl?: string;
          mimeType?: string;
          width?: number;
          height?: number;
          bytes?: number;
          captureUri?: string;
          captureFilename?: string;
          captureFilePath?: string;
        }>("bifrost_app_render", {
          viewId: state.activeViewId,
          stf: state.stfMode,
          rect: [...roi],
          maxEdge: 1200,
          quality: 92,
          saveCapture: true,
          captureLabel: state.activeViewId,
        });
        if (data?.dataUrl || data?.captureUri) {
          const commaIdx = data.dataUrl ? data.dataUrl.indexOf(",") : -1;
          capture = {
            ...(data.captureUri ? { captureUri: data.captureUri } : {}),
            ...(data.captureFilename ? { captureFilename: data.captureFilename } : {}),
            ...(data.captureFilePath ? { captureFilePath: data.captureFilePath } : {}),
            mimeType: data.mimeType || "image/jpeg",
            ...(commaIdx >= 0 && data.dataUrl ? { base64: data.dataUrl.slice(commaIdx + 1) } : {}),
            ...(typeof data.width === "number" ? { width: data.width } : {}),
            ...(typeof data.height === "number" ? { height: data.height } : {}),
            ...(typeof data.bytes === "number" ? { bytes: data.bytes } : {}),
          };
        }
      }
      if (!capture) {
        // External local media, channel/clipping overlay active, or host render fallback:
        // crop the exact visible canvas region and register via MCP server so resource_link works!
        const localCrop = viewer?.captureRoiDataUrl(roi, 1200, 0.92) ?? null;
        if (localCrop) {
          const commaIdx = localCrop.dataUrl.indexOf(",");
          const base64 = commaIdx >= 0 ? localCrop.dataUrl.slice(commaIdx + 1) : undefined;
          capture = {
            mimeType: localCrop.mimeType,
            ...(base64 ? { base64 } : {}),
            width: localCrop.width,
            height: localCrop.height,
          };
          try {
            const { data } = await callTool<{
              captureUri?: string;
              captureFilename?: string;
              captureFilePath?: string;
              bytes?: number;
            }>("bifrost_app_render", {
              viewId: activeName,
              rect: [...roi],
              saveCapture: true,
              clientDataUrl: localCrop.dataUrl,
              captureLabel: activeName,
              captureWidth: localCrop.width,
              captureHeight: localCrop.height,
            });
            if (data?.captureUri) capture.captureUri = data.captureUri;
            if (data?.captureFilename) capture.captureFilename = data.captureFilename;
            if (data?.captureFilePath) capture.captureFilePath = data.captureFilePath;
            if (typeof data?.bytes === "number") capture.bytes = data.bytes;
          } catch {
            // Keep client-side base64 capture even if server registration fails
          }
        }
      }
    } catch {
      // Never block ROI context attach if screenshot capture fails
    } finally {
      setBusy(null);
    }

    const captureNote = capture && (capture.captureUri || capture.captureFilePath)
      ? `\nROI screenshot (${capture.width ?? "?"}x${capture.height ?? "?"} ${capture.mimeType}):` +
        `${capture.captureUri ? ` resource=${capture.captureUri}` : ""}` +
        `${capture.captureFilePath ? ` file=${capture.captureFilePath}` : ""}`
      : "";

    const textBlock = {
      type: "text" as const,
      text: `${s.contextRoiText(activeName, activeMedia ? "display" : state.stfMode, coords, dims)}${overlayNote}${statsSuffix}${captureNote}`,
      _meta: {
        "com.google.antigravity/ui": {
          label: s.roiContextPillLabel(activeName, dims),
        },
      },
    };

    const hostCaps = app.getHostCapabilities()?.updateModelContext as Record<string, unknown> | undefined;
    const supportsImage = Boolean(hostCaps?.image);
    const supportsResourceLink = !hostCaps || Object.keys(hostCaps).length === 0 || Boolean(hostCaps.resourceLink);
    const extraBlocks: Array<Record<string, unknown>> = [];
    if (capture) {
      if (supportsImage && capture.base64) {
        extraBlocks.push({
          type: "image" as const,
          data: capture.base64,
          mimeType: capture.mimeType,
        });
      } else if (supportsResourceLink && capture.captureUri) {
        extraBlocks.push({
          type: "resource_link" as const,
          uri: capture.captureUri,
          name: capture.captureFilename ?? `${activeName}_roi.jpg`,
          title: s.roiImagePillTitle(activeName, dims),
          description: `Cropped ROI screenshot of ${activeName} at rect=${coords} (${capture.width ?? "?"}x${capture.height ?? "?"})`,
          mimeType: capture.mimeType,
          ...(typeof capture.bytes === "number" ? { size: capture.bytes } : {}),
        });
      }
    }

    const structuredContent: Record<string, unknown> = {
      ...(activeMedia ? { mediaId: activeMedia.id, mediaLabel: activeMedia.label, mediaKind: activeMedia.kind } : { viewId: state.activeViewId, stfMode: state.stfMode }),
      hostEngine: state.host.engine,
      inspectFilter: state.inspectFilter,
      clipOverlay: state.clipOverlay,
      rect: [...roi],
      ...(stats ? { localStats: { mean: stats.mean, stdDev: stats.stdDev, shadowClipPct: stats.shadowClipPct, highlightClipPct: stats.highlightClipPct } } : {}),
      ...(capture ? {
        screenshot: {
          ...(capture.captureUri ? { uri: capture.captureUri } : {}),
          ...(capture.captureFilePath ? { filePath: capture.captureFilePath } : {}),
          mimeType: capture.mimeType,
          ...(capture.width !== undefined ? { width: capture.width } : {}),
          ...(capture.height !== undefined ? { height: capture.height } : {}),
          ...(capture.bytes !== undefined ? { bytes: capture.bytes } : {}),
        },
      } : {}),
    };

    try {
      let attachedMedia = extraBlocks.length > 0;
      try {
        await app.updateModelContext({
          content: [textBlock, ...extraBlocks] as never,
          structuredContent,
        });
      } catch (firstErr) {
        if (extraBlocks.length === 0) throw firstErr;
        attachedMedia = Boolean(capture?.captureUri || capture?.captureFilePath);
        await app.updateModelContext({
          content: [textBlock] as never,
          structuredContent,
        });
      }
      showToast(attachedMedia ? s.toastAttachedRoiWithImage(coords) : s.toastAttachedRoi(coords));
    } catch (err) {
      showToast(s.toastAttachFailed(err instanceof Error ? err.message : String(err)));
    }
  }
}

async function handleAdoptGridPick(): Promise<void> {
  if (!state.comparison) return;
  const picked = getSelectedGridCandidate();
  if (!picked) return;
  const s = t();

  // Notify host AI or context about chosen direction, then return straight to Darkroom with picked view as primary!
  if (state.canMessage) {
    try {
      await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: s.cmpConfirmMessage(state.comparison.title, picked.letter, picked.label, picked.viewId, "") }],
      });
    } catch {}
  } else if (state.canUpdateContext) {
    try {
      await app.updateModelContext({
        content: [{ type: "text", text: s.cmpAttachContext(state.comparison.title, picked.letter, picked.label, picked.viewId, "") }],
        structuredContent: { selectedViewId: picked.viewId, selectedLabel: picked.label },
      });
    } catch {}
  }

  state.compareUi.selectedViewId = null;
  await exitCompareToDarkroom(picked.viewId);
  showToast(s.toastSetPrimary(picked.label));
}

async function handleStripSendRoi(): Promise<void> {
  const activeMedia = state.activeMediaId ? state.mediaItems.find((m) => m.id === state.activeMediaId) ?? null : null;
  const activeName = activeMedia ? activeMedia.label : state.activeViewId;
  if (!state.canMessage || !state.roiRect || !activeName) return;
  const s = t();
  const coords = `[${state.roiRect.join(", ")}]`;
  const dims = `${state.roiRect[2] - state.roiRect[0]}x${state.roiRect[3] - state.roiRect[1]}`;
  try {
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: s.askRoiText(activeName, activeMedia ? "display" : state.stfMode, coords, dims) }],
    });
    showToast(s.toastSentRoi);
  } catch (err) {
    showToast(s.toastSendFailed(err instanceof Error ? err.message : String(err)));
  }
}

async function syncPiGuiStf(): Promise<void> {
  if (!state.activeViewId) return;
  const piMode = state.stfMode === "asis" ? "reset" : state.stfMode === "view" ? "auto" : state.stfMode;
  setBusy(t().busySyncingStf);
  try {
    const { error } = state.host.engine === "siril"
      ? await callTool("manage_display", { action: "sync_stf", stfMode: state.stfMode })
      : await callTool("manage_windows", { stfIds: [state.activeViewId], stfMode: piMode });
    if (error) showToast(t().toastStfSyncFailed(error));
    else showToast(t().toastStfSynced(piMode));
  } finally {
    setBusy(null);
  }
}

function togglePinB(): void {
  const s = t();
  if (state.compareIsPinned) {
    state.compareIsPinned = false;
    state.compareViewId = null;
    state.compareMediaId = null;
    viewer?.setFrameB(null);
    viewer?.setCompareMode("single");
    if (state.stageMode === "ab") state.stageMode = "single";
    showToast(s.toastClearedPin);
  } else {
    const cur = viewer?.getFrameA();
    if (!cur) return;
    state.compareIsPinned = true;
    state.compareViewId = null;
    state.compareMediaId = null;
    viewer?.setFrameB({ ...cur, label: `${cur.label} (${s.pinnedSuffix})` });
    state.stageMode = "ab";
    viewer?.setCompareMode("split");
    showToast(s.toastPinnedB);
  }
  syncChrome();
}

function setInspectFilter(next: InspectFilter): void {
  if (next === "clipping") {
    setClipOverlay(true);
    return;
  }
  state.inspectFilter = next;
  viewer?.setInspectFilter(next);
  syncChrome();
}

function setClipOverlay(active: boolean): void {
  state.clipOverlay = active;
  viewer?.setClipOverlay(active);
  syncChrome();
}

function toggleAnnotationsVisibility(): void {
  if (state.annotations.length === 0) return;
  state.annotationsVisible = !state.annotationsVisible;
  if (state.annotationsVisible && !state.activeAnnotationId) {
    state.activeAnnotationId = state.annotations[0]?.id ?? null;
  }
  viewer?.setAnnotationsVisible(state.annotationsVisible);
  viewer?.setActiveAnnotation(state.activeAnnotationId);
  syncChrome();
}

function stepAnnotation(delta: number): void {
  if (state.annotations.length === 0) return;
  const curIdx = state.activeAnnotationId
    ? state.annotations.findIndex((a) => a.id === state.activeAnnotationId)
    : -1;
  const nextIdx = (curIdx + delta + state.annotations.length) % state.annotations.length;
  const next = state.annotations[nextIdx]!;
  state.activeAnnotationId = next.id;
  viewer?.setActiveAnnotation(next.id);
  renderAnnotationCard();
}

function focusAnnotation(ann: CanvasAnnotation): void {
  if (ann.rect) {
    viewer?.focusSourceRect(ann.rect);
  } else if (typeof ann.x === "number" && typeof ann.y === "number") {
    viewer?.focusSourcePoint(ann.x, ann.y);
  }
}

// --- Incoming Host Tool Results ---

async function handleIncomingToolResult(result: ToolResultLike): Promise<void> {
  initializedFromHost = true;
  const data = extractData<Record<string, unknown>>(result);
  const inlineImage = extractInlineImageUrl(result);

  if (data && data.mode === "studio") {
    const studio = data as unknown as StudioInitData;
    state.shellMode = "studio";
    if (studio.host) {
      state.host = studio.host;
      applyStaticLabels();
    }
    if (Array.isArray(studio.availableEngines)) {
      state.availableEngines = studio.availableEngines;
    }
    state.connected = studio.connected;
    state.connectionError = studio.error ?? null;
    state.runtime = studio.runtime ?? null;
    state.images = Array.isArray(studio.images) ? studio.images : [];
    if (Array.isArray(studio.media)) {
      const localUploads = state.mediaItems.filter((m) => m.localUpload);
      const serverIds = new Set(studio.media.map((m) => m.id));
      state.mediaItems = [...studio.media, ...localUploads.filter((m) => !serverIds.has(m.id))];
    }
    if (studio.stf) state.stfMode = studio.stf;
    if (studio.inspectMode) {
      if (studio.inspectMode === "clipping") {
        state.clipOverlay = true;
        viewer?.setClipOverlay(true);
      } else {
        state.inspectFilter = studio.inspectMode;
        viewer?.setInspectFilter(studio.inspectMode);
      }
    }
    if (studio.density === "guided" || studio.density === "pro") {
      state.density = studio.density;
    }
    if (Array.isArray(studio.annotations)) {
      state.annotations = studio.annotations;
      state.annotationsVisible = studio.annotations.length > 0;
      state.activeAnnotationId = studio.annotations[0]?.id ?? null;
      viewer?.setAnnotations(state.annotations);
      viewer?.setAnnotationsVisible(state.annotationsVisible);
      viewer?.setActiveAnnotation(state.activeAnnotationId);
    }

    state.activeViewId = studio.activeViewId ?? state.images[0]?.id ?? null;
    if (studio.activeMediaId && state.mediaItems.some((m) => m.id === studio.activeMediaId)) {
      state.activeMediaId = studio.activeMediaId;
    } else if (!state.connected && state.mediaItems.length > 0 && !state.activeMediaId) {
      state.activeMediaId = state.mediaItems[0]!.id;
    } else if (studio.activeViewId) {
      state.activeMediaId = null;
    }
    state.compareViewId = studio.compareViewId ?? null;
    state.compareMediaId = null;
    state.compareIsPinned = false;
    state.activeCropRect = null;
    state.aberrationShowBefore = false;

    if (studio.plan !== undefined) state.plan = studio.plan ?? null;
    if (studio.planSummary !== undefined) state.planSummary = studio.planSummary ?? null;
    renderPlanSection();

    const wantCompare = studio.tab === "compare" && Boolean(studio.comparison && studio.comparison.candidates.length >= 2);
    state.stageMode = wantCompare ? "grid" : (state.compareViewId ? "ab" : "single");

    if (studio.drawer === "views") {
      state.leftDrawerOpen = true;
      state.activeDrawer = "none";
    } else if (studio.drawer) {
      state.activeDrawer = normalizeDrawer(studio.drawer);
    } else if (studio.tab === "plan" || studio.tab === "metrics" || studio.tab === "history") {
      state.activeDrawer = normalizeDrawer(studio.tab);
    } else {
      state.activeDrawer = "none";
    }

    if (studio.comparison !== undefined) {
      activateComparison(studio.comparison ?? null, wantCompare);
    }
    syncChrome();

    const hostName = state.host.displayName;
    if (!state.connected && !state.activeMediaId) {
      showOverlay(t().hostDisconnectedTitle(hostName), state.connectionError ?? t().hostDisconnectedSub(hostName));
      if (state.activeDrawer === "plan") void loadPlan(false);
      return;
    }
    if (!wantCompare) {
      if (!state.activeMediaId && !state.activeViewId) {
        showOverlay(t().hostNoImageTitle(hostName), t().hostNoImageSub(hostName));
      } else {
        await renderActiveViews(false);
        if (studio.focusRect && studio.focusRect.length === 4) {
          viewer?.focusSourceRect(studio.focusRect);
        }
        if (state.stageMode === "ab" && viewer?.getFrameB()) {
          viewer.setCompareMode("split");
        }
      }
    }
    if (state.activeDrawer === "metrics" && !state.activeMediaId) await runDiagnostics();
    else if (state.activeDrawer === "versions" && !state.activeMediaId && state.host.capabilities.history) await loadHistory();
    else if (state.activeDrawer === "plan" && !state.plan) await loadPlan(false);
    return;
  }

  // Inline render_view result (automatically updates primary darkroom monitor + auto-Before memory!)
  if (data) {
    const viewId = typeof data.viewId === "string" ? data.viewId : null;
    const viewIds = Array.isArray(data.viewIds) ? data.viewIds.filter((v): v is string => typeof v === "string") : [];
    const stfStr = typeof data.stfMode === "string" ? data.stfMode : null;
    if (stfStr === "auto" || stfStr === "auto_unlinked" || stfStr === "asis" || stfStr === "view") {
      state.stfMode = stfStr;
    }
    state.compareCandidates = viewIds.length >= 2 ? viewIds : [];
    state.aberrationShowBefore = false;
    state.stageMode = "single";

    const effectiveViewId = viewId ?? viewIds[0] ?? state.activeViewId;
    if (effectiveViewId) state.activeViewId = effectiveViewId;
    state.connected = true;
    state.connectionError = null;

    if (inlineImage) {
      try {
        const prevFrameA = viewer?.getFrameA() ?? null;
        const prevRender = state.lastRenderA;

        const img = await loadImageElement(inlineImage);
        const w = typeof data.width === "number" ? data.width : img.naturalWidth;
        const h = typeof data.height === "number" ? data.height : img.naturalHeight;
        const sw = typeof data.sourceWidth === "number" ? data.sourceWidth : w;
        const sh = typeof data.sourceHeight === "number" ? data.sourceHeight : h;
        const cropRect = normalizeRect(data.cropRect ?? data.rect, sw, sh);
        const label = viewIds.length >= 2 ? viewIds.join(" | ") : (effectiveViewId ?? "render");

        const sameInlineCrop = Boolean(
          prevRender &&
          prevRender.cropRect[0] === cropRect[0] &&
          prevRender.cropRect[1] === cropRect[1] &&
          prevRender.cropRect[2] === cropRect[2] &&
          prevRender.cropRect[3] === cropRect[3],
        );
        const inlineChanged = Boolean(
          prevRender &&
          sameInlineCrop &&
          prevRender.viewId === label &&
          prevRender.dataUrl &&
          prevRender.dataUrl !== inlineImage,
        );
        if (inlineChanged) {
          bumpViewCache(label);
        }
        if (
          inlineChanged &&
          !state.compareIsPinned &&
          !state.compareViewId &&
          prevFrameA
        ) {
          viewer?.setFrameB({ ...prevFrameA, label: `${prevFrameA.label} (${t().autoBeforeLabel})` });
        }

        state.lastRenderA = {
          viewId: label,
          viewIds: viewIds.length ? viewIds : undefined,
          dataUrl: inlineImage,
          width: w,
          height: h,
          sourceWidth: sw,
          sourceHeight: sh,
          cropRect,
          stfMode: stfStr ?? state.stfMode,
          warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : [],
          isComparePlate: viewIds.length >= 2,
        };
        viewer?.setFrameA({ label, image: img, width: w, height: h, sourceWidth: sw, sourceHeight: sh, cropRect }, false);
        hideOverlay();
        syncChrome();
        return;
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    }

    if (effectiveViewId) await renderActiveViews(false);
  }
}

// --- Event Wiring ---

function wireEvents(): void {
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (state.menuOpen && !target.closest(".menu-wrap")) {
      state.menuOpen = false;
      syncChrome();
    }
    if (activeDropdown && !target.closest("#floatingPopover") && !activeDropdown.trigger.contains(target)) {
      closeDropdown();
    }
  });

  window.addEventListener("resize", () => closeDropdown());
  document.addEventListener("scroll", (e) => {
    if (e.target instanceof HTMLElement && e.target.closest("#floatingPopover")) return;
    closeDropdown();
  }, true);

  $("floatingPopover").addEventListener("click", (e) => {
    const opt = (e.target as HTMLElement).closest<HTMLElement>("[data-dd-val]");
    if (!opt || opt.dataset.ddVal === undefined || !activeDropdown) return;
    const cb = activeDropdown.onSelect;
    const val = opt.dataset.ddVal;
    closeDropdown();
    cb(val);
  });

  $("btnRefreshTop").addEventListener("click", () => {
    pulseClass($("btnRefreshTop"), "spin-once");
    void refreshOpenImages(true, true);
  });

  // Sync canvas sharpness cleanly after drawer slide animations settle
  const onDrawerSlideEnd = (e: TransitionEvent) => {
    if (e.propertyName === "width" || e.propertyName === "flex-basis" || e.propertyName === "max-height") {
      viewer?.draw();
      syncedCompare?.drawAll();
    }
  };
  $("leftDrawer").addEventListener("transitionend", onDrawerSlideEnd);
  $("drawerPane").addEventListener("transitionend", onDrawerSlideEnd);

  $("btnMoreMenu").addEventListener("click", (e) => {
    e.stopPropagation();
    closeDropdown();
    state.menuOpen = !state.menuOpen;
    syncChrome();
  });

  $("moreMenu").addEventListener("click", async (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>("[data-menu-act]");
    if (!item?.dataset.menuAct) return;
    const act = item.dataset.menuAct;
    state.menuOpen = false;
    syncChrome();

    if (act === "density") {
      setDensityMode(state.density === "guided" ? "pro" : "guided");
    } else if (act === "toggle-annotations") {
      toggleAnnotationsVisibility();
    } else if (act === "sync-stf") {
      await syncPiGuiStf();
    } else if (act === "fetch-hires") {
      syncedCompare?.requestHiResNow();
    } else if (act === "grid-crop") {
      state.compareUi.useCrop = !state.compareUi.useCrop;
      void renderGridThumbnails(true);
    } else if (act === "grid-info") {
      state.compareUi.showInfo = !state.compareUi.showInfo;
      renderGridSection(false);
    } else if (act === "lang") {
      state.locale = state.locale === "zh" ? "en" : "zh";
      state.localePinned = true;
      saveLocalePreference(state.locale);
      applyStaticLabels();
      renderGridSection(true);
      renderPlanSection();
      renderMetricsView();
      renderHistoryView();
      if (state.stageMode === "aberration") renderAberrationGridDom();
      syncChrome();
    } else if (act === "fullscreen") {
      const next = state.displayMode === "fullscreen" ? "inline" : "fullscreen";
      try {
        const res = await app.requestDisplayMode({ mode: next });
        if (res?.mode) state.displayMode = res.mode;
        syncChrome();
      } catch {}
    }
  });

  $("btnOverlayRefresh").addEventListener("click", () => void refreshOpenImages(true, true));
  $("btnOverlayImport").addEventListener("click", () => {
    state.mediaImportTarget = "A";
    ($("mediaFileInput") as HTMLInputElement).click();
  });
  $("btnImportMediaSide").addEventListener("click", () => {
    state.mediaImportTarget = "A";
    ($("mediaFileInput") as HTMLInputElement).click();
  });
  $("mediaFileInput").addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      void importLocalMediaFiles(input.files);
      input.value = "";
    }
  });

  // Drag-and-drop local reference/temp images directly onto Darkroom canvas
  const singleStage = $("singleStage");
  const dropOverlay = $("dropOverlay");
  let dragDepth = 0;
  singleStage.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepth += 1;
    dropOverlay.classList.remove("hidden");
  });
  singleStage.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  singleStage.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add("hidden");
  });
  singleStage.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add("hidden");
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void importLocalMediaFiles(e.dataTransfer.files);
    }
  });

  $("btnCloseDrawer").addEventListener("click", () => {
    state.activeDrawer = "none";
    syncChrome();
  });

  $("btnLeftDrawer").addEventListener("click", () => toggleLeftDrawer());
  $("btnCloseLeftDrawer").addEventListener("click", () => toggleLeftDrawer(false));
  $("leftDrawerBackdrop").addEventListener("click", () => toggleLeftDrawer(false));
  $("btnStepPrev").addEventListener("click", () => stepActiveView(-1));
  $("btnStepNext").addEventListener("click", () => stepActiveView(1));

  $("densityGroup").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-density]");
    if (!btn?.dataset.density) return;
    setDensityMode(btn.dataset.density as DensityMode);
  });

  $("stepChip").addEventListener("click", () => {
    if (state.activeDrawer !== "plan") openDrawer("plan");
  });

  $("engineSwitchGroup").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-engine]");
    if (!btn?.dataset.engine) return;
    if (btn.dataset.engine === "pixinsight" || btn.dataset.engine === "siril" || btn.dataset.engine === "saspro") {
      void switchHostEngine(btn.dataset.engine);
    }
  });

  $("stageModeGroup").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-stage]");
    if (!btn?.dataset.stage) return;
    void setStageMode(btn.dataset.stage as StageMode);
  });

  $("btnSwapAB").addEventListener("click", () => {
    pulseClass($("btnSwapAB"), "swap-flip");
    void swapAB();
  });

  $("btnZoomChip").addEventListener("click", () => {
    if (state.stageMode === "grid") {
      if (state.zoomPct < 95) syncedCompare?.setNativeZoomPct(100);
      else syncedCompare?.fitAll();
    } else if (state.stageMode === "single" || state.stageMode === "ab") {
      if (state.zoomPct < 95) viewer?.setZoomOneToOne();
      else viewer?.fitToView();
    }
  });

  $("btnClipChip").addEventListener("click", () => {
    setClipOverlay(!state.clipOverlay);
  });

  $("btnClipOverlay").addEventListener("click", () => {
    setClipOverlay(!state.clipOverlay);
  });

  $("viewDd").addEventListener("click", (e) => {
    e.stopPropagation();
    const s = t();
    const hostName = state.host.displayName;
    const options: DropdownOption[] = [];
    const seen = new Set<string>();
    const { working, masksTemp } = classifyHostImages(state.images);

    const pushHostItems = (list: OpenImageItem[], tagKind?: "mask") => {
      for (const img of list) {
        seen.add(img.id);
        const tag = tagKind ? (img.visible === false ? s.mediaBadgeHidden : s.mediaBadgeMask) : undefined;
        options.push({
          value: `host:${img.id}`,
          label: img.id,
          hint: tag ? `${tag} · ${img.geometry.width}×${img.geometry.height}` : `${img.geometry.width}×${img.geometry.height}`,
        });
        for (const v of img.views) {
          if (v.kind === "preview" && !seen.has(v.id)) {
            seen.add(v.id);
            options.push({ value: `host:${v.id}`, label: `↳ ${v.id}`, indent: true });
          }
        }
      }
    };

    if (working.length > 0 || (state.activeViewId && !state.activeMediaId && !seen.has(state.activeViewId))) {
      options.push({ value: "", label: "", groupHeader: s.groupWorkingViews(hostName) });
      pushHostItems(working);
      if (state.activeViewId && !state.activeMediaId && !seen.has(state.activeViewId) && !masksTemp.some((m) => m.id === state.activeViewId)) {
        options.push({ value: `host:${state.activeViewId}`, label: state.activeViewId });
      }
    }

    if (masksTemp.length > 0) {
      options.push({ value: "", label: "", groupHeader: s.groupMasksTemp });
      pushHostItems(masksTemp, "mask");
    }

    if (state.mediaItems.length > 0) {
      options.push({ value: "", label: "", groupHeader: s.groupExternalMedia });
      for (const m of state.mediaItems) {
        options.push({
          value: `media:${m.id}`,
          label: m.label,
          swatchHtml: mediaDotHtml(m.kind),
          hint: m.width && m.height ? `${s.mediaKindLabels[m.kind]} · ${m.width}×${m.height}` : s.mediaKindLabels[m.kind],
        });
      }
    }

    if (options.length === 0) {
      options.push({ value: "", label: s.noOpenViewsOption });
    }
    options.push({ value: "", label: "", isDivider: true });
    options.push({ value: "__import__", label: s.mediaImportBtn, isAction: true });

    const curKey = state.activeMediaId ? `media:${state.activeMediaId}` : (state.activeViewId ? `host:${state.activeViewId}` : "");

    openDropdown({
      trigger: $("viewDd"),
      key: "view",
      currentValue: curKey,
      options,
      onSelect: (val) => {
        if (!val) return;
        if (val === "__import__") {
          state.mediaImportTarget = "A";
          ($("mediaFileInput") as HTMLInputElement).click();
          return;
        }
        if (val.startsWith("media:")) {
          const mid = val.slice("media:".length);
          if (state.activeMediaId === mid) return;
          state.activeMediaId = mid;
          state.activeCropRect = null;
          viewer?.setRoiRect(null);
          syncChrome();
          if (state.stageMode === "aberration") void openAberrationInspector();
          else void renderActiveViews(false);
          if (state.activeDrawer === "metrics") renderMetricsView();
          return;
        }
        if (val.startsWith("host:")) {
          const vid = val.slice("host:".length);
          if (!state.activeMediaId && vid === state.activeViewId) return;
          state.activeMediaId = null;
          state.activeViewId = vid;
          state.activeCropRect = null;
          viewer?.setRoiRect(null);
          syncChrome();
          if (state.stageMode === "aberration") void openAberrationInspector();
          else void renderActiveViews(false);
          if (state.activeDrawer === "metrics") {
            renderMetricsView();
            if (state.host.capabilities.nativeMeasure && !hasStageMetrics(getCachedMetrics(vid), state.diagnosticsStage)) {
              void runDiagnostics();
            }
          }
          if (state.activeDrawer === "versions" && state.host.capabilities.history) void loadHistory();
        }
      },
    });
  });

  $("viewBDd").addEventListener("click", (e) => {
    e.stopPropagation();
    const s = t();
    const hostName = state.host.displayName;
    const options: DropdownOption[] = [];
    const seen = new Set<string>();
    const { working, masksTemp } = classifyHostImages(state.images);

    const pushHostItems = (list: OpenImageItem[], tagKind?: "mask") => {
      for (const img of list) {
        seen.add(img.id);
        const isCurrentA = !state.activeMediaId && img.id === state.activeViewId;
        const tag = tagKind
          ? (img.visible === false ? s.mediaBadgeHidden : s.mediaBadgeMask)
          : (isCurrentA ? s.rowActiveABadge : undefined);
        options.push({
          value: `host:${img.id}`,
          label: img.id,
          hint: tag ? `${tag} · ${img.geometry.width}×${img.geometry.height}` : `${img.geometry.width}×${img.geometry.height}`,
        });
      }
    };

    if (working.length > 0) {
      options.push({ value: "", label: "", groupHeader: s.groupWorkingViews(hostName) });
      pushHostItems(working);
    }
    if (masksTemp.length > 0) {
      options.push({ value: "", label: "", groupHeader: s.groupMasksTemp });
      pushHostItems(masksTemp, "mask");
    }
    if (state.mediaItems.length > 0) {
      options.push({ value: "", label: "", groupHeader: s.groupExternalMedia });
      for (const m of state.mediaItems) {
        options.push({
          value: `media:${m.id}`,
          label: m.label,
          swatchHtml: mediaDotHtml(m.kind),
          hint: m.width && m.height ? `${s.mediaKindLabels[m.kind]} · ${m.width}×${m.height}` : s.mediaKindLabels[m.kind],
        });
      }
    }

    options.push({ value: "", label: "", groupHeader: s.groupSnapshots });
    if (state.compareIsPinned && viewer?.getFrameB()) {
      options.push({ value: "__pinned__", label: viewer.getFrameB()!.label });
    }
    options.push({ value: "__pin__", label: s.pinSnapshotAction, isAction: true });
    options.push({ value: "__import_b__", label: s.importAsBAction, isAction: true });
    if (state.compareIsPinned || state.compareViewId || state.compareMediaId) {
      options.push({ value: "", label: "", isDivider: true });
      options.push({ value: "__clear_b__", label: s.clearBAction, isAction: true });
    }

    const curKey = state.compareIsPinned
      ? "__pinned__"
      : state.compareMediaId
        ? `media:${state.compareMediaId}`
        : state.compareViewId
          ? `host:${state.compareViewId}`
          : "";

    openDropdown({
      trigger: $("viewBDd"),
      key: "viewB",
      currentValue: curKey,
      options,
      onSelect: (val) => {
        if (!val || val === "__pinned__") return;
        if (val === "__pin__") {
          const cur = viewer?.getFrameA();
          if (!cur) return;
          state.compareIsPinned = true;
          state.compareViewId = null;
          state.compareMediaId = null;
          viewer?.setFrameB({ ...cur, label: `${cur.label} (${s.pinnedSuffix})` });
          if (state.stageMode === "ab") viewer?.setCompareMode("split");
          syncChrome();
          showToast(s.toastPinnedB);
          return;
        }
        if (val === "__import_b__") {
          state.mediaImportTarget = "B";
          ($("mediaFileInput") as HTMLInputElement).click();
          return;
        }
        if (val === "__clear_b__") {
          state.compareIsPinned = false;
          state.compareViewId = null;
          state.compareMediaId = null;
          state.aberrationTilesB = [];
          state.aberrationShowBefore = false;
          viewer?.setFrameB(null);
          viewer?.setCompareMode("single");
          if (state.stageMode === "ab") state.stageMode = "single";
          syncChrome();
          if (state.stageMode === "aberration") renderAberrationGridDom();
          return;
        }
        if (val.startsWith("media:")) {
          state.compareIsPinned = false;
          state.compareViewId = null;
          state.compareMediaId = val.slice("media:".length);
          syncChrome();
          if (state.stageMode === "aberration") void openAberrationInspector();
          else void renderActiveViews(true);
          return;
        }
        if (val.startsWith("host:")) {
          state.compareIsPinned = false;
          state.compareMediaId = null;
          state.compareViewId = val.slice("host:".length);
          syncChrome();
          if (state.stageMode === "aberration") void openAberrationInspector();
          else void renderActiveViews(true);
        }
      },
    });
  });

  $("stfDd").addEventListener("click", (e) => {
    e.stopPropagation();
    if (state.stageMode !== "grid" && state.activeMediaId) return;
    const modes: StfMode[] = state.host.capabilities.stfModes.length > 0
      ? state.host.capabilities.stfModes
      : ["auto", "auto_unlinked", "asis", "view"];
    openDropdown({
      trigger: $("stfDd"),
      key: "stf",
      currentValue: state.stfMode,
      options: modes.map((m) => ({ value: m, label: stfLabel(m) })),
      onSelect: (val) => {
        state.stfMode = val as StfMode;
        syncChrome();
        if (state.stageMode === "grid") void renderGridThumbnails(false);
        else if (state.stageMode === "aberration") void openAberrationInspector();
        else void renderActiveViews(true);
      },
    });
  });

  $("inspectDd").addEventListener("click", (e) => {
    e.stopPropagation();
    const filters: InspectFilter[] = ["rgb", "r", "g", "b", "l"];
    openDropdown({
      trigger: $("inspectDd"),
      key: "inspect",
      currentValue: state.inspectFilter,
      options: filters.map((f) => ({
        value: f,
        label: inspectLabel(f),
        labelHtml: inspectLabelHtml(f),
        swatchHtml: inspectSwatchHtml(f),
        labelColor: inspectAccentColor(f),
      })),
      onSelect: (val) => {
        setInspectFilter(val as InspectFilter);
      },
    });
  });

  $("btnRoi").addEventListener("click", () => {
    viewer?.setRoiToolActive(!viewer.isRoiToolActive());
    syncChrome();
  });

  $("btnResetCrop").addEventListener("click", () => {
    state.activeCropRect = null;
    syncChrome();
    void renderActiveViews(false);
  });

  $("btnCrosshair").addEventListener("click", () => {
    state.compareUi.showCrosshair = !state.compareUi.showCrosshair;
    syncedCompare?.setShowCrosshair(state.compareUi.showCrosshair);
    syncChrome();
  });

  $("btnFetchHiResBar").addEventListener("click", () => {
    syncedCompare?.requestHiResNow();
  });

  $("drawerGroup").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-drawer]");
    if (!btn?.dataset.drawer) return;
    openDrawer(btn.dataset.drawer as DrawerKind);
  });

  // Floating AI Teaching Callout Card interactions
  $("annotationCard").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-ann-act]");
    if (!btn?.dataset.annAct) return;
    const act = btn.dataset.annAct;
    if (act === "prev") stepAnnotation(-1);
    else if (act === "next") stepAnnotation(1);
    else if (act === "focus") {
      const ann = state.annotations.find((a) => a.id === state.activeAnnotationId);
      if (ann) focusAnnotation(ann);
    } else if (act === "close") {
      state.activeAnnotationId = null;
      viewer?.setActiveAnnotation(null);
      renderAnnotationCard();
    }
  });

  // Unified Versions Drawer — History + Branches
  $("btnPinCurrent").addEventListener("click", () => togglePinB());
  $("btnCompareBranches").addEventListener("click", () => launchCompareFromBranches());
  $("btnReopenCompare").addEventListener("click", () => {
    void setStageMode("grid");
  });
  $("btnSyncStf").addEventListener("click", () => void syncPiGuiStf());

  $("viewList").addEventListener("click", (e) => {
    const chk = (e.target as HTMLElement).closest<HTMLInputElement>("[data-check-branch]");
    if (chk?.dataset.checkBranch) {
      e.stopPropagation();
      const id = chk.dataset.checkBranch;
      if (chk.checked) state.checkedCompareIds.add(id);
      else state.checkedCompareIds.delete(id);
      syncChrome();
      return;
    }

    const bBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-select-b]");
    if (bBtn?.dataset.selectB) {
      e.stopPropagation();
      const id = bBtn.dataset.selectB;
      if (!state.compareIsPinned && !state.compareMediaId && state.compareViewId === id) {
        state.compareViewId = null;
        state.aberrationTilesB = [];
        viewer?.setFrameB(null);
        viewer?.setCompareMode("single");
        if (state.stageMode === "ab") state.stageMode = "single";
      } else {
        state.compareIsPinned = false;
        state.compareMediaId = null;
        state.compareViewId = id;
        if (state.stageMode !== "aberration") state.stageMode = "ab";
      }
      syncChrome();
      if (state.stageMode === "aberration") void openAberrationInspector();
      else void renderActiveViews(true);
      return;
    }

    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-select-a]");
    if (row?.dataset.selectA) {
      state.activeMediaId = null;
      state.activeViewId = row.dataset.selectA;
      state.activeCropRect = null;
      viewer?.setRoiRect(null);
      if (state.stageMode === "grid") state.stageMode = "single";
      syncChrome();
      if (state.stageMode === "aberration") void openAberrationInspector();
      else void renderActiveViews(false);
      if (state.activeDrawer === "metrics") {
        renderMetricsView();
        if (state.host.capabilities.nativeMeasure && !hasStageMetrics(getCachedMetrics(row.dataset.selectA), state.diagnosticsStage)) {
          void runDiagnostics();
        }
      }
      if (state.activeDrawer === "versions" && state.host.capabilities.history) void loadHistory();
    }
  });

  $("mediaList").addEventListener("click", (e) => {
    const chk = (e.target as HTMLElement).closest<HTMLInputElement>("[data-check-branch]");
    if (chk?.dataset.checkBranch) {
      e.stopPropagation();
      const id = chk.dataset.checkBranch;
      if (chk.checked) state.checkedCompareIds.add(id);
      else state.checkedCompareIds.delete(id);
      syncChrome();
      return;
    }

    const delBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-remove-media]");
    if (delBtn?.dataset.removeMedia) {
      e.stopPropagation();
      const mid = delBtn.dataset.removeMedia;
      state.mediaItems = state.mediaItems.filter((m) => m.id !== mid);
      state.checkedCompareIds.delete(`media:${mid}`);
      if (state.activeMediaId === mid) state.activeMediaId = null;
      if (state.compareMediaId === mid) {
        state.compareMediaId = null;
        viewer?.setFrameB(null);
        viewer?.setCompareMode("single");
        if (state.stageMode === "ab") state.stageMode = "single";
      }
      syncChrome();
      if (state.stageMode === "aberration") void openAberrationInspector();
      else void renderActiveViews(false);
      return;
    }

    const refBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-select-media-b]");
    if (refBtn?.dataset.selectMediaB) {
      e.stopPropagation();
      const mid = refBtn.dataset.selectMediaB;
      if (!state.compareIsPinned && state.compareMediaId === mid) {
        state.compareMediaId = null;
        viewer?.setFrameB(null);
        viewer?.setCompareMode("single");
        if (state.stageMode === "ab") state.stageMode = "single";
      } else {
        state.compareIsPinned = false;
        state.compareViewId = null;
        state.compareMediaId = mid;
        if (state.stageMode !== "aberration") state.stageMode = "ab";
      }
      syncChrome();
      if (state.stageMode === "aberration") void openAberrationInspector();
      else void renderActiveViews(true);
      return;
    }

    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-select-media]");
    if (row?.dataset.selectMedia) {
      state.activeMediaId = row.dataset.selectMedia;
      state.activeCropRect = null;
      viewer?.setRoiRect(null);
      if (state.stageMode === "grid") state.stageMode = "single";
      syncChrome();
      if (state.stageMode === "aberration") void openAberrationInspector();
      else void renderActiveViews(false);
      if (state.activeDrawer === "metrics") renderMetricsView();
    }
  });

  // Temporary Multi-Branch Compare Sub-view Tile HUD actions
  $("gridStage").addEventListener("click", async (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-cmp-act]");
    if (!el?.dataset.cmpAct) return;
    const act = el.dataset.cmpAct;
    const viewId = el.dataset.viewId;

    if (act === "build-open") {
      launchCompareFromBranches();
      return;
    }
    if (act === "ask-ai-compare" && state.canMessage) {
      try {
        await app.sendMessage({ role: "user", content: [{ type: "text", text: t().cmpAskAiComparePrompt }] });
        showToast(t().dockToastSent);
      } catch (err) {
        showToast(t().toastSendFailed(err instanceof Error ? err.message : String(err)));
      }
      return;
    }
    if (act === "select" && viewId) {
      state.compareUi.selectedViewId = state.compareUi.selectedViewId === viewId ? null : viewId;
      renderGridSection(false);
      return;
    }
    if (act === "set-a" && viewId) {
      state.compareUi.pairA = viewId;
      renderGridSection(false);
      return;
    }
    if (act === "set-b" && viewId) {
      state.compareUi.pairB = viewId;
      renderGridSection(false);
      return;
    }
    if (act === "inspect" && viewId) {
      const beforeId = state.compareUi.pairB && state.compareUi.pairB !== viewId ? state.compareUi.pairB : undefined;
      await exitCompareToDarkroom(viewId, beforeId);
    }
  });

  // Contextual Floating ROI Action Bar
  $("roiFloatingBar").addEventListener("pointerdown", (e) => e.stopPropagation());
  $("roiFloatingBar").addEventListener("click", (e) => {
    e.stopPropagation();
    const roiBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-roi-act]");
    if (roiBtn?.dataset.roiAct) {
      void handleRoiInlineAction(roiBtn.dataset.roiAct);
      return;
    }
    const stripBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-strip-act]");
    if (!stripBtn?.dataset.stripAct) return;
    if (stripBtn.dataset.stripAct === "attach") void handleStripAttach();
    else if (stripBtn.dataset.stripAct === "send-roi") void handleStripSendRoi();
  });

  // Bottom Status Strip Contextual Actions
  $("stripContext").addEventListener("click", (e) => {
    const roiBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-roi-act]");
    if (roiBtn?.dataset.roiAct) {
      void handleRoiInlineAction(roiBtn.dataset.roiAct);
      return;
    }
    const stripBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-strip-act]");
    if (!stripBtn?.dataset.stripAct) return;
    const act = stripBtn.dataset.stripAct;
    if (act === "toggle-ann") {
      toggleAnnotationsVisibility();
    } else if (act === "clear-pick") {
      state.compareUi.selectedViewId = null;
      renderGridSection(false);
    } else if (act === "attach") {
      void handleStripAttach();
    } else if (act === "adopt-pick") {
      void handleAdoptGridPick();
    } else if (act === "send-roi") {
      void handleStripSendRoi();
    }
  });

  // Processing Plan & Teaching Drawer Interactions
  const planContent = $("planContent");
  planContent.addEventListener("click", async (e) => {
    const ddTrigger = (e.target as HTMLElement).closest<HTMLElement>("[data-dd-trigger]");
    if (ddTrigger?.dataset.ddTrigger) {
      e.stopPropagation();
      const kind = ddTrigger.dataset.ddTrigger;
      const curVal = ddTrigger.dataset.value ?? "";
      const s = t();

      if (kind === "step-status" && ddTrigger.dataset.stepId) {
        const sid = ddTrigger.dataset.stepId;
        const statuses: PlanStepStatus[] = ["pending", "in_progress", "done", "skipped", "blocked"];
        openDropdown({
          trigger: ddTrigger,
          key: `step-status:${sid}`,
          currentValue: curVal,
          options: statuses.map((st) => ({
            value: st,
            label: s.planStatusLabels[st],
            swatchHtml: `<span class="dd-dot" style="background:${PLAN_STATUS_COLORS[st]}"></span>`,
          })),
          onSelect: (val) => {
            void callPlanAction({ action: "upsert_step", stepId: sid, status: val as PlanStepStatus });
          },
        });
        return;
      }

      if (kind === "form-phase" || kind === "form-status") {
        const field = ddTrigger.closest(".plan-field");
        const hiddenInput = field?.querySelector<HTMLInputElement>("input[type='hidden']");
        const dotEl = ddTrigger.querySelector<HTMLElement>(".dd-dot");
        const lblEl = ddTrigger.querySelector<HTMLElement>(".dd-label");
        if (kind === "form-phase") {
          const phases: PlanPhase[] = ["linear", "stretch", "nebula", "stars", "polish", "custom"];
          openDropdown({
            trigger: ddTrigger,
            key: "form-phase",
            currentValue: curVal,
            options: phases.map((p) => ({
              value: p,
              label: s.planPhaseLabels[p],
              swatchHtml: `<span class="dd-dot" style="background:${PLAN_PHASE_COLORS[p]}"></span>`,
            })),
            onSelect: (val) => {
              const p = val as PlanPhase;
              ddTrigger.dataset.value = p;
              if (hiddenInput) hiddenInput.value = p;
              if (dotEl) dotEl.style.background = PLAN_PHASE_COLORS[p];
              if (lblEl) lblEl.textContent = s.planPhaseLabels[p];
            },
          });
        } else {
          const statuses: PlanStepStatus[] = ["pending", "in_progress", "done", "skipped", "blocked"];
          openDropdown({
            trigger: ddTrigger,
            key: "form-status",
            currentValue: curVal,
            options: statuses.map((st) => ({
              value: st,
              label: s.planStatusLabels[st],
              swatchHtml: `<span class="dd-dot" style="background:${PLAN_STATUS_COLORS[st]}"></span>`,
            })),
            onSelect: (val) => {
              const st = val as PlanStepStatus;
              ddTrigger.dataset.value = st;
              if (hiddenInput) hiddenInput.value = st;
              if (dotEl) dotEl.style.background = PLAN_STATUS_COLORS[st];
              if (lblEl) lblEl.textContent = s.planStatusLabels[st];
            },
          });
        }
        return;
      }
    }

    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-plan-act]");
    if (!el?.dataset.planAct) return;
    const act = el.dataset.planAct;
    const stepId = el.dataset.stepId;
    const s = t();

    if (act === "reload-plan") { await loadPlan(false); return; }
    if (act === "ask-ai-plan" && state.canMessage) {
      try {
        await app.sendMessage({ role: "user", content: [{ type: "text", text: s.planAskAiCreatePrompt(state.activeViewId) }] });
        showToast(s.planToastStepSent);
      } catch (err) { showToast(s.planToastFailed(err instanceof Error ? err.message : String(err))); }
      return;
    }
    if (act === "create-blank") {
      state.planUi.editingMeta = true;
      state.planUi.addingStep = false;
      state.planUi.editingStepId = null;
      await callPlanAction({
        action: "set",
        title: state.activeViewId ? `${state.activeViewId} Processing Plan` : "Processing Plan",
        ...(state.activeViewId ? { target: state.activeViewId, activeViewId: state.activeViewId } : {}),
        strategy: "",
        steps: [],
      });
      return;
    }
    if (act === "edit-meta") { state.planUi.editingMeta = !state.planUi.editingMeta; state.planUi.confirmClear = false; renderPlanSection(); return; }
    if (act === "open-add-step") { state.planUi.addingStep = !state.planUi.addingStep; state.planUi.editingStepId = null; state.planUi.confirmClear = false; renderPlanSection(); return; }
    if (act === "edit-step" && stepId) { state.planUi.editingStepId = state.planUi.editingStepId === stepId ? null : stepId; state.planUi.addingStep = false; renderPlanSection(); return; }
    if (act === "cancel-edit") { state.planUi.editingMeta = false; state.planUi.addingStep = false; state.planUi.editingStepId = null; renderPlanSection(); return; }
    if (act === "sync-ai") { await syncPlanToContext(); return; }
    if (act === "request-clear") { state.planUi.confirmClear = true; renderPlanSection(); return; }
    if (act === "cancel-clear") { state.planUi.confirmClear = false; renderPlanSection(); return; }
    if (act === "confirm-clear") {
      state.planUi.confirmClear = false;
      state.planUi.editingMeta = false;
      state.planUi.addingStep = false;
      state.planUi.editingStepId = null;
      await callPlanAction({ action: "clear" }, s.planToastCleared);
      return;
    }
    if (act === "cycle-status" && stepId && state.plan) {
      const step = state.plan.steps.find((st) => st.id === stepId);
      if (!step) return;
      await callPlanAction({ action: "upsert_step", stepId, status: step.status === "done" ? "pending" : "done" });
      return;
    }
    if (act === "delete-step" && stepId) { await callPlanAction({ action: "remove_step", stepId }, s.planToastSaved); return; }
    if ((act === "move-up" || act === "move-down") && stepId && state.plan) {
      const ids = state.plan.steps.map((st) => st.id);
      const idx = ids.indexOf(stepId);
      const targetIdx = act === "move-up" ? idx - 1 : idx + 1;
      if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return;
      [ids[idx], ids[targetIdx]] = [ids[targetIdx]!, ids[idx]!];
      await callPlanAction({ action: "reorder", stepIds: ids });
      return;
    }
    if (act === "open-step-comment" && stepId) {
      if (state.planUi.openCommentStepIds.has(stepId)) state.planUi.openCommentStepIds.delete(stepId);
      else state.planUi.openCommentStepIds.add(stepId);
      renderPlanSection();
      return;
    }
    if (act === "toggle-comment" && el.dataset.commentId) {
      await callPlanAction({
        action: "resolve_comment",
        commentId: el.dataset.commentId,
        ...(stepId ? { stepId } : {}),
        resolved: el.dataset.resolved !== "true",
      });
      return;
    }
    if (act === "delete-comment" && el.dataset.commentId) {
      await callPlanAction({ action: "delete_comment", commentId: el.dataset.commentId, ...(stepId ? { stepId } : {}) });
      return;
    }
    if (act === "jump-view" && el.dataset.viewId) {
      await exitCompareToDarkroom(el.dataset.viewId);
      return;
    }
    if (act === "compare-step" && el.dataset.viewId && el.dataset.beforeId) {
      await exitCompareToDarkroom(el.dataset.viewId, el.dataset.beforeId);
      return;
    }
    if (act === "jump-history" && el.dataset.pos !== undefined) {
      const pos = Number(el.dataset.pos);
      if (el.dataset.viewId) state.activeViewId = el.dataset.viewId;
      if (Number.isInteger(pos) && pos >= 0) await seekHistoryPosition(pos);
      return;
    }
    if (act === "run-step" && stepId && state.plan && state.canMessage) {
      const idx = state.plan.steps.findIndex((st) => st.id === stepId);
      const step = idx >= 0 ? state.plan.steps[idx] : null;
      if (!step) return;
      try {
        await app.sendMessage({
          role: "user",
          content: [{
            type: "text",
            text: s.planRunStepPrompt(
              idx + 1,
              step.title,
              s.planPhaseLabels[step.phase],
              step.rationale,
              step.processHint,
              step.targetViewId ?? state.activeViewId ?? undefined,
            ),
          }],
        });
        showToast(s.planToastStepSent);
      } catch (err) {
        showToast(s.planToastFailed(err instanceof Error ? err.message : String(err)));
      }
    }
  });

  planContent.addEventListener("submit", async (e) => {
    const form = (e.target as HTMLElement).closest<HTMLFormElement>("[data-plan-form]");
    if (!form?.dataset.planForm) return;
    e.preventDefault();
    const kind = form.dataset.planForm;
    const fd = new FormData(form);
    const s = t();

    if (kind === "edit-meta") {
      const ok = await callPlanAction({
        action: "update_meta",
        title: String(fd.get("title") ?? "").trim(),
        target: String(fd.get("target") ?? "").trim(),
        strategy: String(fd.get("strategy") ?? "").trim(),
      }, s.planToastSaved);
      if (ok) { state.planUi.editingMeta = false; renderPlanSection(); }
      return;
    }

    if (kind === "new-step" || kind === "edit-step") {
      const stepId = form.dataset.stepId;
      const ok = await callPlanAction({
        action: "upsert_step",
        ...(stepId ? { stepId } : {}),
        title: String(fd.get("title") ?? "").trim(),
        phase: String(fd.get("phase") ?? "custom") as PlanPhase,
        status: String(fd.get("status") ?? "pending") as PlanStepStatus,
        processHint: String(fd.get("processHint") ?? "").trim(),
        targetViewId: String(fd.get("targetViewId") ?? "").trim(),
        beforeViewId: String(fd.get("beforeViewId") ?? "").trim(),
        targetMetrics: String(fd.get("targetMetrics") ?? "").trim(),
        rationale: String(fd.get("rationale") ?? "").trim(),
        verifyTip: String(fd.get("verifyTip") ?? "").trim(),
        notes: String(fd.get("notes") ?? "").trim(),
      }, s.planToastSaved);
      if (ok) { state.planUi.addingStep = false; state.planUi.editingStepId = null; renderPlanSection(); }
      return;
    }

    if (kind === "plan-comment" || kind === "step-comment") {
      const text = String(fd.get("text") ?? "").trim();
      if (!text) return;
      const stepId = kind === "step-comment" ? form.dataset.stepId : undefined;
      const submitEvent = e as SubmitEvent;
      const notifyAi = submitEvent.submitter?.dataset.notify === "true" && state.canMessage;
      const planTitle = state.plan?.title ?? "Processing Plan";
      const stepTitle = stepId ? state.plan?.steps.find((st) => st.id === stepId)?.title : undefined;

      const ok = await callPlanAction({
        action: "add_comment",
        author: "user",
        text,
        ...(stepId ? { stepId } : {}),
      }, notifyAi ? undefined : s.planToastCommentSaved);
      if (ok && notifyAi) {
        try {
          await app.sendMessage({ role: "user", content: [{ type: "text", text: s.planCommentNotifyPrompt(planTitle, text, stepTitle) }] });
          showToast(s.planToastCommentSent);
        } catch (err) {
          showToast(s.planToastFailed(err instanceof Error ? err.message : String(err)));
        }
      }
    }
  });

  // Diagnostics drawer interactions (stage tabs + live PDF toggle + 32-bit measurement)
  $("diagStageGroup").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-diag-stage]");
    if (!btn?.dataset.diagStage) return;
    const next = btn.dataset.diagStage as DiagnosticsStage;
    if (next === state.diagnosticsStage) return;
    state.diagnosticsStage = next;
    state.diagnosticsStagePinned = true;
    syncChrome();
    renderMetricsView();
    if (!state.activeMediaId && state.host.capabilities.nativeMeasure) {
      const cached = getCachedMetrics(state.activeViewId);
      if (!hasStageMetrics(cached, next)) void runDiagnostics(next);
    }
  });

  // 3x3 Aberration Inspector controls (integrated into sub-bar)
  $("btnAberrationRefresh").addEventListener("click", () => {
    pulseClass($("btnAberrationRefresh"), "spin-once");
    void openAberrationInspector(true);
  });
  $("btnAberrationBlink").addEventListener("click", () => {
    state.aberrationShowBefore = !state.aberrationShowBefore;
    renderAberrationGridDom();
  });
  $("aberrationSizeGroup").addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-ab-size]");
    if (!btn?.dataset.abSize) return;
    const next = Number(btn.dataset.abSize) === 384 ? 384 : 256;
    if (next === state.aberrationTileSize) return;
    state.aberrationTileSize = next;
    void openAberrationInspector();
  });
  $("aberrationGrid").addEventListener("click", async (e) => {
    const tileBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-ab-idx]");
    if (!tileBtn?.dataset.abIdx) return;
    const idx = Number(tileBtn.dataset.abIdx);
    const tile = state.aberrationTilesA[idx];
    if (!tile) return;
    state.stageMode = "single";
    state.aberrationShowBefore = false;
    viewer?.setCompareMode("single");
    if (state.activeMediaId) {
      syncChrome();
      viewer?.focusSourceRect(tile.rect);
    } else {
      state.activeCropRect = [...tile.rect];
      syncChrome();
      await renderActiveViews(false);
    }
    showToast(t().toastZoneCrop(t().aberrationTileLabels[idx] ?? ""));
  });

  $("btnRunMetrics").addEventListener("click", () => void runDiagnostics(undefined, true));

  const handleMetricsClick = (e: MouseEvent, fromModal: boolean): void => {
    const target = e.target as HTMLElement;
    const expandBtn = target.closest<HTMLElement>("[data-expand-chart]");
    if (expandBtn?.dataset.expandChart) {
      e.preventDefault();
      e.stopPropagation();
      openChartModal(expandBtn.dataset.expandChart as ChartModalKind);
      return;
    }
    const tipBtn = target.closest<HTMLButtonElement>("[data-tip-toggle]");
    if (tipBtn) {
      const card = tipBtn.closest(".metric-card");
      const tip = card?.querySelector<HTMLElement>(".guide-tip");
      if (tip) {
        const open = tip.classList.toggle("is-open");
        tipBtn.classList.toggle("active", open);
        tipBtn.setAttribute("aria-expanded", String(open));
      }
      return;
    }
    const abBtn = target.closest<HTMLElement>("[data-open-aberration]");
    if (abBtn) {
      if (fromModal) closeChartModal();
      void openAberrationInspector();
      return;
    }
    const zoneNode = target.closest<HTMLElement>("[data-inspect-zone]");
    if (zoneNode?.dataset.inspectZone) {
      if (fromModal) closeChartModal();
      void jumpToZoneCrop(zoneNode.dataset.inspectZone as "tl" | "tr" | "center" | "bl" | "br");
      return;
    }
    const roiMeasBtn = target.closest<HTMLElement>("[data-measure-roi]");
    if (roiMeasBtn) { void measureRoiIn32Bit(); return; }
    const noiseProbeBtn = target.closest<HTMLElement>("[data-noise-probe]");
    if (noiseProbeBtn) { void probeNoiseSpectrumNative1x1(); return; }
    const pdfBtn = target.closest<HTMLElement>("[data-pdf-scale]");
    if (pdfBtn?.dataset.pdfScale) { state.metricsPdfLogY = pdfBtn.dataset.pdfScale === "log"; renderMetricsView(); return; }
    const heroScopeBtn = target.closest<HTMLElement>("[data-hero-scope]");
    if (heroScopeBtn?.dataset.heroScope) {
      const m = heroScopeBtn.dataset.heroScope;
      if (m === "histogram" || m === "waveform" || m === "parade") {
        state.metricsHeroScope = m;
        renderMetricsView();
      }
      return;
    }
    const vecGainBtn = target.closest<HTMLElement>("[data-vec-gain]");
    if (vecGainBtn?.dataset.vecGain) { state.metricsVecGain2x = vecGainBtn.dataset.vecGain === "2"; renderMetricsView(); return; }
    const axisBtn = target.closest<HTMLElement>("[data-hist-axis]");
    if (axisBtn?.dataset.histAxis) { state.metricsHistLogAxis = axisBtn.dataset.histAxis === "log"; renderMetricsView(); return; }
    const gradBtn = target.closest<HTMLElement>("[data-grad-ch]");
    if (gradBtn?.dataset.gradCh !== undefined) { state.metricsGradChannelIdx = Number(gradBtn.dataset.gradCh) || 0; renderMetricsView(); return; }
    const neutBtn = target.closest<HTMLElement>("[data-neut-mode]");
    if (neutBtn?.dataset.neutMode) { state.metricsNeutralityMode = neutBtn.dataset.neutMode === "poststretch" ? "poststretch" : "linear"; void runDiagnostics(undefined, true); return; }
    const starBtn = target.closest<HTMLElement>("[data-inspect-star]");
    if (starBtn?.dataset.inspectStar) {
      const [sxStr, syStr] = starBtn.dataset.inspectStar.split(",");
      const sx = Number(sxStr);
      const sy = Number(syStr);
      if (Number.isFinite(sx) && Number.isFinite(sy)) {
        if (fromModal) closeChartModal();
        const sw = state.lastRenderA?.sourceWidth ?? state.metrics?.psf?.width ?? 4096;
        const sh = state.lastRenderA?.sourceHeight ?? state.metrics?.psf?.height ?? 4096;
        const half = 128;
        const rect: [number, number, number, number] = [
          Math.max(0, Math.round(sx - half)),
          Math.max(0, Math.round(sy - half)),
          Math.min(sw, Math.round(sx + half)),
          Math.min(sh, Math.round(sy + half)),
        ];
        state.stageMode = "single";
        state.aberrationShowBefore = false;
        viewer?.setCompareMode("single");
        if (state.activeMediaId) {
          syncChrome();
          viewer?.focusSourceRect(rect);
        } else {
          state.activeCropRect = rect;
          syncChrome();
          void renderActiveViews(false);
        }
        showToast(t().toastStarCore(sx, sy));
      }
    }
  };

  $("metricsContent").addEventListener("click", (e) => handleMetricsClick(e, false));
  $("chartModalBody").addEventListener("click", (e) => handleMetricsClick(e, true));
  $("metricsContent").addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, summary")) return;
    const host = target.closest<HTMLElement>("[data-expand-dbl]");
    if (host?.dataset.expandDbl) {
      e.preventDefault();
      openChartModal(host.dataset.expandDbl as ChartModalKind);
    }
  });
  $("btnCloseChartModal").addEventListener("click", () => closeChartModal());
  $("chartModal").addEventListener("click", (e) => {
    if (e.target === $("chartModal")) closeChartModal();
  });

  // 60fps crosshair cursor + live readout tooltips on both inline drawer charts and enlarged modal charts
  chartHoverCtrl = attachChartInteractivity(
    [$("metricsContent"), $("chartModalBody")],
    $("chartTooltip"),
    () => {
      const { specA: noiseSpecA, specB: noiseSpecB } = resolveNoiseSpectra();
      return {
        diagA: state.frameDiagA,
        noiseSpecA,
        noiseSpecB,
        roi: state.roiLiveStats,
        bundle: !state.activeMediaId ? getCachedMetrics(state.activeViewId) : null,
        starAuditA: latestStarAuditA ?? viewer?.getStarAuditA() ?? null,
        pdfLogY: state.metricsPdfLogY,
        histLogAxis: state.metricsHistLogAxis,
        gradChannelIdx: state.metricsGradChannelIdx,
        t: t(),
      };
    },
  );

  // History timeline interactions inside Versions drawer
  $("btnHistRefresh").addEventListener("click", () => void loadHistory());
  $("btnHistUndo").addEventListener("click", () => {
    if (state.history && state.history.canUndo && state.history.position > 0) void seekHistoryPosition(state.history.position - 1);
  });
  $("btnHistRedo").addEventListener("click", () => {
    if (state.history && state.history.canRedo) void seekHistoryPosition(state.history.position + 1);
  });
  $("historyContent").addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const toggleBtn = target.closest<HTMLElement>("[data-toggle-src]");
    if (toggleBtn?.dataset.toggleSrc) {
      e.stopPropagation();
      const pos = Number(toggleBtn.dataset.toggleSrc);
      state.selectedHistoryIdx = state.selectedHistoryIdx === pos ? null : pos;
      renderHistoryView();
      return;
    }
    const row = target.closest<HTMLElement>("[data-seek-pos]");
    if (row?.dataset.seekPos !== undefined) {
      const pos = Number(row.dataset.seekPos);
      if (Number.isInteger(pos) && pos >= 0) void seekHistoryPosition(pos);
    }
  });

  // Global keyboard ergonomics (Hold Space to Blink Before, A for Annotations, R for ROI, 1/F zoom, Esc clear)
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && expandedChartKind) {
      e.preventDefault();
      closeChartModal();
      return;
    }
    if (e.key === "Escape" && (activeDropdown || state.menuOpen)) {
      closeDropdown();
      if (state.menuOpen) {
        state.menuOpen = false;
        syncChrome();
      }
      return;
    }
    const tag = (document.activeElement?.tagName ?? "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;

    if (state.stageMode === "grid") {
      if (e.key === "1") syncedCompare?.setNativeZoomPct(100);
      else if (e.key === "2") syncedCompare?.setNativeZoomPct(200);
      else if (e.key === "0" || e.key === "f" || e.key === "F") syncedCompare?.fitAll();
      else if (e.key === "c" || e.key === "C") {
        state.compareUi.showCrosshair = !state.compareUi.showCrosshair;
        syncedCompare?.setShowCrosshair(state.compareUi.showCrosshair);
        syncChrome();
      } else if (e.key === "i" || e.key === "I") {
        state.compareUi.showInfo = !state.compareUi.showInfo;
        renderGridSection(false);
      } else if (e.key === "Escape") {
        void setStageMode("single");
      }
      return;
    }

    if (state.stageMode === "aberration") {
      if (e.code === "Space" && state.aberrationTilesB.some((tile) => Boolean(tile.dataUrl))) {
        e.preventDefault();
        if (!e.repeat) {
          state.aberrationShowBefore = true;
          renderAberrationGridDom();
        }
      } else if (e.key === "[") {
        stepActiveView(-1);
      } else if (e.key === "]") {
        stepActiveView(1);
      } else if (e.key === "Escape" || e.key === "g" || e.key === "G") {
        closeAberrationInspector();
      }
      return;
    }

    if (e.code === "Space" && viewer?.getFrameB()) {
      e.preventDefault();
      if (!e.repeat) viewer.setHoldBlink(true);
    } else if (e.key === "[") {
      stepActiveView(-1);
    } else if (e.key === "]") {
      stepActiveView(1);
    } else if (e.key === "g" || e.key === "G") {
      if (state.activeViewId || state.activeMediaId) void setStageMode("aberration");
    } else if (e.key === "a" || e.key === "A") {
      toggleAnnotationsVisibility();
    } else if (e.key === "j" || e.key === "J") {
      setClipOverlay(!state.clipOverlay);
    } else if (e.key === "r" || e.key === "R") {
      viewer?.setRoiToolActive(!viewer.isRoiToolActive());
      syncChrome();
    } else if (e.key === "1") {
      viewer?.setZoomOneToOne();
    } else if (e.key === "0" || e.key === "f" || e.key === "F") {
      viewer?.fitToView();
    } else if (e.key === "Escape") {
      viewer?.setRoiRect(null);
      viewer?.setRoiToolActive(false);
      if (state.activeAnnotationId) {
        state.activeAnnotationId = null;
        viewer?.setActiveAnnotation(null);
      }
      syncChrome();
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      viewer?.setHoldBlink(false);
      if (state.stageMode === "aberration" && state.aberrationShowBefore) {
        state.aberrationShowBefore = false;
        renderAberrationGridDom();
      }
    }
  });

  window.addEventListener("blur", () => {
    viewer?.setHoldBlink(false);
    if (state.stageMode === "aberration" && state.aberrationShowBefore) {
      state.aberrationShowBefore = false;
      renderAberrationGridDom();
    }
  });
}

async function boot(): Promise<void> {
  buildSkeleton();
  applyStaticLabels();
  showOverlay(t().overlayWaiting, t().overlayWaitingSub);
  renderGridSection(true);
  renderPlanSection();
  renderMetricsView();
  renderHistoryView();

  syncedCompare = new SyncedCompareController({
    onViewportChange: (info) => {
      if (state.stageMode === "grid") {
        state.zoomPct = info.zoomPct;
        state.compareHoverPixel = info.hoverPixel;
        updateTelemetryText();
      }
    },
    onRequestHiRes: (visibleNorm) => {
      void fetchGridHiResTiles(visibleNorm);
    },
  });

  viewer = new AstroCanvasViewer($("canvas") as HTMLCanvasElement, {
    onHoverPixel: (px) => {
      if (state.stageMode === "single" || state.stageMode === "ab") {
        state.hoverPixel = px;
        updateTelemetryText();
      }
    },
    onRoiChange: (rect, stats) => {
      state.roiRect = rect;
      state.roiLiveStats = stats;
      syncDock();
      if (state.activeDrawer === "metrics") renderMetricsView();
    },
    onRoiScreenBox: (box, dragging) => {
      lastRoiScreenBox = box;
      roiDraggingNow = dragging;
      syncRoiFloatingBar();
    },
    onZoomChange: (pct) => {
      if (state.stageMode === "single" || state.stageMode === "ab") {
        state.zoomPct = pct;
        updateTelemetryText();
      }
    },
    onBlinkChange: (showingB) => {
      state.blinkShowingB = showingB;
      updateTelemetryText();
    },
    onFrameStats: (clip) => {
      state.frameClipStats = clip;
      updateTelemetryText();
    },
    onDiagnosticsChange: (diagA, diagB) => {
      state.frameDiagA = diagA;
      state.frameDiagB = diagB;
      if (state.activeDrawer === "metrics") renderMetricsView();
    },
    onAnnotationSelect: (ann) => {
      state.activeAnnotationId = ann?.id ?? null;
      renderAnnotationCard();
    },
  });
  viewer.setBadgeLabels({ aPrefix: t().badgeActiveA, bPrefix: t().badgeRefB, blinkPrefix: t().badgeBlinkB });
  wireEvents();

  // Register ALL SEP-1865 lifecycle handlers BEFORE app.connect().
  app.onhostcontextchanged = (ctx) => applyHostContext(ctx);

  app.ontoolinput = (params) => {
    const args = (params?.arguments ?? {}) as Record<string, unknown>;
    if (typeof args.viewId === "string" && args.viewId.length > 0) state.activeViewId = args.viewId;
    if (typeof args.compareViewId === "string" && args.compareViewId.length > 0) state.compareViewId = args.compareViewId;
    if (args.stf === "auto" || args.stf === "auto_unlinked" || args.stf === "asis" || args.stf === "view") state.stfMode = args.stf;
    if (typeof args.inspectMode === "string") {
      const im = args.inspectMode as InspectFilter;
      if (im === "clipping") {
        state.clipOverlay = true;
        viewer?.setClipOverlay(true);
      } else if (["rgb", "r", "g", "b", "l"].includes(im)) {
        state.inspectFilter = im;
        viewer?.setInspectFilter(im);
      }
    }
    if (args.density === "guided" || args.density === "pro") state.density = args.density;
    if (typeof args.drawer === "string") {
      state.activeDrawer = normalizeDrawer(args.drawer);
    } else if (args.tab === "plan" || args.tab === "metrics" || args.tab === "history") {
      state.activeDrawer = normalizeDrawer(args.tab);
    }
    if (args.tab === "compare" || Array.isArray(args.candidates)) {
      state.stageMode = "grid";
    } else if (typeof args.compareViewId === "string" && args.compareViewId.length > 0) {
      state.stageMode = "ab";
    } else {
      state.stageMode = "single";
    }
    syncChrome();
  };

  app.ontoolresult = (result) => {
    void handleIncomingToolResult(result as unknown as ToolResultLike);
  };

  app.ontoolcancelled = () => {
    setBusy(null);
    showToast(t().toastCancelled);
  };

  app.onteardown = async () => {
    if (planPollTimer !== null) {
      window.clearInterval(planPollTimer);
      planPollTimer = null;
    }
    syncedCompare?.destroy();
    viewer?.destroy();
    return {};
  };

  await app.connect();
  applyHostContext(app.getHostContext());
  refreshCapabilities();
  syncChrome();
  startPlanAutoSync();

  window.setTimeout(() => {
    if (!initializedFromHost) {
      state.shellMode = "studio";
      syncChrome();
      void refreshOpenImages(true);
      void loadPlan(false);
    }
  }, 450);
}

void boot();
