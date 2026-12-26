// Browser-side types and safe response parsers for Bifrost Studio MCP App.

export type StfMode = "auto" | "auto_unlinked" | "asis" | "view";
export type CompareMode = "single" | "split" | "blink";
export type InspectFilter = "rgb" | "r" | "g" | "b" | "l" | "clipping";
export type DensityMode = "guided" | "pro";
export type StageMode = "single" | "ab" | "grid" | "aberration";
export type DrawerKind = "none" | "plan" | "metrics" | "versions";
export type StudioTab = "viewer" | "compare" | "plan" | "metrics" | "history";

export type AnnotationKind = "info" | "issue" | "good" | "target";

export interface CanvasAnnotation {
  id: string;
  label: string;
  note?: string;
  kind: AnnotationKind;
  x?: number;
  y?: number;
  rect?: [number, number, number, number];
}

export interface PixelProbe {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  l: number;
}

export interface FrameClipStats {
  shadowClipPct: number;
  highlightClipPct: number;
}

export type DarkCastKind = "neutral" | "red" | "green" | "blue" | "magenta" | "cyan" | "yellow";

export type HeroScopeMode = "histogram" | "waveform" | "parade";

export interface ScopeTelemetry {
  /** Exact 256-level (0..255) per-channel histograms for crisp Photoshop/Resolve rendering. */
  bins256: { r: Uint32Array; g: Uint32Array; b: Uint32Array; l: Uint32Array };
  /** Luma Waveform 2D phosphor accumulation grid (waveW cols x waveH IRE rows). */
  waveW: number;
  waveH: number;
  waveformL: Uint16Array;
  /** RGB Parade 2D phosphor accumulation grids (paradeW cols x waveH IRE rows per channel). */
  paradeW: number;
  paradeR: Uint16Array;
  paradeG: Uint16Array;
  paradeB: Uint16Array;
  /** ITU-R BT.709 (Cb, Cr) 2D Vectorscope pixel-cloud accumulation grid (vecSize x vecSize). */
  vecSize: number;
  vecCount: Uint16Array;
  vecR: Uint32Array;
  vecG: Uint32Array;
  vecB: Uint32Array;
}

export interface FrameDiagnostics {
  sampleCount: number;
  bins: { r: number[]; g: number[]; b: number[]; l: number[] };
  telemetry?: ScopeTelemetry;
  p01L: number;
  p50L: number;
  p99L: number;
  shadowClipPct: number;
  highlightClipPct: number;
  tones: {
    blackPct: number;
    dustPct: number;
    midPct: number;
    highPct: number;
  };
  hueBins: number[];
  satMedian: number;
  satP95: number;
  overSatPct: number;
  darkChromaMean: number;
  darkHighSatPct: number;
  darkCast: {
    kind: DarkCastKind;
    deltaR: number;
    deltaG: number;
    deltaB: number;
  };
}

export type DiagnosticsStage = "color" | "linear" | "stars";

export interface NoiseChannelStat {
  channel: number;
  name: string;
  sigma: number;
  pixelFraction?: number | null;
}

export interface NoiseData {
  viewId: string;
  method: string;
  channels: NoiseChannelStat[];
}

export interface RoiLiveStats {
  rect: [number, number, number, number];
  sampleCount: number;
  mean: { r: number; g: number; b: number; l: number };
  stdDev: { r: number; g: number; b: number; l: number };
  shadowClipPct: number;
  highlightClipPct: number;
  bins: { r: number[]; g: number[]; b: number[] };
}

export interface ComparisonCandidate {
  viewId: string;
  label: string;
  summary?: string;
  badge?: string;
  stf?: StfMode;
  width?: number;
  height?: number;
  exists?: boolean;
}

export interface ComparisonSession {
  id: string;
  title: string;
  prompt?: string;
  stf: StfMode;
  rect: [number, number, number, number] | null;
  candidates: ComparisonCandidate[];
  createdAt: string;
}

export type PlanPhase = "linear" | "stretch" | "nebula" | "stars" | "polish" | "custom";
export type PlanStepStatus = "pending" | "in_progress" | "done" | "skipped" | "blocked";
export type CommentAuthor = "user" | "agent";

export interface PlanComment {
  id: string;
  author: CommentAuthor;
  text: string;
  resolved: boolean;
  createdAt: string;
}

export interface PlanStep {
  id: string;
  title: string;
  phase: PlanPhase;
  status: PlanStepStatus;
  rationale?: string;
  verifyTip?: string;
  targetMetrics?: string;
  processHint?: string;
  targetViewId?: string;
  beforeViewId?: string;
  historyPosition?: number;
  notes?: string;
  comments: PlanComment[];
  updatedAt: string;
}

export interface ProcessingPlan {
  revision: number;
  id: string;
  title: string;
  target?: string;
  strategy: string;
  activeViewId?: string;
  createdAt: string;
  updatedAt: string;
  comments: PlanComment[];
  steps: PlanStep[];
}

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

export interface OpenImageView {
  id: string;
  kind: "main" | "preview";
}

export type HostEngineKind = "pixinsight" | "siril" | "saspro" | "generic";

export interface StudioHostCapabilities {
  multiView: boolean;
  previews: boolean;
  history: boolean;
  syncHostStf: boolean;
  nativeMeasure: boolean;
  stfModes: StfMode[];
}

export interface StudioHostInfo {
  engine: HostEngineKind;
  displayName: string;
  capabilities: StudioHostCapabilities;
}

export interface AvailableEngineInfo {
  engine: HostEngineKind;
  displayName: string;
  connected: boolean;
  mode?: "gui" | "cli";
  cliAvailable?: boolean;
}

export type MediaKind = "reference" | "temp" | "diagram";

export interface StudioMediaItem {
  id: string;
  label: string;
  kind: MediaKind;
  dataUrl: string;
  sourcePath?: string;
  width?: number;
  height?: number;
  bytes?: number;
  note?: string;
  localUpload?: boolean;
}

export interface OpenImageItem {
  id: string;
  visible?: boolean | null;
  filePath: string | null;
  geometry: { width: number; height: number; channels: number };
  sample: { bits: number; floatingPoint: boolean; color: boolean };
  astrometry: { hasSolution: boolean };
  views: OpenImageView[];
}

export interface RenderPayload {
  viewId: string;
  viewIds?: string[];
  dataUrl?: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  cropRect: [number, number, number, number];
  stfMode: string;
  bytes?: number;
  renderMs?: number;
  warnings: string[];
  isComparePlate?: boolean;
}

export interface HistoryEntryItem {
  containerIndex?: number;
  processId: string;
  source?: string;
  truncated?: boolean;
}

export interface HistoryPayload {
  viewId: string;
  viewUniqueId: string;
  position: number;
  canUndo: boolean;
  canRedo: boolean;
  totalEntries?: number;
  entries?: HistoryEntryItem[];
}

export interface HistogramChannelStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  stdDev: number;
  p001: number;
  p01: number;
  p05: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  p99: number;
  p999: number;
  zeroClippedFrac: number;
  satClippedFrac: number;
}

export interface HistogramData {
  viewId: string;
  width: number;
  height: number;
  channels: number;
  rect: [number, number, number, number];
  perChannel: HistogramChannelStats[];
  luminance?: HistogramChannelStats;
}

export interface PsfZoneStats {
  count: number;
  fwhmPx: number | null;
  fwhmXPx: number | null;
  fwhmYPx: number | null;
  fwhmArcsec: number | null;
  eccentricity: number | null;
  aspectRatio: number | null;
  thetaDeg: number | null;
  beta: number | null;
  peakMedian: number | null;
  fitMadMedian: number | null;
}

export type StarFringeKind = "none" | "purple" | "magenta" | "green" | "cyan" | "blue" | "red" | "amber";
export type StarArtifactKind = "dark_ring" | "color_fringe" | "chroma_blotch" | "clipped_core" | "hard_edge" | "healthy";

export interface StarColorSample {
  h: number;
  s: number;
  l: number;
  x: number;
  y: number;
  nonPlanckian: boolean;
}

export interface StarOffenderReport {
  kind: StarArtifactKind;
  x: number;
  y: number;
  fwhm: number;
  peak: number;
  localBgL: number;
  severity: number;
  darkRingDepth: number;
  haloSat: number;
  fringeKind: StarFringeKind;
  azimChromaStd: number;
  clippedPx: number;
  edgeRatio: number;
  radialL: number[];
  radialR: number[];
  radialG: number[];
  radialB: number[];
  thumbDataUrl?: string;
}

export interface StarPostAuditData {
  precision: "float32" | "display8";
  starCount: number;
  isColor: boolean;
  clippedPct: number;
  bleachedCorePct: number;
  darkRingPct: number;
  worstDarkRingDepth: number;
  colorFringePct: number;
  dominantFringe: StarFringeKind;
  meanHaloChroma: number;
  chromaBlotchPct: number;
  meanAzimChromaStd: number;
  nonPlanckianPct: number;
  magentaStarPct: number;
  greenStarPct: number;
  hardEdgePct: number;
  colorSamples: StarColorSample[];
  worstStars: StarOffenderReport[];
}

export interface BrightStarProfile {
  x: number;
  y: number;
  fwhmX: number;
  fwhmY: number;
  peak: number;
  background: number;
  flux: number;
  beta: number;
  radialProfile: Array<number | null>;
  radialProfileR?: Array<number | null>;
  radialProfileG?: Array<number | null>;
  radialProfileB?: Array<number | null>;
}

export interface PsfData {
  viewId: string;
  width: number;
  height: number;
  psfType: string;
  resolutionArcsecPerPx: number | null;
  detectedTotal: number;
  fittedCount: number;
  summary: PsfZoneStats;
  zones: {
    center: PsfZoneStats;
    tl: PsfZoneStats;
    tr: PsfZoneStats;
    bl: PsfZoneStats;
    br: PsfZoneStats;
  };
  brightestStars: BrightStarProfile[];
  postProcessing?: StarPostAuditData;
}

export interface GradientChannelSummary {
  channel: number;
  name: string;
  centerMedian: number;
  cornerMedians: number[];
  cornerSpread: number;
  cornerSpreadPctOfCenter: number;
  maxDeviationPct: number;
  plane: { a: number; bx: number; by: number } | null;
}

export interface GradientBox {
  i: number;
  j: number;
  x: number;
  y: number;
  medians: number[];
}

export interface GradientData {
  viewId: string;
  gridSize: number;
  boxWidth: number;
  boxHeight: number;
  channels: GradientChannelSummary[];
  boxes: GradientBox[];
}

export interface NeutralityData {
  viewId: string;
  mode: "linear" | "poststretch";
  samples: number;
  stride: number;
  luminanceMedian?: number;
  bandCount?: number;
  perChannelMedian?: { R: number; G: number; B: number };
  spreadPct?: number | null;
  nearNeutral?: {
    count: number;
    perChannelMedian: { R: number; G: number; B: number };
    bgChroma: number | null;
  };
  faint?: { count: number; signalMedian: number | null };
  bright?: { count: number; signalMedian: number | null };
  note?: string;
}

export interface WcsData {
  viewId: string;
  hasSolution: boolean;
  width?: number;
  height?: number;
  referenceSystem?: string;
  resolutionArcsecPerPx?: number;
  fovDeg?: { width: number; height: number };
  rotationDeg?: number;
  flipped?: boolean;
  center?: { ra: number; dec: number } | null;
}

export type NoiseBandKey = "hf" | "shf" | "mf" | "lf";
export type NoiseSpectrumVerdict = "balanced" | "over_smooth" | "over_denoised" | "under_denoised" | "chroma_blotch" | "mottled_mf" | "banding";
export type NoisePatternKind = "isotropic" | "horizontal" | "vertical" | "diagonal";
export type NoiseRegionSource = "auto" | "roi";

export interface NoiseSpectrumBand {
  key: NoiseBandKey;
  /** Effective wavelet scale label (e.g. "1–2px" at 1:1, or "~3–5px" on downsampled preview). */
  scalePx: string;
  /** Visible octave Lightness amplitude in CIE L* ΔE units (1.0 ≈ 1 JND). */
  luma: number;
  /** Visible octave Chrominance amplitude in CIE a*b* ΔE units (1.0 ≈ 1 JND). */
  chroma: number;
  /** Perceptual Chroma-to-Luma ΔE ratio (ΔE_C / ΔE_L). */
  ratioCL: number;
}

export interface NoiseSpectrumData {
  isColor: boolean;
  /** Source pixels per analyzed display pixel (~1.0 at 1:1 crop/probe, >1.0 on full-frame preview). */
  pxScale: number;
  /** Whether the analysis ran on automatic quietest dark-sky tiles or a user-selected ROI box. */
  regionSource: NoiseRegionSource;
  /** Best quiet dark-sky patch rect [x0, y0, x1, y1] in analyzed image coordinates (for 1:1 native probe). */
  sampleRect: [number, number, number, number];
  /** True when pixels came from a dedicated 1:1 native host probe rather than a downsampled preview. */
  isNativeProbe?: boolean;
  bands: [NoiseSpectrumBand, NoiseSpectrumBand, NoiseSpectrumBand, NoiseSpectrumBand];
  /** HF(1-2px) / MF(6-10px) visible CIE L* ratio. Low ratio with elevated MF signals plastic HF collapse. */
  hfMfRatio: number;
  /** Mid+Low frequency mean Chroma / Luma ΔE ratio. > 1.05 signals color mottling / blotches. */
  chromaLumaMidLow: number;
  /** High-frequency CIE L* noise in flat dark background zone (ΔE). */
  bgHfLuma: number;
  /** High-frequency CIE L* detail energy in bright nebula zone (ΔE, for Ref B selectivity). */
  brightHfLuma: number;
  /** CSF-weighted RSS perceptual Lightness noise (ΔE). */
  perceptualLumaDE: number;
  /** CSF-weighted RSS perceptual Chrominance noise (ΔE). */
  perceptualChromaDE: number;
  /** Combined CSF + pattern-weighted subjective perceptual noise (ΔE). */
  perceptualDE: number;
  /** Subjective visual noise score 0..100 (~15–45 ideal natural grain, <14 over-smoothed, >60 noisy). */
  subjectiveScore: number;
  /** Mid/high-frequency directional structure coherence 0..1 (0 = clean random grain, >0.25 = banding/walking streaks). */
  patternAnisotropy: number;
  patternKind: NoisePatternKind;
  verdict: NoiseSpectrumVerdict;
  tone: "good" | "info" | "warn" | "bad";
}

export interface MetricsBundle {
  viewId: string;
  measuredAt: number;
  histogram?: HistogramData;
  noise?: NoiseData;
  psf?: PsfData;
  gradient?: GradientData;
  neutrality?: NeutralityData;
  wcs?: WcsData;
  errors: Array<{ kind: string; message: string }>;
}

export interface RuntimeIdentity {
  instanceId?: number;
  sessionId?: string;
  endpoint?: string;
  operations?: string[];
}

export interface StudioInitData {
  mode: "studio";
  host?: StudioHostInfo;
  availableEngines?: AvailableEngineInfo[];
  connected: boolean;
  error?: string;
  images: OpenImageItem[];
  media?: StudioMediaItem[];
  activeMediaId?: string | null;
  activeViewId?: string | null;
  compareViewId?: string | null;
  tab?: StudioTab;
  drawer?: DrawerKind | "views" | "history";
  stf?: StfMode;
  inspectMode?: InspectFilter;
  density?: DensityMode;
  annotations?: CanvasAnnotation[];
  focusRect?: [number, number, number, number] | null;
  comparison?: ComparisonSession | null;
  plan?: ProcessingPlan | null;
  planSummary?: PlanSummary | null;
  runtime?: RuntimeIdentity | null;
}

export interface ToolResultLike {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
}

export function extractData<T = Record<string, unknown>>(result: ToolResultLike | undefined): T | null {
  if (!result) return null;
  const sc = result.structuredContent;
  if (sc && typeof sc === "object") {
    if ("data" in sc && sc.data !== undefined && sc.data !== null) {
      return sc.data as T;
    }
    return sc as T;
  }
  const textBlock = result.content?.find((c) => c.type === "text" && typeof c.text === "string");
  if (textBlock?.text) {
    try {
      const parsed = JSON.parse(textBlock.text);
      if (parsed && typeof parsed === "object") {
        if ("data" in parsed && parsed.data !== undefined) return parsed.data as T;
        return parsed as T;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function extractErrorMessage(result: ToolResultLike | undefined): string | null {
  if (!result) return null;
  const sc = result.structuredContent;
  if (sc && typeof sc === "object" && "error" in sc && sc.error && typeof sc.error === "object") {
    const err = sc.error as { message?: unknown };
    if (typeof err.message === "string" && err.message.length > 0) return err.message;
  }
  if (result.isError) {
    const textBlock = result.content?.find((c) => c.type === "text" && typeof c.text === "string");
    if (textBlock?.text) return textBlock.text;
    return "Tool execution failed";
  }
  return null;
}

export function extractInlineImageUrl(result: ToolResultLike | undefined): string | null {
  if (!result?.content) return null;
  const img = result.content.find((c) => c.type === "image" && typeof c.data === "string" && c.data.length > 0);
  if (!img?.data) return null;
  const mime = img.mimeType || "image/jpeg";
  return `data:${mime};base64,${img.data}`;
}

export function normalizeRect(
  raw: unknown,
  fallbackW: number,
  fallbackH: number,
): [number, number, number, number] {
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => typeof n === "number" && Number.isFinite(n))) {
    return [raw[0] as number, raw[1] as number, raw[2] as number, raw[3] as number];
  }
  return [0, 0, Math.max(1, fallbackW), Math.max(1, fallbackH)];
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
