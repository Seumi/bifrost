// Bilingual (Simplified Chinese + English) UI strings for Bifrost Studio.

export type Locale = "zh" | "en";

export interface StudioStrings {
  brandTitle: string;
  connConnected: string;
  connDisconnected: string;
  noOpenViewsOption: string;
  tabViewer: string;
  tabCompare: string;
  tabPlan: string;
  tabMetrics: string;
  tabHistory: string;
  btnViews: string;
  btnViewsTitle: string;
  btnRefresh: string;
  btnRefreshTitle: string;
  btnExpand: string;
  btnExitFull: string;
  btnExpandTitle: string;
  langToggleLabel: string;
  langToggleTitle: string;

  sideOpenViews: string;
  sideRoi: string;
  sideRoiHint: string;
  sideShortcuts: string;
  shortcutLine1: string;
  shortcutLine2: string;
  shortcutLine3: string;
  noOpenImagesSide: string;
  piNotRunningSide: string;
  compareBTitle: string;

  stfAuto: string;
  stfUnlinked: string;
  stfAsIs: string;
  stfView: string;
  stfGroupTitle: string;
  cmpSingle: string;
  cmpSplit: string;
  cmpBlink: string;
  cmpGroupTitle: string;
  btnPinB: string;
  btnClearPin: string;
  btnPinBTitle: string;
  btnLiveAB: string;
  btnLiveABTitle: string;
  btnZoomOutTitle: string;
  btnZoomFit: string;
  btnZoomFitTitle: string;
  btnZoom11: string;
  btnZoom11Title: string;
  btnZoomInTitle: string;
  btnRoi: string;
  btnRoiTitle: string;
  btnFullFrame: string;
  btnFullFrameTitle: string;
  btnSyncStf: string;
  btnSyncStfTitle: string;

  roiCrop: string;
  roiPreview: string;
  roiAttach: string;
  roiAsk: string;
  roiClear: string;

  overlayWaiting: string;
  overlayWaitingSub: string;
  overlayRefreshBtn: string;
  overlayNoImageTitle: string;
  overlayNoImageSub: string;
  overlayDisconnectedTitle: string;
  overlayDisconnectedSub: string;
  overlayRenderFailed: string;

  busyRendering: (viewId: string) => string;
  busyRefreshing: string;
  busySeeking: (pos: number) => string;
  busyCreatingPreview: string;
  busySyncingStf: string;

  toastClearedPin: string;
  toastPinnedB: string;
  toastPreviewCreated: (viewId: string) => string;
  toastPreviewFailed: (err: string) => string;
  toastStfSynced: (mode: string) => string;
  toastStfSyncFailed: (err: string) => string;
  toastAttachedRoi: (coords: string) => string;
  toastAttachFailed: (err: string) => string;
  toastSentRoi: string;
  toastSendFailed: (err: string) => string;
  toastSeekDone: (pos: number) => string;
  toastSeekFailed: (err: string) => string;
  toastStarCore: (x: number, y: number) => string;
  toastCompareBError: (err: string) => string;
  toastCancelled: string;

  statusIdle: string;
  statusCrop: string;
  pinnedSuffix: string;

  btnRunDiagnostics: string;
  metricsHint: string;
  metricsEmptyPrompt: string;
  metricsSelectFirst: string;
  metricsMeasuring: (viewId: string) => string;
  metricsClickPrompt: (viewId: string) => string;
  metricsNoData: string;
  metricsFailed: string;

  histTitle: string;
  histSub: (rect: string) => string;
  histLogX: string;
  histLinearX: string;
  histColCh: string;
  histColMedian: string;
  histColZeroClip: string;
  histColSat: string;

  psfTitle: string;
  psfSub: (type: string, fitted: number, total: number, fwhm: string, arcsec: string, ecc: string) => string;
  psfZoneTL: string;
  psfZoneTR: string;
  psfZoneCenter: string;
  psfZoneBL: string;
  psfZoneBR: string;
  psfNoStars: string;
  psfRadialLabel: string;
  psfStarTitle: (x: number, y: number) => string;
  psfStarPeak: string;

  gradTitle: (g: number) => string;
  gradSub: (spread: string, maxDev: string, plane: string) => string;
  gradPlaneSlope: (bx: string, by: string) => string;
  gradPlaneNA: string;
  gradCellTitle: (i: number, j: number, med: string, delta: string) => string;

  neutTitle: (modeLabel: string) => string;
  neutModeLinear: string;
  neutModePost: string;
  neutLinearHeadline: (spread: string, isNeutral: boolean) => string;
  neutPostHeadline: (chroma: string, faint: string, bright: string) => string;

  wcsTitle: string;
  wcsSolvedSub: string;
  wcsUnsolvedSub: string;
  wcsNone: string;
  wcsScale: string;
  wcsFov: string;
  wcsPa: string;
  wcsFlipped: string;
  wcsNormal: string;
  wcsRa: string;
  wcsDec: string;
  wcsFrame: string;

  histUndo: string;
  histRedo: string;
  histReload: string;
  histEmpty: string;
  histSelectFirst: string;
  histLoading: (viewId: string) => string;
  histNoneLoaded: string;
  histReadFailed: string;
  histInitial: string;
  histCurrent: string;
  histSeek: string;
  histShowCode: string;
  histHideCode: string;
  histPosMeta: (viewId: string, pos: number, total?: number) => string;

  contextRoiText: (viewId: string, stf: string, coords: string, dims: string) => string;
  askRoiText: (viewId: string, stf: string, coords: string, dims: string) => string;

  // Processing Plan & Review
  planEmptyTitle: string;
  planEmptySub: string;
  planCreateBtn: string;
  planAskAiCreateBtn: string;
  planAskAiCreatePrompt: (viewId: string | null) => string;
  planAddStepBtn: string;
  planEditMetaBtn: string;
  planSyncAiBtn: string;
  planReloadBtn: string;
  planClearBtn: string;
  planClearConfirm: string;
  planStrategyTitle: string;
  planStrategyEmpty: string;
  planProgressLabel: (done: number, total: number, pct: number) => string;
  planOpenCommentsBadge: (count: number) => string;
  planRevBadge: (rev: number) => string;
  planCommentsTitle: string;
  planCommentPlaceholder: string;
  planStepCommentPlaceholder: string;
  planSaveCommentBtn: string;
  planCommentAndNotifyBtn: string;
  planCommentBtn: string;
  planRunStepBtn: string;
  planEditBtn: string;
  planDeleteBtn: string;
  planMoveUpTitle: string;
  planMoveDownTitle: string;
  planResolveBtn: string;
  planReopenBtn: string;
  planAuthorUser: string;
  planAuthorAgent: string;
  planSaveBtn: string;
  planCancelBtn: string;
  planFieldTitle: string;
  planFieldTarget: string;
  planFieldStrategy: string;
  planFieldPhase: string;
  planFieldStatus: string;
  planFieldProcess: string;
  planFieldView: string;
  planFieldRationale: string;
  planFieldNotes: string;
  planStepTitlePlaceholder: string;
  planNoSteps: string;
  planPhaseLabels: Record<"linear" | "stretch" | "nebula" | "stars" | "polish" | "custom", string>;
  planStatusLabels: Record<"pending" | "in_progress" | "done" | "skipped" | "blocked", string>;
  planToastSaved: string;
  planToastSynced: string;
  planToastCommentSaved: string;
  planToastCommentSent: string;
  planToastStepSent: string;
  planToastCleared: string;
  planToastFailed: (err: string) => string;
  planRunStepPrompt: (index: number, title: string, phase: string, rationale?: string, processHint?: string, viewId?: string) => string;
  planCommentNotifyPrompt: (planTitle: string, commentText: string, stepTitle?: string) => string;
  planSyncContextSummary: (title: string, done: number, total: number, unresolved: number) => string;

  // Candidate Comparison & Selection Board
  cmpEmptyTitle: string;
  cmpEmptySub: string;
  cmpBuildFromOpenBtn: (count: number) => string;
  cmpAskAiCompareBtn: string;
  cmpAskAiComparePrompt: string;
  cmpUseCropBtn: string;
  cmpUseFullBtn: string;
  cmpOpenSplitBtn: string;
  cmpRerenderBtn: string;
  cmpLoadingThumb: string;
  cmpMissingView: string;
  cmpSelectBtn: string;
  cmpSelectedBtn: string;
  cmpInspectBtn: string;
  cmpSetATitle: string;
  cmpSetBTitle: string;
  cmpSelectedReadout: (letter: string, label: string, viewId: string) => string;
  cmpNoneSelectedReadout: string;
  cmpNotePlaceholder: string;
  cmpConfirmSendBtn: string;
  cmpAttachChoiceBtn: string;
  cmpRejectBtn: string;
  cmpToastChoiceSent: (label: string) => string;
  cmpToastChoiceAttached: (label: string) => string;
  cmpToastRejectSent: string;
  cmpConfirmMessage: (title: string, letter: string, label: string, viewId: string, note: string) => string;
  cmpAttachContext: (title: string, letter: string, label: string, viewId: string, note: string) => string;
  cmpRejectMessage: (title: string, note: string) => string;
  cmpSyncHint: string;
  cmpCrosshairBtn: string;
  cmpCrosshairTitle: string;
  cmpFetchHiResBtn: string;
  cmpFetchHiResTitle: string;
  cmpHiResBusy: string;
  cmpHiResReady: string;
  cmpNoneSelectedShort: string;
  cmpInfoBtn: string;
  cmpInfoTitle: string;

  // Studio 2.0 Unified Observatory Chrome & Agent Dock
  modeSingle: string;
  modeSplit: string;
  modeBlink: string;
  modeGrid: string;
  drawerViews: string;
  drawerPlan: string;
  drawerMetrics: string;
  drawerHistory: string;
  drawerCloseTitle: string;
  dockPlaceholderView: (viewId: string | null) => string;
  dockPlaceholderRoi: string;
  dockPlaceholderGrid: string;
  dockSendBtn: string;
  dockConfirmPickBtn: string;
  dockAttachBtn: string;
  dockToastSent: string;
  dockViewPrompt: (viewId: string, stf: string, userNote: string) => string;
  dockRoiPromptWithNote: (viewId: string, stf: string, coords: string, dims: string, userNote: string) => string;
  viewsCompareSelectedBtn: string;
  menuMoreTitle: string;
  dockAttachToChatBtn: string;
  dockUsePickBtn: string;
  dockSendRoiBtn: string;

  // Darkroom Workbench, Guided Teaching & Quantitative Instruments
  inspectRgb: string;
  inspectR: string;
  inspectG: string;
  inspectB: string;
  inspectL: string;
  inspectClip: string;
  inspectSelectTitle: string;
  btnBefore: string;
  btnBeforeTitle: string;
  btnBackToDarkroom: string;
  drawerVersions: string;
  densityGuided: string;
  densityPro: string;
  densityToggleTitle: string;
  annotationsToggleLabel: (count: number, visible: boolean) => string;
  annotationsHideBtn: string;
  annotationsShowBtn: string;
  annotationFocusBtn: string;
  annotationEmptyNote: string;
  clipStatusHigh: (pct: string) => string;
  clipStatusShadow: (pct: string) => string;
  clipStatusTitle: string;
  roiLocalDiagBtn: string;
  roiLiveTitle: string;
  roiLiveSub: (coords: string, dims: string) => string;
  roiMeasure32Btn: string;
  roiMeasure32Busy: string;
  roiMeanLabel: string;
  roiStdLabel: string;
  healthGood: string;
  healthWarn: string;
  healthBad: string;
  guideHistTip: string;
  guidePsfTip: string;
  guideGradTip: string;
  guideNeutTip: string;
  guideRoiTip: string;
  planFieldVerifyTip: string;
  planFieldTargetMetrics: string;
  planFieldBeforeView: string;
  planVerifyLabel: string;
  planTargetLabel: string;
  planCompareBeforeBtn: string;
  versionsHistoryTitle: string;
  versionsBranchesTitle: string;
  versionsSetBeforeBtn: string;
  versionsBeforeActive: string;
  versionsCompareCheckedBtn: (count: number) => string;
  versionsPinCurrentBtn: string;
  versionsOpenCompareBtn: string;
  cmpSetPrimaryBtn: string;
  toastAutoBeforeReady: string;
  toastSetPrimary: (label: string) => string;
  toastRoiMeasured: string;
  autoBeforeLabel: string;
  menuDensityTitle: string;
  menuDensityGuidedShort: string;
  menuDensityProShort: string;
  menuSyncStfShort: string;
  menuLangTitle: string;
  menuLangValue: string;
  menuAnnotationsHideShort: string;
  menuAnnotationsShowShort: string;

  // Grouped Views, Non-Host Reference/Temp Media & Multi-Host Engine Support
  groupWorkingViews: (host: string) => string;
  groupMasksTemp: string;
  groupExternalMedia: string;
  mediaKindLabels: Record<"reference" | "temp" | "diagram", string>;
  mediaImportBtn: string;
  mediaImportShortBtn: string;
  mediaToastAdded: (label: string) => string;
  mediaSetRefBtn: string;
  mediaRefActive: string;
  mediaBadgeMask: string;
  mediaBadgeHidden: string;
  mediaExternalMetricsNote: string;
  mediaRemoveTitle: string;
  menuSyncStfHost: (host: string) => string;
  roiPreviewShort: string;
  roiMeasure32Host: (host: string) => string;
  hostDisconnectedTitle: (host: string) => string;
  hostDisconnectedSub: (host: string) => string;
  hostNoImageTitle: (host: string) => string;
  hostNoImageSub: (host: string) => string;
  hostRefreshBtn: (host: string) => string;
  hostRefreshTitle: (host: string) => string;
  hostConnDisconnected: (host: string) => string;
  hostNoOpenImagesSide: (host: string) => string;
  hostNotRunningSide: (host: string) => string;
  dropMediaHint: string;
  stfExternalLabel: string;

  // Stage-Focused Observatory Diagnostics (PDF Histogram, Tone/Gray-Lift, Hue/Sat, Dark Cast, Noise/SNR, Delta)
  diagStageColor: string;
  diagStageLinear: string;
  diagStageStars: string;
  diagRunShortBtn: string;
  diagNeedRunStage: (stageLabel: string) => string;
  wcsCompactNone: string;
  pdfTitle: string;
  scopeHistLabel: string;
  scopeWaveLabel: string;
  scopeParadeLabel: string;
  pdfLogY: string;
  pdfLinY: string;
  toneBlackLabel: string;
  toneDustLabel: string;
  toneMidLabel: string;
  toneHighLabel: string;
  toneBlackPtLabel: string;
  toneGrayLiftBadge: string;
  toneShadowClipBadge: string;
  toneBalancedBadge: string;
  guideToneTip: string;
  colorHealthTitle: string;
  satMedLabel: string;
  satP95Label: string;
  overSatLabel: string;
  darkNoiseLabel: string;
  darkCastPrefix: string;
  darkCastLabels: Record<"neutral" | "red" | "green" | "blue" | "magenta" | "cyan" | "yellow", string>;
  guideColorTip: string;
  deltaTitle: (beforeLabel: string) => string;
  deltaBlackPt: string;
  deltaHighClip: string;
  deltaSatMed: string;
  deltaDarkChroma: string;
  noiseTitle: string;
  noiseSub: (method: string) => string;
  noiseWeakestCallout: (ch: string, ratio: string) => string;
  guideNoiseTip: string;
  starSatRatioLabel: string;
  starRadialFoldTitle: (count: number) => string;

  // Sensor Tilt Crosshair Square & 3x3 Aberration Inspector
  tiltLabel: string;
  tiltNone: string;
  tiltMild: string;
  tiltSevere: string;
  offAxisLabel: string;
  tiltDirLabel: string;
  tiltDirBalanced: string;
  tiltDirTop: string;
  tiltDirBottom: string;
  tiltDirLeft: string;
  tiltDirRight: string;
  tiltCornerClickHint: string;
  aberrationBtn: string;
  aberrationShortBtn: string;
  aberrationBtnTitle: string;
  aberrationRefreshTitle: string;
  aberrationTitle: (viewName: string) => string;
  aberrationLoading: string;
  aberrationTileLabels: [string, string, string, string, string, string, string, string, string];
  aberrationBlinkHint: string;
  toastZoneCrop: (label: string) => string;

  // Star Post-Processing Artifact Audit (Clipping, Dark Ringing, Color Fringing, Chroma Blotches, Planckian, Hard Edges)
  starAuditTitle: string;
  starAuditSub: (count: number, precision: string) => string;
  starAuditPrec32: string;
  starAuditPrecLive: string;
  starAuditEmpty: string;
  starAuditDeltaTitle: (beforeLabel: string) => string;
  starDefectClip: string;
  starDefectBleached: (pct: string) => string;
  starDefectDarkRing: string;
  starDefectDarkDepth: (depth: string) => string;
  starDefectFringe: string;
  starDefectBlotch: string;
  starDefectHardEdge: string;
  starDefectNonPlanck: (magPct: string, grnPct: string) => string;
  starFringeLabels: Record<"none" | "purple" | "magenta" | "green" | "cyan" | "blue" | "red" | "amber", string>;
  starKindLabels: Record<"dark_ring" | "color_fringe" | "chroma_blotch" | "clipped_core" | "hard_edge" | "healthy", string>;
  starPlanckTitle: string;
  starPlanckNormal: string;
  starPlanckForbidden: string;
  starGalleryTitle: string;
  starRadialBgLegend: string;
  guideStarAuditTip: string;

  // Unified 4-Peer Stage Modes & Explicit A vs B Labels
  stageSingle: string;
  stageAb: string;
  stageGrid: string;
  stageAberration: string;
  stageSingleTitle: string;
  stageAbTitle: string;
  stageGridTitle: string;
  stageAberrationTitle: string;
  badgeActiveA: string;
  badgeRefB: string;
  badgeBlinkB: string;
  selectBPlaceholder: string;
  swapABTitle: string;
  groupSnapshots: string;
  pinSnapshotAction: string;
  clearBAction: string;
  importAsBAction: string;
  toastNeedSecondView: string;
  toastSwappedAB: string;
  abBlinkBtn: (bName: string) => string;
  abBlinkActiveBtn: (bName: string) => string;
  abViewingStatus: (slot: "A" | "B", name: string) => string;
  rowActiveABadge: string;
  leftDrawerTitle: string;
  leftDrawerToggleTitle: string;
  leftDrawerShortcutHint: string;
  engineSwitchTitle: string;
  busySwitchingEngine: (name: string) => string;
  toastEngineSwitched: (name: string) => string;
  toastEngineSwitchFailed: (err: string) => string;
  busyCapturingRoi: string;
  toastAttachedRoiWithImage: (coords: string) => string;
  roiContextPillLabel: (name: string, dims: string) => string;
  roiImagePillTitle: (name: string, dims: string) => string;
  planContextPillLabel: (title: string) => string;
  cmpContextPillLabel: (letter: string, label: string) => string;
  chartExpandTitle: string;
  chartModalCloseTitle: string;
  chartHoverIntensity: string;
  chartHoverTone: string;
  chartHoverCdfPct: string;
  chartHoverHueShare: string;
  chartHoverRadius: string;
  chartHoverDeltaBg: string;
  chartHoverClickJump: string;
  chartHueSectorNames: string[];
  noiseSpecTitle: string;
  noiseSpecLumaLegend: string;
  noiseSpecChromaLegend: string;
  noiseSpecBeforeLegend: string;
  noiseSpecBandLabels: Record<"hf" | "shf" | "mf" | "lf", string>;
  noiseSpecVerdicts: Record<"balanced" | "over_smooth" | "over_denoised" | "under_denoised" | "chroma_blotch" | "mottled_mf" | "banding", string>;
  noiseSpecPatternLabels: Record<"isotropic" | "horizontal" | "vertical" | "diagonal", string>;
  noiseSpecSubjLabel: string;
  noiseSpecZoneSmooth: string;
  noiseSpecZoneIdeal: string;
  noiseSpecZoneNoisy: string;
  noiseSpecScopeAuto: string;
  noiseSpecScopeRoi: string;
  noiseSpecScaleNative: string;
  noiseSpecScalePreview: (scale: string) => string;
  noiseSpecProbeBtn: string;
  noiseSpecProbingBtn: string;
  noiseSpecKpiHf: string;
  noiseSpecKpiMf: string;
  noiseSpecKpiHfMf: string;
  noiseSpecKpiCL: string;
  noiseSpecSelectivityOk: string;
  noiseSpecSelectivityWarn: string;
  noiseSpecBgDeltaLabel: string;
  noiseSpecDetailDeltaLabel: string;
  guideNoiseSpecTip: string;
}

const ZH: StudioStrings = {
  brandTitle: "Bifrost Studio",
  connConnected: "已连接",
  connDisconnected: "PixInsight 未连接",
  noOpenViewsOption: "暂无打开的视图",
  tabViewer: "检图",
  tabCompare: "对比选片",
  tabPlan: "计划",
  tabMetrics: "科学诊断",
  tabHistory: "历史",
  btnViews: "视图栏",
  btnViewsTitle: "展开或收起左侧视图栏",
  btnRefresh: "刷新",
  btnRefreshTitle: "从 PixInsight 刷新当前视图",
  btnExpand: "全屏",
  btnExitFull: "退出全屏",
  btnExpandTitle: "切换全屏模式",
  langToggleLabel: "EN",
  langToggleTitle: "Switch interface to English",

  sideOpenViews: "已打开视图",
  sideRoi: "局部选区 (ROI)",
  sideRoiHint: "点击“框选”或按住 Shift 拖拽选区",
  sideShortcuts: "快捷键",
  shortcutLine1: "滚轮 缩放 · 拖拽 平移",
  shortcutLine2: "空格 闪烁对比 · R 框选 ROI",
  shortcutLine3: "1 原大 · F 适应窗口 · Esc 清除选区",
  noOpenImagesSide: "PixInsight 中暂无打开的图像。",
  piNotRunningSide: "PixInsight 尚未启动或未连接。",
  compareBTitle: "设为对比图 B（滑块 / 闪烁对比）",

  stfAuto: "自动 STF",
  stfUnlinked: "分通道",
  stfAsIs: "原样",
  stfView: "视图 STF",
  stfGroupTitle: "屏幕拉伸模式 (STF)",
  cmpSingle: "单图",
  cmpSplit: "滑块对比",
  cmpBlink: "闪烁对比",
  cmpGroupTitle: "A/B 对比模式",
  btnPinB: "定格为 B",
  btnClearPin: "取消定格",
  btnPinBTitle: "将当前画面锁定在内存中作为对比图 B",
  btnLiveAB: "交互 A/B",
  btnLiveABTitle: "加载两张原图进入实时滑块/闪烁对比",
  btnZoomOutTitle: "缩小",
  btnZoomFit: "适应",
  btnZoomFitTitle: "适应窗口大小 (F)",
  btnZoom11: "1:1",
  btnZoom11Title: "1:1 原生像素视图 (1)",
  btnZoomInTitle: "放大",
  btnRoi: "框选",
  btnRoiTitle: "框选局部区域 ROI (R)",
  btnFullFrame: "返回全图",
  btnFullFrameTitle: "退出局部裁切，返回全图视野",
  btnSyncStf: "同步 PI STF",
  btnSyncStfTitle: "将当前 STF 模式应用到 PixInsight 桌面窗口",

  roiCrop: "1:1 裁切",
  roiPreview: "建 PI 预览",
  roiAttach: "附加到上下文",
  roiAsk: "问 AI 分析",
  roiClear: "清除",

  overlayWaiting: "等待 PixInsight 视图…",
  overlayWaitingSub: "请选择已打开的图像，或点击刷新。",
  overlayRefreshBtn: "刷新 PixInsight",
  overlayNoImageTitle: "PixInsight 中暂无打开的图像",
  overlayNoImageSub: "在 PixInsight 中打开 FITS/XISF 文件后点击刷新。",
  overlayDisconnectedTitle: "PixInsight 未连接",
  overlayDisconnectedSub: "请先启动 PixInsight 并开启 Bifrost 模块，然后点击刷新。",
  overlayRenderFailed: "渲染失败",

  busyRendering: (viewId) => `正在渲染 ${viewId}…`,
  busyRefreshing: "正在刷新视图列表…",
  busySeeking: (pos) => `正在跳转历史节点 #${pos}…`,
  busyCreatingPreview: "正在创建 PixInsight Preview…",
  busySyncingStf: "正在同步 PixInsight 窗口 STF…",

  toastClearedPin: "已取消对比图 B 定格",
  toastPinnedB: "已将当前画面定格为对比图 B",
  toastPreviewCreated: (viewId) => `已在 ${viewId} 创建 Preview`,
  toastPreviewFailed: (err) => `创建 Preview 失败: ${err}`,
  toastStfSynced: (mode) => `已同步 PI 窗口 STF (${mode})`,
  toastStfSyncFailed: (err) => `同步 STF 失败: ${err}`,
  toastAttachedRoi: (coords) => `已将 ROI ${coords} 附加到对话上下文`,
  toastAttachFailed: (err) => `附加上下文失败: ${err}`,
  toastSentRoi: "已将选区发送给 AI",
  toastSendFailed: (err) => `发送失败: ${err}`,
  toastSeekDone: (pos) => `历史已跳转至 #${pos}`,
  toastSeekFailed: (err) => `跳转失败: ${err}`,
  toastStarCore: (x, y) => `已定位 1:1 星核 (${x}, ${y})`,
  toastCompareBError: (err) => `对比图 B 加载失败: ${err}`,
  toastCancelled: "工具调用已取消",

  statusIdle: "空闲",
  statusCrop: "裁切",
  pinnedSuffix: "定格",

  btnRunDiagnostics: "运行原生诊断",
  metricsHint: "原生 C++20 PCL：65536 级直方图、5 区域 PSF、背景梯度、中性度与 WCS",
  metricsEmptyPrompt: "选择视图后点击“运行原生诊断”。",
  metricsSelectFirst: "请先选择一个打开的图像。",
  metricsMeasuring: (viewId) => `正在用原生 C++20 PCL 测量 ${viewId}…`,
  metricsClickPrompt: (viewId) => `点击“运行原生诊断”分析 ${viewId}。`,
  metricsNoData: "当前视图暂无可用的诊断数据。",
  metricsFailed: "测量失败",

  histTitle: "32-bit 分位分布",
  histSub: (rect) => `32-bit 浮点精确分位数 · 选区 ${rect}`,
  histLogX: "对数",
  histLinearX: "线性",
  histColCh: "通道",
  histColMedian: "中位数",
  histColZeroClip: "黑场截断",
  histColSat: "高光溢出",

  psfTitle: "PSF 与像场倾斜",
  psfSub: (type, fitted, total, fwhm, arcsec, ecc) =>
    `${type} · 已拟合 ${fitted}/${total} 颗星 · 全局 FWHM ${fwhm} px${arcsec} · 偏心率 e=${ecc}`,
  psfZoneTL: "左上角",
  psfZoneTR: "右上角",
  psfZoneCenter: "中心区",
  psfZoneBL: "左下角",
  psfZoneBR: "右下角",
  psfNoStars: "未检测到可用于径向轮廓分析的亮星。",
  psfRadialLabel: "最亮星点径向亮度轮廓（点击星点标签查看 1:1 星核）",
  psfStarTitle: (x, y) => `点击查看 (${x}, ${y}) 处 1:1 星核细节`,
  psfStarPeak: "峰值",

  gradTitle: (g) => `背景梯度热力图 (${g}×${g})`,
  gradSub: (spread, maxDev, plane) => `四角极差 ${spread}% · 最大偏差 ${maxDev}% · ${plane}`,
  gradPlaneSlope: (bx, by) => `拟合斜率 dX=${bx}, dY=${by}`,
  gradPlaneNA: "无法拟合平面",
  gradCellTitle: (i, j, med, delta) => `网格 (${i},${j}) 中位数=${med}（相对中心 ${delta}）`,

  neutTitle: (modeLabel) => `背景中性度（${modeLabel}）`,
  neutModeLinear: "线性阶段",
  neutModePost: "拉伸后",
  neutLinearHeadline: (spread, isNeutral) => `三通道偏差 ${spread}%（${isNeutral ? "中性良好" : "存在色偏"}）`,
  neutPostHeadline: (chroma, faint, bright) => `背景色度 ${chroma} · 暗弱信号 ${faint} · 明亮信号 ${bright}`,

  wcsTitle: "天体测量解析 (WCS)",
  wcsSolvedSub: "原生 PCL 天体测量解析解",
  wcsUnsolvedSub: "未解析图像",
  wcsNone: "该视图尚未附加 WCS 天体测量解析。",
  wcsScale: "像元分辨率",
  wcsFov: "视场角",
  wcsPa: "方位角 / 镜像",
  wcsFlipped: "(镜像)",
  wcsNormal: "(正常)",
  wcsRa: "中心赤经",
  wcsDec: "中心赤纬",
  wcsFrame: "坐标系",

  histUndo: "撤销一步",
  histRedo: "重做一步",
  histReload: "刷新历史",
  histEmpty: "选择视图以查看处理历史时间轴。",
  histSelectFirst: "请先选择一个打开的图像。",
  histLoading: (viewId) => `正在读取 ${viewId} 的处理历史…`,
  histNoneLoaded: "暂无历史记录。",
  histReadFailed: "读取历史失败",
  histInitial: "初始状态",
  histCurrent: "当前",
  histSeek: "跳转",
  histShowCode: "参数源码",
  histHideCode: "收起",
  histPosMeta: (viewId, pos, total) => `${viewId} · 当前节点 #${pos}${total !== undefined ? ` / ${total}` : ""}`,

  contextRoiText: (viewId, stf, coords, dims) =>
    `已在 PixInsight 视图 '${viewId}'（STF=${stf}）框选 ROI 区域：rect=${coords}（${dims} px）。`,
  askRoiText: (viewId, stf, coords, dims) =>
    `请帮我检查 PixInsight 视图 "${viewId}" 中框选的局部区域，像素坐标 rect=${coords}（尺寸 ${dims} px，当前 STF：${stf}）。`,

  planEmptyTitle: "暂无活跃的后期计划",
  planEmptySub: "可以让 AI 根据当前素材自动制定分阶段后期思路与 Todo 列表，或手动新建计划。",
  planCreateBtn: "新建空白计划",
  planAskAiCreateBtn: "让 AI 制定后期计划",
  planAskAiCreatePrompt: (viewId) => viewId
    ? `请先评估 PixInsight 当前视图 "${viewId}"，然后用 manage_plan 工具为它制定一份结构化的后期处理计划（包含整体思路与分阶段步骤），方便我们在 Bifrost Studio 里跟踪进度和逐项点评。`
    : "请先查看 PixInsight 中打开的素材，然后用 manage_plan 工具制定一份结构化的后期处理计划（包含整体思路与分阶段步骤）。",
  planAddStepBtn: "+ 添加步骤",
  planEditMetaBtn: "编辑思路",
  planSyncAiBtn: "同步给 AI",
  planReloadBtn: "刷新",
  planClearBtn: "清空",
  planClearConfirm: "确认清空当前后期计划及所有点评吗？",
  planStrategyTitle: "整体后期思路",
  planStrategyEmpty: "尚未填写整体思路，点击“编辑思路”补充目标风格与约束条件。",
  planProgressLabel: (done, total, pct) => `已完成 ${done}/${total}（${pct}%）`,
  planOpenCommentsBadge: (count) => `${count} 条待回应点评`,
  planRevBadge: (rev) => `v${rev}`,
  planCommentsTitle: "计划整体点评",
  planCommentPlaceholder: "对整个后期思路写点评、偏好或调整要求…",
  planStepCommentPlaceholder: "针对这一步写点评、修改建议或效果反馈…",
  planSaveCommentBtn: "保存点评",
  planCommentAndNotifyBtn: "点评并通知 AI",
  planCommentBtn: "点评",
  planRunStepBtn: "执行此步",
  planEditBtn: "编辑",
  planDeleteBtn: "删除",
  planMoveUpTitle: "上移一步",
  planMoveDownTitle: "下移一步",
  planResolveBtn: "标记已处理",
  planReopenBtn: "重新打开",
  planAuthorUser: "用户",
  planAuthorAgent: "Agent",
  planSaveBtn: "保存",
  planCancelBtn: "取消",
  planFieldTitle: "标题",
  planFieldTarget: "目标天体 / 素材",
  planFieldStrategy: "整体后期思路与审美约束",
  planFieldPhase: "阶段",
  planFieldStatus: "状态",
  planFieldProcess: "建议工具 / 进程",
  planFieldView: "关联视图 ID",
  planFieldRationale: "这一步的思路与目的",
  planFieldNotes: "执行记录 / 关键参数 / 备注",
  planStepTitlePlaceholder: "例如：压制暗尘边缘局部品红杂斑",
  planNoSteps: "暂无步骤，点击“+ 添加步骤”添加后期任务。",
  planPhaseLabels: {
    linear: "线性阶段",
    stretch: "拉伸去星",
    nebula: "星云调色",
    stars: "星点融合",
    polish: "精修收尾",
    custom: "自定义",
  },
  planStatusLabels: {
    pending: "待办",
    in_progress: "进行中",
    done: "已完成",
    skipped: "已跳过",
    blocked: "阻塞",
  },
  planToastSaved: "后期计划已保存",
  planToastSynced: "已将最新后期计划与点评同步给 AI",
  planToastCommentSaved: "点评已保存",
  planToastCommentSent: "点评已保存并通知 AI",
  planToastStepSent: "已通知 AI 执行该步骤",
  planToastCleared: "已清空后期计划",
  planToastFailed: (err) => `计划操作失败: ${err}`,
  planRunStepPrompt: (index, title, phase, rationale, processHint, viewId) =>
    `请按当前后期计划执行第 #${index} 步「${title}」（阶段：${phase}${processHint ? `，建议进程：${processHint}` : ""}${viewId ? `，目标视图：${viewId}` : ""}）${rationale ? `。思路：${rationale}` : ""}。执行前后请同步更新 manage_plan 状态。`,
  planCommentNotifyPrompt: (planTitle, commentText, stepTitle) => stepTitle
    ? `我在后期计划「${planTitle}」的步骤「${stepTitle}」下添加了一条点评：「${commentText}」。请结合这条点评调整计划或给出处理方案，并用 manage_plan 更新状态。`
    : `我在后期计划「${planTitle}」下添加了一条整体点评：「${commentText}」。请结合这条点评调整后期计划或回应，并用 manage_plan 更新。`,
  planSyncContextSummary: (title, done, total, unresolved) =>
    `当前 Bifrost 后期计划「${title}」（进度 ${done}/${total}，待回应点评 ${unresolved} 条）。请调用 manage_plan(action="get") 获取最新步骤与点评详情。`,

  cmpEmptyTitle: "暂无对比选片方案",
  cmpEmptySub: "Agent 可以直接调用 open_studio(candidates=[...]) 把多套候选版本推送到这里供你同屏对比和点选，也可以直接用当前 PixInsight 打开的多张图一键建对比。",
  cmpBuildFromOpenBtn: (count) => `对比当前打开的 ${count} 张视图`,
  cmpAskAiCompareBtn: "让 AI 推送多版本对比",
  cmpAskAiComparePrompt: "请把当前 PixInsight 里需要比较的候选视图通过 open_studio(tab=\"compare\", candidates=[...]) 推送到 Bifrost Studio 的对比选片页，方便我直观对比和选择。",
  cmpUseCropBtn: "局部裁切",
  cmpUseFullBtn: "全图视角",
  cmpOpenSplitBtn: "A/B 滑块细比",
  cmpRerenderBtn: "重新渲染",
  cmpLoadingThumb: "渲染预览中…",
  cmpMissingView: "该视图在 PixInsight 中未打开",
  cmpSelectBtn: "选择",
  cmpSelectedBtn: "✓ 已选",
  cmpInspectBtn: "在检图页 1:1 细看",
  cmpSetATitle: "设为滑块/闪烁对比图 A",
  cmpSetBTitle: "设为滑块/闪烁对比图 B",
  cmpSelectedReadout: (letter, label, viewId) => `已选方案 ${letter}：${label} (${viewId})`,
  cmpNoneSelectedReadout: "点击任意卡片选择方案",
  cmpNotePlaceholder: "微调备注（可选）…",
  cmpConfirmSendBtn: "确认选择并发送给 AI",
  cmpAttachChoiceBtn: "附加",
  cmpRejectBtn: "重调",
  cmpToastChoiceSent: (label) => `已发送选择「${label}」给 AI`,
  cmpToastChoiceAttached: (label) => `已将「${label}」附加到对话上下文`,
  cmpToastRejectSent: "已将退回重调意见发送给 AI",
  cmpConfirmMessage: (title, letter, label, viewId, note) =>
    `在「${title}」对比中，我选择方案 ${letter}「${label}」（视图 ID：\`${viewId}\`）。${note ? `补充意见：${note}` : "请基于该方案继续下一步处理。"}`,
  cmpAttachContext: (title, letter, label, viewId, note) =>
    `用户在 Bifrost Studio「${title}」中选择了方案 ${letter}「${label}」(viewId=${viewId})${note ? `，备注：${note}` : ""}。`,
  cmpRejectMessage: (title, note) =>
    `在「${title}」对比中，这几个候选版本我都还不太满意。${note ? `具体原因与调整方向：${note}` : "请调整思路再出一版候选对比。"}`,
  cmpSyncHint: "多图同比例同步视口：滚轮同步缩放 · 拖拽同步平移 · 双击切换 1:1 · 放大后自动拉取 PixInsight 原生 1:1 像素",
  cmpCrosshairBtn: "同步准星",
  cmpCrosshairTitle: "在全部候选图的同一坐标位置显示十字准星",
  cmpFetchHiResBtn: "拉取 1:1",
  cmpFetchHiResTitle: "立即对当前视野向 PixInsight 拉取原生无损 1:1 裁切像素",
  cmpHiResBusy: "1:1 加载中…",
  cmpHiResReady: "原生 1:1",
  cmpNoneSelectedShort: "未选方案",
  cmpInfoBtn: "说明",
  cmpInfoTitle: "显示/隐藏各候选版本的文字说明",

  modeSingle: "单图",
  modeSplit: "滑块",
  modeBlink: "闪烁",
  modeGrid: "多图",
  drawerViews: "视图",
  drawerPlan: "计划",
  drawerMetrics: "诊断",
  drawerHistory: "历史",
  drawerCloseTitle: "收起右侧面板",
  dockPlaceholderView: (viewId) => viewId ? `对 ${viewId} 提意见或下指令，回车发给 AI…` : "输入后期需求或指令，回车发给 AI…",
  dockPlaceholderRoi: "针对框选 ROI 提问或提微调要求（留空则直接请 AI 诊断）…",
  dockPlaceholderGrid: "补充微调意见（可选），回车确认发送所选方案…",
  dockSendBtn: "发给 AI",
  dockConfirmPickBtn: "确认选择并发送给 AI",
  dockAttachBtn: "附加",
  dockToastSent: "已发送给 AI",
  dockViewPrompt: (viewId, stf, userNote) =>
    `关于 PixInsight 视图 "${viewId}"（当前 STF：${stf}）：${userNote}`,
  dockRoiPromptWithNote: (viewId, stf, coords, dims, userNote) =>
    `关于 PixInsight 视图 "${viewId}" 框选区域 rect=${coords}（${dims} px，STF：${stf}）：${userNote}`,
  viewsCompareSelectedBtn: "多图同步对比",
  menuMoreTitle: "更多视图操作",
  dockAttachToChatBtn: "添加到上下文",
  dockUsePickBtn: "设为主图继续修",
  dockSendRoiBtn: "发送坐标",

  inspectRgb: "RGB",
  inspectR: "R 通道",
  inspectG: "G 通道",
  inspectB: "B 通道",
  inspectL: "L* 亮度",
  inspectClip: "过曝预警",
  inspectSelectTitle: "切换色彩通道视图 (RGB / R / G / B / L*)",
  btnBefore: "改前",
  btnBeforeTitle: "按住空格瞬时闪看改前，点击切换中线滑块对比",
  btnBackToDarkroom: "← 返回暗房",
  drawerVersions: "历史",
  densityGuided: "引导解读",
  densityPro: "精简量化",
  densityToggleTitle: "在「引导解读（含原理解释）」与「精简量化（高密度纯数值）」间切换",
  annotationsToggleLabel: (count, visible) => visible ? `标注 ${count}` : `显示标注 (${count})`,
  annotationsHideBtn: "隐藏标注 (A)",
  annotationsShowBtn: "显示标注 (A)",
  annotationFocusBtn: "聚焦局部",
  annotationEmptyNote: "点击画布上的编号标注查看解说。",
  clipStatusHigh: (pct) => `高光 ${pct}%`,
  clipStatusShadow: (pct) => `暗部 ${pct}%`,
  clipStatusTitle: "开关高光过曝/暗部欠曝预警叠层 (快捷键 J · 红=过曝 蓝=死黑)",
  roiLocalDiagBtn: "局部诊断",
  roiLiveTitle: "ROI 实时局部直方图",
  roiLiveSub: (coords, dims) => `选区 ${coords} · ${dims} px（即时预览估算）`,
  roiMeasure32Btn: "PI 32-bit 精确测量此选区",
  roiMeasure32Busy: "正在测量 32-bit 选区…",
  roiMeanLabel: "均值",
  roiStdLabel: "离散度 σ",
  healthGood: "良好",
  healthWarn: "留意",
  healthBad: "偏高",
  guideHistTip: "看黑场截断与高光溢出：正常修片尽量保持两头截断接近 0%，保留星核颜色与暗尘细节。",
  guidePsfTip: "FWHM 越小星点越锐；偏心率 e < 0.42 肉眼基本正圆，若四角明显大于中心说明像场倾斜或平场距偏差。",
  guideGradTip: "四角与中心背景差越小说明去梯度越干净；有单向斜坡时建议先做渐变背景消除再拉伸。",
  guideNeutTip: "线性阶段理想背景 R/G/B 偏差 < 1%；若单通道明显偏高会造成底色偏绿或偏红。",
  guideRoiTip: "框选纯背景可看局部底噪 σ，框选亮脊/星核可检查是否拉爆；点上方按钮可调用 PI 32-bit 原生精度复核。",
  planFieldVerifyTip: "肉眼验收要点（教学提示）",
  planFieldTargetMetrics: "量化参考目标",
  planFieldBeforeView: "对照视图 B ID（可选）",
  planVerifyLabel: "验收要点",
  planTargetLabel: "量化目标",
  planCompareBeforeBtn: "A/B 对比",
  versionsHistoryTitle: "当前视图历史",
  versionsBranchesTitle: "工作区视图",
  versionsSetBeforeBtn: "设为 B",
  versionsBeforeActive: "对照 B",
  versionsCompareCheckedBtn: (count) => `多图对比 (${count})`,
  versionsPinCurrentBtn: "定格 A 为快照",
  versionsOpenCompareBtn: "进入多图对比",
  cmpSetPrimaryBtn: "设为主图 A",
  toastAutoBeforeReady: "已自动留存上一帧快照 — 切到 A/B 或按住空格可随时对比",
  toastSetPrimary: (label) => `已将「${label}」设为主图 A`,
  toastRoiMeasured: "已完成选区 32-bit 原生精确测量",
  autoBeforeLabel: "上一帧",
  menuDensityTitle: "视图模式",
  menuDensityGuidedShort: "引导",
  menuDensityProShort: "量化",
  menuSyncStfShort: "同步 STF 到 PI",
  menuLangTitle: "语言",
  menuLangValue: "中文",
  menuAnnotationsHideShort: "隐藏标注",
  menuAnnotationsShowShort: "显示标注",

  groupWorkingViews: (host) => `工作视图 · ${host}`,
  groupMasksTemp: "蒙版与临时",
  groupExternalMedia: "参考与外部图",
  mediaKindLabels: { reference: "参考", temp: "临时", diagram: "示意" },
  mediaImportBtn: "+ 导入本地参考 / 临时图…",
  mediaImportShortBtn: "+ 导入参考图",
  mediaToastAdded: (label) => `已导入「${label}」至参考与外部图`,
  mediaSetRefBtn: "设为对照",
  mediaRefActive: "对照中",
  mediaBadgeMask: "蒙版",
  mediaBadgeHidden: "隐藏",
  mediaExternalMetricsNote: "当前为外部参考/临时图：支持单通道、过曝预警、像素探针与 ROI 实时直方图；原生 32-bit 诊断仅针对宿主工程视图。",
  mediaRemoveTitle: "移除此参考/临时图",
  menuSyncStfHost: (host) => `同步 STF 到 ${host}`,
  roiPreviewShort: "建 Preview",
  roiMeasure32Host: (host) => `${host} 32-bit 精确测量选区`,
  hostDisconnectedTitle: (host) => `${host} 未连接`,
  hostDisconnectedSub: (host) => `请先启动 ${host} 并开启 Bifrost 桥接，或直接导入本地参考图审片。`,
  hostNoImageTitle: (host) => `${host} 中暂无打开的图像`,
  hostNoImageSub: (host) => `在 ${host} 中打开图像后点击刷新，或直接拖入本地参考图。`,
  hostRefreshBtn: (host) => `刷新 ${host}`,
  hostRefreshTitle: (host) => `从 ${host} 刷新视图`,
  hostConnDisconnected: (host) => `${host} 未连接`,
  hostNoOpenImagesSide: (host) => `${host} 中暂无打开的图像。`,
  hostNotRunningSide: (host) => `${host} 尚未启动或未连接。`,
  dropMediaHint: "松手将图片导入暗房（参考 / 临时图）",
  stfExternalLabel: "显示图",

  diagStageColor: "调色影调",
  diagStageLinear: "线性体检",
  diagStageStars: "星点光学",
  diagRunShortBtn: "32-bit 测算",
  diagNeedRunStage: (stageLabel) => `点击右上角「32-bit 测算」运行当前视图的${stageLabel}原生高精度数据。`,
  wcsCompactNone: "未解析 (无 WCS)",
  pdfTitle: "示波器 · 影调",
  scopeHistLabel: "直方图",
  scopeWaveLabel: "波形",
  scopeParadeLabel: "分量",
  pdfLogY: "对数",
  pdfLinY: "线性",
  toneBlackLabel: "黑场",
  toneDustLabel: "暗尘",
  toneMidLabel: "中调",
  toneHighLabel: "高光",
  toneBlackPtLabel: "黑位 p01",
  toneGrayLiftBadge: "黑位偏高 · 易发灰",
  toneShadowClipBadge: "暗部裁切",
  toneBalancedBadge: "影调健康",
  guideToneTip: "直方图左侧留白过大（p01 > 0.14）会让画面发灰；紧贴左墙且黑场截断升高则会压死暗尘，尽量让黑位落在 0.03–0.10。",
  colorHealthTitle: "矢量示波器 · 色彩",
  satMedLabel: "饱和中位",
  satP95Label: "饱和 p95",
  overSatLabel: "过饱和结块",
  darkNoiseLabel: "暗部彩噪",
  darkCastPrefix: "暗部色偏",
  darkCastLabels: {
    neutral: "中性良好",
    red: "偏红 (R 偏高)",
    green: "偏绿 (G 偏高)",
    blue: "偏蓝 (B 偏高)",
    magenta: "偏品红 (G 偏低)",
    cyan: "偏青 (R 偏低)",
    yellow: "偏黄 (B 偏低)",
  },
  guideColorTip: "过饱和结块（S > 85%）偏高容易让亮区色彩发实僵硬；暗部彩噪或偏品红/偏绿会让暗尘显脏，可用局部色相或轻度 SCNR 收敛。",
  deltaTitle: (beforeLabel) => `对照 B (${beforeLabel}) → 当前 A`,
  deltaBlackPt: "黑位 p01",
  deltaHighClip: "高光溢出",
  deltaSatMed: "饱和中位",
  deltaDarkChroma: "暗部彩噪",
  noiseTitle: "分通道真实噪声 σ 与信噪比 (MRS)",
  noiseSub: (method) => `32-bit 浮点多尺度支撑噪声 (${method}) · 用于定降噪力度与补拍通道`,
  noiseWeakestCallout: (ch, ratio) => `${ch} 通道噪声最高（约 ${ratio}× 最干净通道），降噪或延长曝光建议优先照顾此通道。`,
  guideNoiseTip: "MRS 噪声只估测真实底噪而不被星云信号干扰。对比降噪前后 σ 可验证降噪效率；各通道 σ 差异大时，最弱通道最值得补拍。",
  starSatRatioLabel: "饱和星核",
  starRadialFoldTitle: (count) => `展开最亮 ${count} 颗星径向轮廓与 1:1 定位`,

  tiltLabel: "像场倾斜",
  tiltNone: "几乎无倾斜",
  tiltMild: "轻微倾斜",
  tiltSevere: "明显倾斜",
  offAxisLabel: "像场边角差",
  tiltDirLabel: "偏向",
  tiltDirBalanced: "均匀",
  tiltDirTop: "上方",
  tiltDirBottom: "下方",
  tiltDirLeft: "左侧",
  tiltDirRight: "右侧",
  tiltCornerClickHint: "点击图上任意角或中心，可直接跳到主画布 1:1 细看该区域星点",
  aberrationBtn: "3×3 像差检查",
  aberrationShortBtn: "3×3",
  aberrationBtnTitle: "3×3 原生 1:1 像差九宫格检查 (G)",
  aberrationRefreshTitle: "强制从宿主重新裁切 9 宫格（绕过缓存）",
  aberrationTitle: (viewName) => `3×3 像差检查 (1:1) · ${viewName}`,
  aberrationLoading: "正在并行裁切 9 宫格 1:1 星点…",
  aberrationTileLabels: ["左上", "上中", "右上", "左中", "中心", "右中", "左下", "下中", "右下"],
  aberrationBlinkHint: "按住空格键或点击按钮，同步闪看对照 B 的 9 宫格",
  toastZoneCrop: (label) => `已定位 1:1 ${label}星点区域`,

  starAuditTitle: "星点后期体检",
  starAuditSub: (count, precision) => `已审计 ${count} 颗独立星点 · ${precision}`,
  starAuditPrec32: "32-bit 原生",
  starAuditPrecLive: "实时像素",
  starAuditEmpty: "当前画面未检测到足够清晰的独立星点（可能已去星或背景过暗）。",
  starAuditDeltaTitle: (beforeLabel) => `星点对照 B (${beforeLabel}) → 当前 A`,
  starDefectClip: "星核过曝平顶",
  starDefectBleached: (pct) => `核失色 ${pct}%`,
  starDefectDarkRing: "黑圈 / 暗环",
  starDefectDarkDepth: (depth) => `最深 -${depth}`,
  starDefectFringe: "彩色色圈",
  starDefectBlotch: "杂色 / 色块",
  starDefectHardEdge: "贴片硬边",
  starDefectNonPlanck: (magPct, grnPct) => `品红星 ${magPct}% · 绿星 ${grnPct}%`,
  starFringeLabels: {
    none: "无明显色偏",
    purple: "主偏紫圈",
    magenta: "主偏品红圈",
    green: "主偏绿圈",
    cyan: "主偏青圈",
    blue: "主偏蓝晕",
    red: "主偏红晕",
    amber: "主偏暖黄晕",
  },
  starKindLabels: {
    dark_ring: "黑圈最深",
    color_fringe: "色圈最重",
    chroma_blotch: "杂色色块",
    clipped_core: "过曝平顶",
    hard_edge: "边缘硬切",
    healthy: "健康参考星",
  },
  starPlanckTitle: "恒星黑体色域分布（蓝–白–黄–红正常 · 阴影区为品红/绿禁区）",
  starPlanckNormal: "黑体正常",
  starPlanckForbidden: "品红/绿杂色",
  starGalleryTitle: "问题星点证物墙（×4 像素放大 + RGB 径向剖面 · 点击跳 1:1）",
  starRadialBgLegend: "虚线 = 局域背景",
  guideStarAuditTip: "曲线顶部削平 = 拉伸拉爆星核；曲线跌破背景虚线 = 反卷积/抠星黑圈；单条 R/G/B 线鼓在外面 = 彩色色圈；散点掉进品红/绿阴影区说明窄带星色或 SCNR 没收干净。",

  stageSingle: "单图",
  stageAb: "A/B",
  stageGrid: "多图",
  stageAberration: "3×3",
  stageSingleTitle: "单图暗房细看（按住空格可快闪对照 B）",
  stageAbTitle: "A / B 卷帘分屏与闪烁对比（左 B · 右 A）",
  stageGridTitle: "多图同比例同步缩放网格对比",
  stageAberrationTitle: "3×3 原生 1:1 星点像差检查 (G)",
  badgeActiveA: "当前 A",
  badgeRefB: "对照 B",
  badgeBlinkB: "闪看 B",
  selectBPlaceholder: "选择对照 B…",
  swapABTitle: "互换当前 A 与对照 B",
  groupSnapshots: "快照与历史帧",
  pinSnapshotAction: "定格当前 A 为对照快照",
  clearBAction: "取消对照 B",
  importAsBAction: "+ 导入外部图作为对照 B…",
  toastNeedSecondView: "当前仅有一张图：请在 B 下拉中导入参考图，或先定格快照后再对比",
  toastSwappedAB: "已互换 A / B 视图",
  abBlinkBtn: (bName) => `闪看 B · ${bName}`,
  abBlinkActiveBtn: (bName) => `正看 B · ${bName}`,
  abViewingStatus: (slot, name) => `${slot === "A" ? "当前 A" : "对照 B"} · ${name}`,
  rowActiveABadge: "当前 A",
  leftDrawerTitle: "视图与素材",
  leftDrawerToggleTitle: "展开 / 收起左侧视图切图抽屉 ([ / ] 快速切图)",
  leftDrawerShortcutHint: "单击切主图 A · 点 B 设对照 · [ / ] 快速翻图",
  engineSwitchTitle: "切换图像处理引擎 (PixInsight / Siril)",
  busySwitchingEngine: (name) => `正在切换至 ${name}…`,
  toastEngineSwitched: (name) => `已切换到 ${name}`,
  toastEngineSwitchFailed: (err) => `切换引擎失败：${err}`,
  busyCapturingRoi: "正在截取选区截图…",
  toastAttachedRoiWithImage: (coords) => `已将选区 ${coords} 与截图添加到上下文`,
  roiContextPillLabel: (name, dims) => `选区 · ${name} (${dims})`,
  roiImagePillTitle: (name, dims) => `截图 · ${name} (${dims})`,
  planContextPillLabel: (title) => `计划 · ${title}`,
  cmpContextPillLabel: (letter, label) => `方案 ${letter} · ${label}`,
  chartExpandTitle: "弹窗放大查看图表（或双击图表）",
  chartModalCloseTitle: "关闭大图弹窗 (Esc)",
  chartHoverIntensity: "亮度",
  chartHoverTone: "影调区",
  chartHoverCdfPct: "累积占比",
  chartHoverHueShare: "占比",
  chartHoverRadius: "半径",
  chartHoverDeltaBg: "相对背景",
  chartHoverClickJump: "点击画布 1:1 定位",
  chartHueSectorNames: ["红", "橙", "黄", "黄绿", "绿", "蓝绿", "青", "蔚蓝", "蓝", "紫蓝", "品红", "玫红"],
  noiseSpecTitle: "多尺度噪声谱",
  noiseSpecLumaLegend: "黑白 L*",
  noiseSpecChromaLegend: "彩噪 C",
  noiseSpecBeforeLegend: "对照 B",
  noiseSpecBandLabels: { hf: "高频", shf: "次高频", mf: "中频", lf: "低频" },
  noiseSpecVerdicts: {
    balanced: "自然颗粒",
    over_smooth: "极度平滑·近零噪",
    over_denoised: "高频塌陷·塑料感",
    under_denoised: "明显偏噪",
    chroma_blotch: "暗部彩斑",
    mottled_mf: "中频橘皮纹",
    banding: "条带/拖尾纹",
  },
  noiseSpecPatternLabels: {
    isotropic: "颗粒均匀",
    horizontal: "横条带",
    vertical: "竖条带",
    diagonal: "斜向拖尾",
  },
  noiseSpecSubjLabel: "主观噪感",
  noiseSpecZoneSmooth: "极度平滑",
  noiseSpecZoneIdeal: "自然甜区",
  noiseSpecZoneNoisy: "偏噪/脏斑",
  noiseSpecScopeAuto: "自动暗空",
  noiseSpecScopeRoi: "ROI 选区",
  noiseSpecScaleNative: "原生 1:1",
  noiseSpecScalePreview: (s) => `${s}× 缩图`,
  noiseSpecProbeBtn: "1:1 精测",
  noiseSpecProbingBtn: "采样中…",
  noiseSpecKpiHf: "高频 L*",
  noiseSpecKpiMf: "中频 L*",
  noiseSpecKpiHfMf: "高/中频比",
  noiseSpecKpiCL: "中低彩明比",
  noiseSpecSelectivityOk: "亮区细节保护良好",
  noiseSpecSelectivityWarn: "亮区细节同步流失",
  noiseSpecBgDeltaLabel: "背景高频",
  noiseSpecDetailDeltaLabel: "亮区细节",
  guideNoiseSpecTip: "在 CIE L*a*b* 空间先自动寻暗空并剥离星点，再直接输出 4 个尺度的真实视觉 ΔE 振幅（1 ΔE ≈ 人眼刚可察觉阈值），无低频虚高。0–14 为近零颗粒极度平滑；15–45 为自然胶片甜区；高频塌陷且低于中频易显塑料橘皮；框选暗空 ROI 或点「1:1 精测」可获原生像素精度。",
};

const EN: StudioStrings = {
  brandTitle: "Bifrost Studio",
  connConnected: "Connected",
  connDisconnected: "PixInsight not connected",
  noOpenViewsOption: "No open views",
  tabViewer: "Inspector",
  tabCompare: "Compare",
  tabPlan: "Plan",
  tabMetrics: "Metrics",
  tabHistory: "History",
  btnViews: "Views",
  btnViewsTitle: "Toggle workspace rail",
  btnRefresh: "Refresh",
  btnRefreshTitle: "Refresh from PixInsight",
  btnExpand: "Expand",
  btnExitFull: "Exit Full",
  btnExpandTitle: "Toggle fullscreen",
  langToggleLabel: "中文",
  langToggleTitle: "切换界面为简体中文",

  sideOpenViews: "Open Views",
  sideRoi: "Region of Interest",
  sideRoiHint: "Drag with ROI or Shift+Drag",
  sideShortcuts: "Shortcuts",
  shortcutLine1: "Wheel Zoom · Drag Pan",
  shortcutLine2: "Space Blink A/B · R ROI box",
  shortcutLine3: "1 1:1 · F Fit · Esc Clear ROI",
  noOpenImagesSide: "No images open in PixInsight.",
  piNotRunningSide: "PixInsight not running.",
  compareBTitle: "Compare as B (Split / Blink)",

  stfAuto: "Auto",
  stfUnlinked: "Unlinked",
  stfAsIs: "As-Is",
  stfView: "View",
  stfGroupTitle: "Stretch Transfer Function",
  cmpSingle: "Single",
  cmpSplit: "Split",
  cmpBlink: "Blink",
  cmpGroupTitle: "Comparison mode",
  btnPinB: "Pin B",
  btnClearPin: "Clear Pin",
  btnPinBTitle: "Pin current frame as Compare B",
  btnLiveAB: "Live A/B",
  btnLiveABTitle: "Load individual views into interactive Split/Blink",
  btnZoomOutTitle: "Zoom out",
  btnZoomFit: "Fit",
  btnZoomFitTitle: "Fit to viewport (F)",
  btnZoom11: "1:1",
  btnZoom11Title: "1:1 native pixels (1)",
  btnZoomInTitle: "Zoom in",
  btnRoi: "ROI",
  btnRoiTitle: "Draw ROI box (R)",
  btnFullFrame: "Full Frame",
  btnFullFrameTitle: "Return to full image",
  btnSyncStf: "Sync PI STF",
  btnSyncStfTitle: "Apply this STF mode to PixInsight GUI window",

  roiCrop: "1:1 Crop",
  roiPreview: "PI Preview",
  roiAttach: "Attach ROI",
  roiAsk: "Ask AI",
  roiClear: "Clear",

  overlayWaiting: "Waiting for PixInsight view…",
  overlayWaitingSub: "Select an open image or click Refresh.",
  overlayRefreshBtn: "Refresh PixInsight",
  overlayNoImageTitle: "No open images in PixInsight",
  overlayNoImageSub: "Open a FITS/XISF file in PixInsight, then click Refresh.",
  overlayDisconnectedTitle: "PixInsight is not connected",
  overlayDisconnectedSub: "Launch PixInsight with Bifrost enabled, then click Refresh.",
  overlayRenderFailed: "Render failed",

  busyRendering: (viewId) => `Rendering ${viewId}…`,
  busyRefreshing: "Refreshing views…",
  busySeeking: (pos) => `Seeking history #${pos}…`,
  busyCreatingPreview: "Creating PixInsight Preview…",
  busySyncingStf: "Syncing PixInsight GUI STF…",

  toastClearedPin: "Cleared pinned Compare B",
  toastPinnedB: "Pinned current frame as Compare B",
  toastPreviewCreated: (viewId) => `Created Preview on ${viewId}`,
  toastPreviewFailed: (err) => `Preview failed: ${err}`,
  toastStfSynced: (mode) => `Updated PI GUI STF (${mode})`,
  toastStfSyncFailed: (err) => `STF sync failed: ${err}`,
  toastAttachedRoi: (coords) => `Attached ROI ${coords} to AI context`,
  toastAttachFailed: (err) => `Attach failed: ${err}`,
  toastSentRoi: "Sent ROI to chat",
  toastSendFailed: (err) => `Send failed: ${err}`,
  toastSeekDone: (pos) => `History moved to #${pos}`,
  toastSeekFailed: (err) => `Seek failed: ${err}`,
  toastStarCore: (x, y) => `1:1 star core at (${x}, ${y})`,
  toastCompareBError: (err) => `Compare B error: ${err}`,
  toastCancelled: "Tool call cancelled",

  statusIdle: "Idle",
  statusCrop: "crop",
  pinnedSuffix: "pinned",

  btnRunDiagnostics: "Run Native Diagnostics",
  metricsHint: "Native C++20 PCL histogram, 5-zone PSF, gradient, neutrality & WCS",
  metricsEmptyPrompt: "Select a view and click Run Native Diagnostics.",
  metricsSelectFirst: "Select an open image first.",
  metricsMeasuring: (viewId) => `Measuring ${viewId} with native C++20 PCL…`,
  metricsClickPrompt: (viewId) => `Click Run Native Diagnostics to inspect ${viewId}.`,
  metricsNoData: "No diagnostic metrics available for this view.",
  metricsFailed: "Measurement failed",

  histTitle: "32-bit Quantile CDF",
  histSub: (rect) => `Exact float quantiles · ROI ${rect}`,
  histLogX: "Log",
  histLinearX: "Lin",
  histColCh: "Ch",
  histColMedian: "Median",
  histColZeroClip: "0-Clip",
  histColSat: "Sat",

  psfTitle: "PSF & Sensor Tilt",
  psfSub: (type, fitted, total, fwhm, arcsec, ecc) =>
    `${type} · ${fitted}/${total} stars fitted · global FWHM ${fwhm} px${arcsec} · e=${ecc}`,
  psfZoneTL: "Top-Left",
  psfZoneTR: "Top-Right",
  psfZoneCenter: "Center",
  psfZoneBL: "Bottom-Left",
  psfZoneBR: "Bottom-Right",
  psfNoStars: "No bright-star radial profiles detected.",
  psfRadialLabel: "Brightest Star Radial Profiles (click a star to inspect 1:1 crop)",
  psfStarTitle: (x, y) => `Inspect 1:1 star core at (${x}, ${y})`,
  psfStarPeak: "peak",

  gradTitle: (g) => `Background Gradient (${g}×${g})`,
  gradSub: (spread, maxDev, plane) => `Corner spread ${spread}% · max dev ${maxDev}% · ${plane}`,
  gradPlaneSlope: (bx, by) => `slope dX=${bx}, dY=${by}`,
  gradPlaneNA: "plane fit unavailable",
  gradCellTitle: (i, j, med, delta) => `Cell (${i},${j}) median=${med} (${delta} vs center)`,

  neutTitle: (modeLabel) => `Background Neutrality (${modeLabel})`,
  neutModeLinear: "Linear",
  neutModePost: "Post-Stretch",
  neutLinearHeadline: (spread, isNeutral) => `Spread ${spread}% (${isNeutral ? "neutral" : "cast"})`,
  neutPostHeadline: (chroma, faint, bright) => `bgChroma ${chroma} · faint ${faint} · bright ${bright}`,

  wcsTitle: "Astrometry (WCS)",
  wcsSolvedSub: "Native PCL astrometric solution",
  wcsUnsolvedSub: "Unsolved frame",
  wcsNone: "No astrometric WCS solution attached to this view.",
  wcsScale: "Scale",
  wcsFov: "FOV",
  wcsPa: "PA / Parity",
  wcsFlipped: "(flipped)",
  wcsNormal: "(normal)",
  wcsRa: "Center RA",
  wcsDec: "Center Dec",
  wcsFrame: "Frame",

  histUndo: "Step Back",
  histRedo: "Step Forward",
  histReload: "Reload History",
  histEmpty: "Select a view to inspect processing history.",
  histSelectFirst: "Select an open image first.",
  histLoading: (viewId) => `Loading history for ${viewId}…`,
  histNoneLoaded: "No history loaded.",
  histReadFailed: "Failed to read history",
  histInitial: "Initial State",
  histCurrent: "Current",
  histSeek: "Seek",
  histShowCode: "Code",
  histHideCode: "Hide",
  histPosMeta: (viewId, pos, total) => `${viewId} · pos ${pos}${total !== undefined ? ` / ${total}` : ""}`,

  contextRoiText: (viewId, stf, coords, dims) =>
    `Selected PixInsight ROI on view '${viewId}' (stf=${stf}): rect=${coords} (${dims} px).`,
  askRoiText: (viewId, stf, coords, dims) =>
    `Please inspect the selected ROI on PixInsight view "${viewId}" at pixel coordinates rect=${coords} (${dims} px, current STF: ${stf}).`,

  planEmptyTitle: "No active processing plan",
  planEmptySub: "Ask the AI to inspect your PixInsight data and build a phased roadmap, or create a blank plan manually.",
  planCreateBtn: "New Blank Plan",
  planAskAiCreateBtn: "Ask AI to Draft Plan",
  planAskAiCreatePrompt: (viewId) => viewId
    ? `Please inspect PixInsight view "${viewId}" and create a structured processing plan using manage_plan (with overall strategy and phased steps) so we can track progress and add review comments in Bifrost Studio.`
    : "Please inspect the open PixInsight images and create a structured processing plan using manage_plan (with overall strategy and phased steps).",
  planAddStepBtn: "+ Add Step",
  planEditMetaBtn: "Edit Strategy",
  planSyncAiBtn: "Sync to AI",
  planReloadBtn: "Reload",
  planClearBtn: "Clear",
  planClearConfirm: "Clear the active processing plan and all review comments?",
  planStrategyTitle: "Processing Strategy",
  planStrategyEmpty: "No overall strategy yet. Click Edit Strategy to document goals and aesthetic constraints.",
  planProgressLabel: (done, total, pct) => `${done}/${total} done (${pct}%)`,
  planOpenCommentsBadge: (count) => `${count} open review${count === 1 ? "" : "s"}`,
  planRevBadge: (rev) => `v${rev}`,
  planCommentsTitle: "Plan Review Comments",
  planCommentPlaceholder: "Add feedback, palette preferences, or adjustment notes for this plan…",
  planStepCommentPlaceholder: "Add review comment or critique for this step…",
  planSaveCommentBtn: "Save Comment",
  planCommentAndNotifyBtn: "Comment & Notify AI",
  planCommentBtn: "Comment",
  planRunStepBtn: "Run Step",
  planEditBtn: "Edit",
  planDeleteBtn: "Delete",
  planMoveUpTitle: "Move up",
  planMoveDownTitle: "Move down",
  planResolveBtn: "Resolve",
  planReopenBtn: "Reopen",
  planAuthorUser: "User",
  planAuthorAgent: "Agent",
  planSaveBtn: "Save",
  planCancelBtn: "Cancel",
  planFieldTitle: "Title",
  planFieldTarget: "Target / Dataset",
  planFieldStrategy: "Overall Strategy & Constraints",
  planFieldPhase: "Phase",
  planFieldStatus: "Status",
  planFieldProcess: "Process / Script Hint",
  planFieldView: "Linked View ID",
  planFieldRationale: "Step Rationale",
  planFieldNotes: "Execution Notes / Parameters",
  planStepTitlePlaceholder: "e.g. Suppress local magenta blotches near dust rim",
  planNoSteps: "No steps yet. Click + Add Step to add tasks.",
  planPhaseLabels: {
    linear: "Linear",
    stretch: "Stretch",
    nebula: "Nebula",
    stars: "Stars",
    polish: "Polish",
    custom: "Custom",
  },
  planStatusLabels: {
    pending: "Pending",
    in_progress: "In Progress",
    done: "Done",
    skipped: "Skipped",
    blocked: "Blocked",
  },
  planToastSaved: "Processing plan saved",
  planToastSynced: "Synced updated plan & comments to AI context",
  planToastCommentSaved: "Review comment saved",
  planToastCommentSent: "Comment saved and sent to AI",
  planToastStepSent: "Sent step execution request to AI",
  planToastCleared: "Processing plan cleared",
  planToastFailed: (err) => `Plan action failed: ${err}`,
  planRunStepPrompt: (index, title, phase, rationale, processHint, viewId) =>
    `Please execute step #${index} "${title}" from the processing plan (phase: ${phase}${processHint ? `, process: ${processHint}` : ""}${viewId ? `, view: ${viewId}` : ""})${rationale ? `. Rationale: ${rationale}` : ""}. Update manage_plan status as you go.`,
  planCommentNotifyPrompt: (planTitle, commentText, stepTitle) => stepTitle
    ? `I added a review comment on step "${stepTitle}" of processing plan "${planTitle}": "${commentText}". Please respond or adjust the plan accordingly using manage_plan.`
    : `I added an overall review comment on processing plan "${planTitle}": "${commentText}". Please respond or adjust the plan accordingly using manage_plan.`,
  planSyncContextSummary: (title, done, total, unresolved) =>
    `Active Bifrost processing plan "${title}" (${done}/${total} done, ${unresolved} unresolved review comments). Call manage_plan(action="get") for full details.`,

  cmpEmptyTitle: "No active candidate comparison",
  cmpEmptySub: "The AI agent can push 2–6 candidate views here via open_studio(candidates=[...]) for side-by-side review and selection, or you can compare currently open PixInsight views.",
  cmpBuildFromOpenBtn: (count) => `Compare ${count} Open Views`,
  cmpAskAiCompareBtn: "Ask AI to Present Candidates",
  cmpAskAiComparePrompt: "Please present the candidate views in Bifrost Studio using open_studio(tab=\"compare\", candidates=[...]) so I can inspect and choose one.",
  cmpUseCropBtn: "Focus Crop",
  cmpUseFullBtn: "Full Frame",
  cmpOpenSplitBtn: "Split / Blink A↔B",
  cmpRerenderBtn: "Re-render",
  cmpLoadingThumb: "Rendering…",
  cmpMissingView: "View is not open in PixInsight",
  cmpSelectBtn: "Select",
  cmpSelectedBtn: "✓ Selected",
  cmpInspectBtn: "1:1 Inspect",
  cmpSetATitle: "Set as Split/Blink View A",
  cmpSetBTitle: "Set as Split/Blink View B",
  cmpSelectedReadout: (letter, label, viewId) => `Selected ${letter}: ${label} (${viewId})`,
  cmpNoneSelectedReadout: "Click Select on any candidate card, or pick A / B to Split & Blink",
  cmpNotePlaceholder: "Optional tweak note…",
  cmpConfirmSendBtn: "Confirm & Send to AI",
  cmpAttachChoiceBtn: "Attach",
  cmpRejectBtn: "Revise",
  cmpToastChoiceSent: (label) => `Sent selection "${label}" to AI`,
  cmpToastChoiceAttached: (label) => `Attached "${label}" to AI context`,
  cmpToastRejectSent: "Sent revision request to AI",
  cmpConfirmMessage: (title, letter, label, viewId, note) =>
    `For "${title}", I pick candidate ${letter} "${label}" (viewId: \`${viewId}\`).${note ? ` Notes: ${note}` : " Please proceed with this branch."}`,
  cmpAttachContext: (title, letter, label, viewId, note) =>
    `User selected candidate ${letter} "${label}" (viewId=${viewId}) in Bifrost Studio comparison "${title}"${note ? `. Notes: ${note}` : ""}.`,
  cmpRejectMessage: (title, note) =>
    `None of the candidates in "${title}" look quite right yet.${note ? ` Feedback: ${note}` : " Please propose revised alternatives."}`,
  cmpSyncHint: "Linked proportional viewports: wheel to sync-zoom · drag to sync-pan · double-click 1:1 · auto-refines native 1:1 pixels when zoomed",
  cmpCrosshairBtn: "Crosshair",
  cmpCrosshairTitle: "Show synchronized crosshair at the exact pixel across all candidates",
  cmpFetchHiResBtn: "Fetch 1:1",
  cmpFetchHiResTitle: "Fetch native 1:1 PixInsight crop for the current zoomed viewport now",
  cmpHiResBusy: "1:1…",
  cmpHiResReady: "Native 1:1",
  cmpNoneSelectedShort: "No pick",
  cmpInfoBtn: "Notes",
  cmpInfoTitle: "Toggle candidate descriptions overlay",

  modeSingle: "Single",
  modeSplit: "Split",
  modeBlink: "Blink",
  modeGrid: "Grid",
  drawerViews: "Views",
  drawerPlan: "Plan",
  drawerMetrics: "Metrics",
  drawerHistory: "History",
  drawerCloseTitle: "Close inspector drawer",
  dockPlaceholderView: (viewId) => viewId ? `Ask AI or request tweak on ${viewId}…` : "Ask AI about this workspace…",
  dockPlaceholderRoi: "Ask AI about this ROI (leave blank to inspect)…",
  dockPlaceholderGrid: "Optional tweak notes, Enter to confirm pick…",
  dockSendBtn: "Send to AI",
  dockConfirmPickBtn: "Confirm & Send to AI",
  dockAttachBtn: "Attach",
  dockToastSent: "Sent to AI",
  dockViewPrompt: (viewId, stf, userNote) =>
    `Regarding PixInsight view "${viewId}" (STF: ${stf}): ${userNote}`,
  dockRoiPromptWithNote: (viewId, stf, coords, dims, userNote) =>
    `Regarding ROI rect=${coords} (${dims} px, STF: ${stf}) on PixInsight view "${viewId}": ${userNote}`,
  viewsCompareSelectedBtn: "Sync Grid Compare",
  menuMoreTitle: "More actions",
  dockAttachToChatBtn: "Add to Context",
  dockUsePickBtn: "Use as Primary",
  dockSendRoiBtn: "Send ROI",

  inspectRgb: "RGB",
  inspectR: "Red",
  inspectG: "Green",
  inspectB: "Blue",
  inspectL: "L* Lum",
  inspectClip: "Clipping",
  inspectSelectTitle: "Switch color channel view (RGB / R / G / B / L*)",
  btnBefore: "Before",
  btnBeforeTitle: "Hold Space to blink Before/After; click to toggle Split slider",
  btnBackToDarkroom: "← Darkroom",
  drawerVersions: "History",
  densityGuided: "Guided",
  densityPro: "Quantitative",
  densityToggleTitle: "Switch between Guided learning notes and Compact Quantitative density",
  annotationsToggleLabel: (count, visible) => visible ? `Notes ${count}` : `Show Notes (${count})`,
  annotationsHideBtn: "Hide Callouts (A)",
  annotationsShowBtn: "Show Callouts (A)",
  annotationFocusBtn: "Focus",
  annotationEmptyNote: "Click any numbered callout on the canvas to read its explanation.",
  clipStatusHigh: (pct) => `Hi ${pct}%`,
  clipStatusShadow: (pct) => `Lo ${pct}%`,
  clipStatusTitle: "Toggle highlight/shadow clipping warning overlay (J · Red=clipped, Blue=crushed)",
  roiLocalDiagBtn: "Inspect ROI",
  roiLiveTitle: "Live ROI Histogram",
  roiLiveSub: (coords, dims) => `ROI ${coords} · ${dims} px (instant display preview)`,
  roiMeasure32Btn: "Measure ROI in 32-bit PI",
  roiMeasure32Busy: "Measuring 32-bit ROI…",
  roiMeanLabel: "Mean",
  roiStdLabel: "StdDev σ",
  healthGood: "Healthy",
  healthWarn: "Watch",
  healthBad: "High",
  guideHistTip: "Keep zero-clip and saturation near 0% to preserve star core color and faint dust structure.",
  guidePsfTip: "Smaller FWHM means sharper stars; eccentricity e < 0.42 appears round. Corner inflation hints at tilt or backfocus.",
  guideGradTip: "Lower corner spread means cleaner background extraction. Remove directional slopes before heavy stretching.",
  guideNeutTip: "Linear backgrounds aim for < 1% RGB spread; a dominant channel shows up as a color cast after stretching.",
  guideRoiTip: "Box pure sky to inspect background noise σ, or box bright nebula ridges to check headroom; run 32-bit PI measurement for exact float stats.",
  planFieldVerifyTip: "Visual Check Tip (Teaching)",
  planFieldTargetMetrics: "Quantitative Target",
  planFieldBeforeView: "Before Reference View ID (optional)",
  planVerifyLabel: "Check",
  planTargetLabel: "Target",
  planCompareBeforeBtn: "Compare Before",
  versionsHistoryTitle: "Active A History",
  versionsBranchesTitle: "Workspace Views",
  versionsSetBeforeBtn: "Set B",
  versionsBeforeActive: "Ref B",
  versionsCompareCheckedBtn: (count) => `Grid Compare (${count})`,
  versionsPinCurrentBtn: "Pin A as Snapshot",
  versionsOpenCompareBtn: "Open Grid Compare",
  cmpSetPrimaryBtn: "Use as A",
  toastAutoBeforeReady: "Saved previous frame snapshot — switch to A/B or hold Space to compare",
  toastSetPrimary: (label) => `Set "${label}" as active A`,
  toastRoiMeasured: "Measured ROI with native 32-bit PCL precision",
  autoBeforeLabel: "Prev Frame",
  menuDensityTitle: "View Mode",
  menuDensityGuidedShort: "Guided",
  menuDensityProShort: "Pro",
  menuSyncStfShort: "Sync STF to PI",
  menuLangTitle: "Language",
  menuLangValue: "EN",
  menuAnnotationsHideShort: "Hide Callouts",
  menuAnnotationsShowShort: "Show Callouts",

  groupWorkingViews: (host) => `Working · ${host}`,
  groupMasksTemp: "Masks & Temp",
  groupExternalMedia: "Reference & External",
  mediaKindLabels: { reference: "Ref", temp: "Temp", diagram: "Diagram" },
  mediaImportBtn: "+ Import Reference / Temp…",
  mediaImportShortBtn: "+ Import Image",
  mediaToastAdded: (label) => `Added "${label}" to Reference & External`,
  mediaSetRefBtn: "Set Ref",
  mediaRefActive: "Ref Active",
  mediaBadgeMask: "Mask",
  mediaBadgeHidden: "Hidden",
  mediaExternalMetricsNote: "Viewing an external reference/temp image: live channel filters, pixel probe & ROI histogram are active; native 32-bit diagnostics apply to host views.",
  mediaRemoveTitle: "Remove this reference/temp image",
  menuSyncStfHost: (host) => `Sync STF to ${host}`,
  roiPreviewShort: "Preview",
  roiMeasure32Host: (host) => `Measure ROI in 32-bit ${host}`,
  hostDisconnectedTitle: (host) => `${host} is not connected`,
  hostDisconnectedSub: (host) => `Launch ${host} with Bifrost enabled, or drop a local reference image onto the canvas.`,
  hostNoImageTitle: (host) => `No open images in ${host}`,
  hostNoImageSub: (host) => `Open a file in ${host} and refresh, or drop a local reference image here.`,
  hostRefreshBtn: (host) => `Refresh ${host}`,
  hostRefreshTitle: (host) => `Refresh views from ${host}`,
  hostConnDisconnected: (host) => `${host} not connected`,
  hostNoOpenImagesSide: (host) => `No images open in ${host}.`,
  hostNotRunningSide: (host) => `${host} not running.`,
  dropMediaHint: "Drop image to open as Reference / Temp",
  stfExternalLabel: "Display",

  diagStageColor: "Tone & Color",
  diagStageLinear: "Linear",
  diagStageStars: "Stars",
  diagRunShortBtn: "32-bit Measure",
  diagNeedRunStage: (stageLabel) => `Click "32-bit Measure" to compute native float metrics for ${stageLabel}.`,
  wcsCompactNone: "Unsolved (no WCS)",
  pdfTitle: "Scopes · Exposure",
  scopeHistLabel: "Hist",
  scopeWaveLabel: "Wave",
  scopeParadeLabel: "Parade",
  pdfLogY: "Log",
  pdfLinY: "Lin",
  toneBlackLabel: "Black",
  toneDustLabel: "Dust",
  toneMidLabel: "Mid",
  toneHighLabel: "High",
  toneBlackPtLabel: "Black p01",
  toneGrayLiftBadge: "Lifted Black · Gray Haze",
  toneShadowClipBadge: "Shadow Crushed",
  toneBalancedBadge: "Balanced Tones",
  guideToneTip: "A wide left gap (p01 > 0.14) washes contrast out into gray haze; pushing hard into 0 clips faint dust. Aim for p01 around 0.03–0.10.",
  colorHealthTitle: "Vectorscope · Color",
  satMedLabel: "Sat p50",
  satP95Label: "Sat p95",
  overSatLabel: "Over-Sat Clump",
  darkNoiseLabel: "Dark Chroma",
  darkCastPrefix: "Shadow Cast",
  darkCastLabels: {
    neutral: "Neutral",
    red: "Red cast (R high)",
    green: "Green cast (G high)",
    blue: "Blue cast (B high)",
    magenta: "Magenta cast (G low)",
    cyan: "Cyan cast (R low)",
    yellow: "Yellow cast (B low)",
  },
  guideColorTip: "High over-saturation (S > 85%) makes bright clouds look hard and clumpy; dark chroma spikes or magenta/green casts dirty shadow dust.",
  deltaTitle: (beforeLabel) => `Ref B (${beforeLabel}) → Active A`,
  deltaBlackPt: "Black p01",
  deltaHighClip: "Hi-Clip",
  deltaSatMed: "Sat p50",
  deltaDarkChroma: "Dark Chroma",
  noiseTitle: "Per-Channel Noise σ & SNR (MRS)",
  noiseSub: (method) => `32-bit float multiresolution noise (${method}) · guides denoising & integration`,
  noiseWeakestCallout: (ch, ratio) => `${ch} is the noisiest channel (~${ratio}× cleanest) — prioritize it for denoising or extra exposure time.`,
  guideNoiseTip: "MRS measures true background noise without bias from nebula structure. Compare σ before/after denoising, or spot which channel needs more integration.",
  starSatRatioLabel: "Saturated Cores",
  starRadialFoldTitle: (count) => `Brightest ${count} Star Radial Profiles & 1:1 Jump`,

  tiltLabel: "Sensor Tilt",
  tiltNone: "Negligible",
  tiltMild: "Mild",
  tiltSevere: "Severe",
  offAxisLabel: "Off-Axis",
  tiltDirLabel: "Bias",
  tiltDirBalanced: "Balanced",
  tiltDirTop: "Top",
  tiltDirBottom: "Bottom",
  tiltDirLeft: "Left",
  tiltDirRight: "Right",
  tiltCornerClickHint: "Click any corner or center node to inspect that region at 1:1 on canvas",
  aberrationBtn: "3×3 Inspector",
  aberrationShortBtn: "3×3",
  aberrationBtnTitle: "3×3 Native 1:1 Aberration Inspector (G)",
  aberrationRefreshTitle: "Force re-crop all 9 tiles from host (bypass cache)",
  aberrationTitle: (viewName) => `3×3 Aberration Inspector (1:1) · ${viewName}`,
  aberrationLoading: "Rendering 3×3 native 1:1 star tiles…",
  aberrationTileLabels: ["TL", "Top", "TR", "Left", "Center", "Right", "BL", "Bottom", "BR"],
  aberrationBlinkHint: "Hold Space or click to blink all 9 tiles against Ref B",
  toastZoneCrop: (label) => `Inspecting 1:1 ${label} stars`,

  starAuditTitle: "Star Post-Processing Audit",
  starAuditSub: (count, precision) => `Audited ${count} isolated stars · ${precision}`,
  starAuditPrec32: "32-bit Native",
  starAuditPrecLive: "Live RGB",
  starAuditEmpty: "No isolated stars detected in the current view (starless frame or too faint).",
  starAuditDeltaTitle: (beforeLabel) => `Stars Ref B (${beforeLabel}) → Active A`,
  starDefectClip: "Core Blowout",
  starDefectBleached: (pct) => `Bleached ${pct}%`,
  starDefectDarkRing: "Dark Ringing",
  starDefectDarkDepth: (depth) => `Max -${depth}`,
  starDefectFringe: "Color Fringing",
  starDefectBlotch: "Chroma Blotch",
  starDefectHardEdge: "Hard Cutout",
  starDefectNonPlanck: (magPct, grnPct) => `Magenta ${magPct}% · Green ${grnPct}%`,
  starFringeLabels: {
    none: "Neutral halo",
    purple: "Purple ring",
    magenta: "Magenta ring",
    green: "Green ring",
    cyan: "Cyan ring",
    blue: "Blue halo",
    red: "Red halo",
    amber: "Warm halo",
  },
  starKindLabels: {
    dark_ring: "Worst Dark Ring",
    color_fringe: "Worst Color Ring",
    chroma_blotch: "Chroma Blotch",
    clipped_core: "Clipped Core",
    hard_edge: "Hard Cutout",
    healthy: "Clean Reference",
  },
  starPlanckTitle: "Planckian Star Color Locus (Blue–White–Gold–Red vs Magenta/Green)",
  starPlanckNormal: "Planckian",
  starPlanckForbidden: "Magenta/Green",
  starGalleryTitle: "Star Evidence Gallery (×4 Pixel Zoom + RGB Radial Profile · Click 1:1)",
  starRadialBgLegend: "Dashed = Local BG",
  guideStarAuditTip: "Flat top = stretched past clipping; curve dipping below dashed BG = decon/SXT dark moat; one RGB curve bulging outward = color halo; dots inside shaded Magenta/Green bands reveal narrowband star casts.",

  stageSingle: "Single",
  stageAb: "A/B",
  stageGrid: "Grid",
  stageAberration: "3×3",
  stageSingleTitle: "Single-frame darkroom inspection (hold Space to blink Ref B)",
  stageAbTitle: "A / B Split Curtain & Blink comparison (Left B · Right A)",
  stageGridTitle: "Multi-view synchronized proportional grid comparison",
  stageAberrationTitle: "3×3 Native 1:1 Aberration Inspector (G)",
  badgeActiveA: "Active A",
  badgeRefB: "Ref B",
  badgeBlinkB: "Blink B",
  selectBPlaceholder: "Pick Ref B…",
  swapABTitle: "Swap Active A and Ref B",
  groupSnapshots: "Snapshots",
  pinSnapshotAction: "Pin Active A as Snapshot B",
  clearBAction: "Clear Ref B",
  importAsBAction: "+ Import External Image as Ref B…",
  toastNeedSecondView: "Only one view open: import a reference in B or pin a snapshot to compare",
  toastSwappedAB: "Swapped A / B views",
  abBlinkBtn: (bName) => `Blink B · ${bName}`,
  abBlinkActiveBtn: (bName) => `Viewing B · ${bName}`,
  abViewingStatus: (slot, name) => `${slot === "A" ? "Active A" : "Ref B"} · ${name}`,
  rowActiveABadge: "Active A",
  leftDrawerTitle: "Views & Media",
  leftDrawerToggleTitle: "Toggle left view-switcher drawer ([ / ] to step views)",
  leftDrawerShortcutHint: "Click to set A · Click B for Ref · [ / ] prev/next",
  engineSwitchTitle: "Switch processing engine (PixInsight / Siril)",
  busySwitchingEngine: (name) => `Switching to ${name}…`,
  toastEngineSwitched: (name) => `Switched to ${name}`,
  toastEngineSwitchFailed: (err) => `Engine switch failed: ${err}`,
  busyCapturingRoi: "Capturing ROI screenshot…",
  toastAttachedRoiWithImage: (coords) => `Added ROI ${coords} & screenshot to context`,
  roiContextPillLabel: (name, dims) => `ROI · ${name} (${dims})`,
  roiImagePillTitle: (name, dims) => `Screenshot · ${name} (${dims})`,
  planContextPillLabel: (title) => `Plan · ${title}`,
  cmpContextPillLabel: (letter, label) => `Pick ${letter} · ${label}`,
  chartExpandTitle: "Expand chart in modal (or double-click chart)",
  chartModalCloseTitle: "Close chart modal (Esc)",
  chartHoverIntensity: "Level",
  chartHoverTone: "Zone",
  chartHoverCdfPct: "CDF",
  chartHoverHueShare: "Share",
  chartHoverRadius: "Radius",
  chartHoverDeltaBg: "vs BG",
  chartHoverClickJump: "Click to inspect 1:1 on canvas",
  chartHueSectorNames: ["Red", "Orange", "Yellow", "Chartreuse", "Green", "Teal", "Cyan", "Azure", "Blue", "Violet", "Magenta", "Rose"],
  noiseSpecTitle: "Multi-Scale Noise Spectrum",
  noiseSpecLumaLegend: "Luma L*",
  noiseSpecChromaLegend: "Chroma C",
  noiseSpecBeforeLegend: "Ref B",
  noiseSpecBandLabels: { hf: "HF", shf: "Mid-HF", mf: "Mid", lf: "Low" },
  noiseSpecVerdicts: {
    balanced: "Natural Grain",
    over_smooth: "Ultra-Smooth",
    over_denoised: "HF Cliff · Plastic",
    under_denoised: "Visibly Noisy",
    chroma_blotch: "Chroma Blotches",
    mottled_mf: "Mid-Freq Mottling",
    banding: "Banding / Streaks",
  },
  noiseSpecPatternLabels: {
    isotropic: "Isotropic",
    horizontal: "H-Banding",
    vertical: "V-Banding",
    diagonal: "Walking Streaks",
  },
  noiseSpecSubjLabel: "Perceptual",
  noiseSpecZoneSmooth: "Ultra-Smooth",
  noiseSpecZoneIdeal: "Sweet Spot",
  noiseSpecZoneNoisy: "Noisy",
  noiseSpecScopeAuto: "Auto Dark Sky",
  noiseSpecScopeRoi: "ROI Box",
  noiseSpecScaleNative: "Native 1:1",
  noiseSpecScalePreview: (s) => `${s}× Preview`,
  noiseSpecProbeBtn: "1:1 Probe",
  noiseSpecProbingBtn: "Probing…",
  noiseSpecKpiHf: "HF L*",
  noiseSpecKpiMf: "MF L*",
  noiseSpecKpiHfMf: "HF/MF",
  noiseSpecKpiCL: "Mid-LF C/L",
  noiseSpecSelectivityOk: "Detail Preserved",
  noiseSpecSelectivityWarn: "Detail Softened",
  noiseSpecBgDeltaLabel: "BG HF",
  noiseSpecDetailDeltaLabel: "Bright Detail",
  guideNoiseSpecTip: "Measures true visible octave contrast in CIE L*a*b* ΔE (1 ΔE ≈ 1 JND) on auto-selected quiet dark sky (or your ROI) after star suppression and CSF weighting. 0–14 is glass-smooth; 15–45 is natural film grain; HF collapsing below MF signals waxy plastic mottling. Draw a dark-sky ROI or click 1:1 Probe for native pixels.",
};

const STORAGE_KEY = "bifrost-studio-locale";

export function detectInitialLocale(hostLocale?: string): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {}
  if (hostLocale && hostLocale.trim().length > 0) {
    return hostLocale.toLowerCase().startsWith("zh") ? "zh" : "en";
  }
  const langs = [
    navigator.language || "",
    ...(Array.isArray(navigator.languages) ? navigator.languages : []),
  ];
  return langs.some((l) => l.toLowerCase().startsWith("zh")) ? "zh" : "en";
}

export function saveLocalePreference(locale: Locale): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {}
}

export function getStrings(locale: Locale): StudioStrings {
  return locale === "zh" ? ZH : EN;
}
