import './style.css';
import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/600.css';
import '@fontsource/rajdhani/700.css';
import * as THREE from 'three';

import { hydrateIcons, icon } from './lib/icons.js';
import {
  $,
  $$,
  Toasts,
  baseName,
  bindDialogClosers,
  clamp,
  closeDialog,
  formatBytes,
  formatCompact,
  formatNumber,
  isImageFile,
  isModelFile,
  normalizeHex,
  openDialog,
  saveFile,
  stripExtension,
  updateRangeFill,
  wait,
} from './lib/ui.js';
import { Viewer } from './lib/viewer.js';
import { LayerStack } from './lib/layers.js';
import { AssetLibrary, assetCardHtml, assetSummary } from './lib/assets.js';
import { Painter } from './lib/painter.js';
import { importModelFiles } from './lib/importer.js';
import { expandModelArchives, isProjectFile, isZipFile } from './lib/archive.js';
import { buildProjectFile, readProjectFile } from './lib/project.js';
import { renderDecalCanvas } from './lib/decals.js';
import { DecalObject } from './lib/decal-object.js';
import { classifyParts, PART_CATEGORIES, categoryInfo } from './lib/part-types.js';
import {
  buildSuggestedFilename,
  exportPaintBundle,
  exportScreenshot,
  exportTga,
  exportTexture,
  listTankTemplates,
  resolveTankTemplateProfile,
} from './lib/exporters.js';
import { parseTankTemplateFiles } from './lib/tank-templates.js';

const SETTINGS_KEY = 'hangar.wt.studio.settings.v1';
const HISTORY_LIMIT_BYTES = 150 * 1024 * 1024;
const HISTORY_LIMIT_ENTRIES = 30;

const PALETTE = [
  { hex: '#6d7759', name: '橄榄绿' },
  { hex: '#4b5b47', name: '深林绿' },
  { hex: '#7f8067', name: '灰橄榄' },
  { hex: '#b8aa8a', name: '沙漠褐' },
  { hex: '#705e48', name: '泥棕' },
  { hex: '#d7d0bd', name: '旧象牙白' },
  { hex: '#303632', name: '炭黑' },
  { hex: '#9f4336', name: '军红' },
  { hex: '#d0a54a', name: '警示黄' },
  { hex: '#596e78', name: '钢蓝' },
];

const TOOL_META = {
  brush: {
    icon: 'brush',
    key: 'B',
    kicker: 'PAINT TOOL / B',
    title: '圆头画笔',
    description: '在模型表面直接绘制，支持压感与柔边笔触。',
    readoutKicker: 'BRUSH ACTIVE',
    readoutTool: '圆头画笔',
    hint: '左键绘制 · 右键旋转视角 · 中键平移 · 滚轮缩放',
  },
  shape: {
    icon: 'box',
    key: 'R',
    kicker: 'SHAPE TOOL / R',
    title: '图形工具',
    description: '矩形、椭圆、直线：单击预览，确认后贴到模型。',
    readoutKicker: 'SHAPE ACTIVE',
    readoutTool: '图形工具',
    hint: '单击模型生成预览 · 右侧选择图形 · 确认后贴到模型',
  },
  rect: {
    icon: 'box',
    key: 'R',
    kicker: 'SHAPE TOOL / RECT',
    title: '矩形工具',
    description: '在模型表面单击放置矩形；颜色与大小取自当前画笔。',
    readoutKicker: 'SHAPE ACTIVE',
    readoutTool: '矩形图形',
    hint: '单击放置矩形 · 颜色使用当前画笔颜色 · 大小使用笔刷大小',
  },
  ellipse: {
    icon: 'grid',
    key: 'O',
    kicker: 'SHAPE TOOL / ELLIPSE',
    title: '椭圆工具',
    description: '在模型表面单击放置椭圆；颜色与大小取自当前画笔。',
    readoutKicker: 'SHAPE ACTIVE',
    readoutTool: '椭圆图形',
    hint: '单击放置椭圆 · 颜色使用当前画笔颜色 · 大小使用笔刷大小',
  },
  line: {
    icon: 'crop',
    key: 'L',
    kicker: 'SHAPE TOOL / LINE',
    title: '直线工具',
    description: '在模型表面单击放置水平直线；颜色与大小取自当前画笔。',
    readoutKicker: 'SHAPE ACTIVE',
    readoutTool: '直线图形',
    hint: '单击放置直线 · 颜色使用当前画笔颜色 · 大小使用笔刷大小',
  },
  eraser: {
    icon: 'eraser',
    key: 'E',
    kicker: 'ERASE TOOL / E',
    title: '橡皮擦',
    description: '擦除当前图层内的涂装；不会影响其他图层。',
    readoutKicker: 'ERASER ACTIVE',
    readoutTool: '图层橡皮',
    hint: '左键擦除 · 调整笔触可控制边缘 · 锁定图层不会受影响',
  },
  fill: {
    icon: 'paintBucket',
    key: 'G',
    kicker: 'FILL TOOL / G',
    title: '油漆桶',
    description: '在当前 UV 岛内按颜色容差扩散填充。',
    readoutKicker: 'BUCKET ACTIVE',
    readoutTool: 'UV 填充',
    hint: '单击填充所在 UV 岛 · Shift + 单击填充整层',
  },
  picker: {
    icon: 'pipette',
    key: 'I',
    kicker: 'SAMPLE TOOL / I',
    title: '吸管取色',
    description: '从模型当前合成贴图上拾取颜色。',
    readoutKicker: 'SAMPLER ACTIVE',
    readoutTool: '吸管取色',
    hint: '点击模型拾取颜色 · 按住 Alt 可临时吸色',
  },
  stamp: {
    icon: 'stamp',
    key: 'T',
    kicker: 'STENCIL DECAL / T',
    title: '贴花刻蚀',
    description: '笔触刻蚀：先单击模型确定位置，再按住左键在图案上涂抹，把刷到的区域生成为高精度刻蚀贴花对象；也可切换单击投影。',
    readoutKicker: 'DECAL ACTIVE',
    readoutTool: '贴花刻蚀',
    hint: '左键拖动刻蚀 · Ctrl+右键旋转 · Shift+右键缩放',
  },
};

const BLEND_LABELS = {
  'source-over': '正常',
  multiply: '正片叠底',
  screen: '滤色',
  overlay: '叠加',
  'soft-light': '柔光',
};

const PRESET_NAMES = {
  round: '常规圆头',
  soft: '柔边喷枪',
  marker: '硬边马克笔',
  detail: '细节勾线',
  custom: '自定义笔触',
};

const BRUSH_PRESETS = {
  round: { size: 64, hardness: 72, opacity: 85, flow: 100, spacing: 12 },
  soft: { size: 148, hardness: 8, opacity: 52, flow: 34, spacing: 10 },
  marker: { size: 46, hardness: 96, opacity: 100, flow: 88, spacing: 8 },
  detail: { size: 8, hardness: 92, opacity: 100, flow: 100, spacing: 6 },
};

function defaultSettings() {
  return {
    brush: {
      size: 64,
      hardness: 72,
      opacity: 85,
      flow: 100,
      spacing: 12,
      color: '#6d7759',
      preset: 'round',
      pressure: true,
    },
    stamp: {
      rotation: 0,
      opacity: 100,
      blend: 'source-over',
      flipX: false,
      flipY: false,
      mode: 'etch',
      brushSize: 48,
    },
    shape: {
      type: 'rect',
    },
    fill: {
      tolerance: 36,
      opacity: 100,
    },
    importMode: 'body',
  };
}

function loadStoredSettings() {
  const defaults = defaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      brush: {
        ...defaults.brush,
        ...(parsed.brush || {}),
        color: normalizeHex(parsed.brush?.color, defaults.brush.color),
        size: clamp(Number(parsed.brush?.size) || defaults.brush.size, 1, 1000),
        hardness: clamp(Number(parsed.brush?.hardness) || defaults.brush.hardness, 0, 100),
        opacity: clamp(Number(parsed.brush?.opacity) || defaults.brush.opacity, 1, 100),
        flow: clamp(Number(parsed.brush?.flow) || defaults.brush.flow, 1, 100),
        spacing: clamp(Number(parsed.brush?.spacing) || defaults.brush.spacing, 2, 50),
        preset: parsed.brush?.preset || null,
      },
      stamp: {
        ...defaults.stamp,
        ...(parsed.stamp || {}),
        rotation: clamp(Number(parsed.stamp?.rotation) || 0, -180, 180),
        opacity: clamp(Number(parsed.stamp?.opacity) || 100, 0, 100),
        mode: parsed.stamp?.mode === 'project' ? 'project' : 'etch',
        brushSize: clamp(Number(parsed.stamp?.brushSize) || 48, 2, 256),
      },
      fill: {
        ...defaults.fill,
        ...(parsed.fill || {}),
        tolerance: clamp(Number(parsed.fill?.tolerance) || defaults.fill.tolerance, 0, 120),
        opacity: clamp(Number(parsed.fill?.opacity) || 100, 1, 100),
      },
      importMode: parsed.importMode === 'full' ? 'full' : 'body',
    };
  } catch (error) {
    console.warn('[HANGAR] Settings could not be restored:', error);
    return defaults;
  }
}

const IDS = {
  appShell: 'app',
  topbar: 'topbar',
  projectNameBtn: 'projectNameBtn',
  projectName: 'projectName',
  saveState: 'saveState',
  undoBtn: 'undoBtn',
  redoBtn: 'redoBtn',
  headerTextureBtn: 'headerTextureBtn',
  headerImportBtn: 'headerImportBtn',
  headerTemplateBtn: 'headerTemplateBtn',
  exportBtn: 'exportBtn',
  toolRail: 'toolRail',
  fitViewTool: 'fitViewTool',
  helpBtn: 'helpBtn',
  paneLayers: 'pane-layers',
  paneAssets: 'pane-assets',
  paneModel: 'pane-model',
  paneParts: 'pane-parts',
  paneFiles: 'pane-files',
  partSearch: 'partSearch',
  partClearBtn: 'partClearBtn',
  partCurrent: 'partCurrent',
  partVisibleCount: 'partVisibleCount',
  partList: 'partList',
  partPickBtn: 'partPickBtn',
  partCategorySelect: 'partCategorySelect',
  partHideCategoryBtn: 'partHideCategoryBtn',
  partSelectAllBtn: 'partSelectAllBtn',
  partClearSelectionBtn: 'partClearSelectionBtn',
  partHideSelectedBtn: 'partHideSelectedBtn',
  partIsolateBtn: 'partIsolateBtn',
  partBoxBtn: 'partBoxBtn',
  partLockBtn: 'partLockBtn',
  partBoxOverlay: 'partBoxOverlay',
  modelLocX: 'modelLocX',
  modelLocY: 'modelLocY',
  modelLocZ: 'modelLocZ',
  modelRotX: 'modelRotX',
  modelRotY: 'modelRotY',
  modelRotZ: 'modelRotZ',
  modelScaleX: 'modelScaleX',
  modelScaleY: 'modelScaleY',
  modelScaleZ: 'modelScaleZ',
  modelSnapSelect: 'modelSnapSelect',
  resetModelTransform: 'resetModelTransform',
  overlayGrid: 'overlayGrid',
  overlayAxes: 'overlayAxes',
  overlayBounds: 'overlayBounds',
  overlayStats: 'overlayStats',
  partShowAllBtn: 'partShowAllBtn',
  panelKicker: 'panelKicker',
  panelTitle: 'panelTitle',
  panelCount: 'panelCount',
  layerList: 'layerList',
  layerSettings: 'layerSettings',
  addLayerBtn: 'addLayerBtn',
  duplicateLayerBtn: 'duplicateLayerBtn',
  mergeLayerBtn: 'mergeLayerBtn',
  deleteLayerBtn: 'deleteLayerBtn',
  layerBlend: 'layerBlend',
  layerOpacity: 'layerOpacity',
  layerOpacityOut: 'layerOpacityOut',
  layerLockBtn: 'layerLockBtn',
  layerVisibleBtn: 'layerVisibleBtn',
  layerRenameBtn: 'layerRenameBtn',
  assetGrid: 'assetGrid',
  assetDragGhost: 'assetDragGhost',
  assetCount: 'assetCount',
  importAssetBtn: 'importAssetBtn',
  assetAddTile: 'assetAddTile',
  modelFormatBadge: 'modelFormatBadge',
  modelCardName: 'modelCardName',
  modelCardMeta: 'modelCardMeta',
  statTris: 'statTris',
  statVerts: 'statVerts',
  statCharts: 'statCharts',
  statMats: 'statMats',
  importModelBtn: 'importModelBtn',
  roughness: 'roughness',
  roughnessOut: 'roughnessOut',
  metalness: 'metalness',
  metalnessOut: 'metalnessOut',
  smoothShading: 'smoothShading',
  wireframeToggle: 'wireframeToggle',
  floorToggle: 'floorToggle',
  autoRotateToggle: 'autoRotateToggle',
  textureSizeLabel: 'textureSizeLabel',
  uvFillLabel: 'uvFillLabel',
  sourceFormatLabel: 'sourceFormatLabel',
  openTextureBtn: 'openTextureBtn',
  gpuLabel: 'gpuLabel',
  stage: 'stage',
  viewport: 'viewport',
  axisGizmo: 'axisGizmo',
  stageFormat: 'stageFormat',
  stageModelName: 'stageModelName',
  stageModelMeta: 'stageModelMeta',
  screenshotBtn: 'screenshotBtn',
  fullscreenBtn: 'fullscreenBtn',
  stageFrameBtn: 'stageFrameBtn',
  stageWireBtn: 'stageWireBtn',
  stageTextureBtn: 'stageTextureBtn',
  viewHint: 'viewHint',
  readoutSwatch: 'readoutSwatch',
  readoutKicker: 'readoutKicker',
  readoutTool: 'readoutTool',
  readoutSize: 'readoutSize',
  readoutOpacity: 'readoutOpacity',
  readoutSizeLabel: 'readoutSizeLabel',
  readoutOpacityLabel: 'readoutOpacityLabel',
  textureThumb: 'textureThumb',
  texturePeek: 'texturePeek',
  brushCursor: 'brushCursor',
  cursorStampImg: 'cursorStampImg',
  cursorSizeLabel: 'cursorSizeLabel',
  loadingOverlay: 'loadingOverlay',
  loadingKicker: 'loadingKicker',
  loadingTitle: 'loadingTitle',
  loadingDetail: 'loadingDetail',
  loadingBar: 'loadingBar',
  loadingPct: 'loadingPct',
  loadingPhase: 'loadingPhase',
  dropOverlay: 'dropOverlay',
  toastStack: 'toastStack',
  toolHeadIcon: 'toolHeadIcon',
  toolKicker: 'toolKicker',
  toolTitle: 'toolTitle',
  toolDescription: 'toolDescription',
  colorSection: 'colorSection',
  colorPreviewBtn: 'colorPreviewBtn',
  colorPreviewFill: 'colorPreviewFill',
  colorInput: 'colorInput',
  hexInput: 'hexInput',
  swatchGrid: 'swatchGrid',
  pickerInlineBtn: 'pickerInlineBtn',
  stampSection: 'stampSection',
  stampSelected: 'stampSelected',
  stampThumbImg: 'stampThumbImg',
  stampName: 'stampName',
  stampMeta: 'stampMeta',
  stampChooseBtn: 'stampChooseBtn',
  stampBlend: 'stampBlend',
  stampOpacity: 'stampOpacity',
  stampOpacityOut: 'stampOpacityOut',
  stampRotation: 'stampRotation',
  stampRotationOut: 'stampRotationOut',
  stampFlipX: 'stampFlipX',
  stampFlipY: 'stampFlipY',
  decalObjectList: 'decalObjectList',
  layerDecalList: 'layerDecalList',
  layerDecalCount: 'layerDecalCount',
  decalCount: 'decalCount',
  decalDeleteBtn: 'decalDeleteBtn',
  decalBakeBtn: 'decalBakeBtn',
  decalDeselectBtn: 'decalDeselectBtn',
  decalNativeInfo: 'decalNativeInfo',
  decalResolution: 'decalResolution',
  decalAutoBake: 'decalAutoBake',
  brushSection: 'brushSection',
  shapeSection: 'shapeSection',
  shapeApplyBtn: 'shapeApplyBtn',
  shapeCancelBtn: 'shapeCancelBtn',
  shapeHint: 'shapeHint',
  brushPreviewRing: 'brushPreviewRing',
  brushPreviewLabel: 'brushPreviewLabel',
  brushPresetName: 'brushPresetName',
  brushSize: 'brushSize',
  brushSizeOut: 'brushSizeOut',
  brushSizeScale: 'brushSizeScale',
  decalSizeInput: 'decalSizeInput',
  decalSizeWrap: 'decalSizeWrap',
  decalStampPreview: 'decalStampPreview',
  decalStampPreviewImage: 'decalStampPreviewImage',
  decalStampCanvas: 'decalStampCanvas',
  decalStampPreviewLabel: 'decalStampPreviewLabel',
  stampModeSwitch: 'stampModeSwitch',
  stampNote: 'stampNote',
  etchControls: 'etchControls',
  etchBrushSize: 'etchBrushSize',
  etchBrushSizeOut: 'etchBrushSizeOut',
  etchRepositionBtn: 'etchRepositionBtn',
  brushSizeLabel: 'brushSizeLabel',
  brushHardness: 'brushHardness',
  brushHardnessOut: 'brushHardnessOut',
  brushOpacity: 'brushOpacity',
  brushOpacityOut: 'brushOpacityOut',
  brushFlow: 'brushFlow',
  brushFlowOut: 'brushFlowOut',
  brushSpacing: 'brushSpacing',
  brushSpacingOut: 'brushSpacingOut',
  brushPresets: 'brushPresets',
  pressureToggle: 'pressureToggle',
  fillSection: 'fillSection',
  fillTolerance: 'fillTolerance',
  fillToleranceOut: 'fillToleranceOut',
  fillOpacity: 'fillOpacity',
  fillOpacityOut: 'fillOpacityOut',
  activeLayerRow: 'activeLayerRow',
  activeLayerThumb: 'activeLayerThumb',
  activeLayerName: 'activeLayerName',
  activeLayerMeta: 'activeLayerMeta',
  activeLayerState: 'activeLayerState',
  statusModel: 'statusModel',
  statusTriangles: 'statusTriangles',
  statusHint: 'statusHint',
  exportDialog: 'exportDialog',
  exportOptions: 'exportOptions',
  exportFilename: 'exportFilename',
  exportResolution: 'exportResolution',
  exportFormatLabel: 'exportFormatLabel',
  exportTextureMeta: 'exportTextureMeta',
  tankTemplateRow: 'tankTemplateRow',
  tankTemplateSelect: 'tankTemplateSelect',
  tankTemplateNote: 'tankTemplateNote',
  importTankTemplateBtn: 'importTankTemplateBtn',
  tankTemplateInput: 'tankTemplateInput',
  templatePromptDialog: 'templatePromptDialog',
  templatePromptVehicle: 'templatePromptVehicle',
  templatePromptAutoName: 'templatePromptAutoName',
  templatePromptAdd: 'templatePromptAdd',
  templatePromptAuto: 'templatePromptAuto',
  templatePromptInput: 'templatePromptInput',
  cdkExtractBtn: 'cdkExtractBtn',
  emptyCdkExtractBtn: 'emptyCdkExtractBtn',
  cdkDialog: 'cdkDialog',
  cdkExePath: 'cdkExePath',
  cdkOutputPath: 'cdkOutputPath',
  cdkTemplatePath: 'cdkTemplatePath',
  cdkChooseExe: 'cdkChooseExe',
  cdkChooseOutput: 'cdkChooseOutput',
  cdkChooseTemplate: 'cdkChooseTemplate',
  cdkLaunchBtn: 'cdkLaunchBtn',
  cdkWatchBtn: 'cdkWatchBtn',
  cdkManualImportBtn: 'cdkManualImportBtn',
  cdkStatusText: 'cdkStatusText',
  cdkTemplateInput: 'cdkTemplateInput',
  cdkManualInput: 'cdkManualInput',
  extractVehicleId: 'extractVehicleId',
  extractGamePath: 'extractGamePath',
  extractLod: 'extractLod',
  extractChooseGame: 'extractChooseGame',
  extractRunBtn: 'extractRunBtn',
  extractCommand: 'extractCommand',
  extractorInstallBtn: 'extractorInstallBtn',
  extractorProgressText: 'extractorProgressText',
  exportUvLabel: 'exportUvLabel',
  exportProgress: 'exportProgress',
  exportProgressBar: 'exportProgressBar',
  exportProgressText: 'exportProgressText',
  confirmExportBtn: 'confirmExportBtn',
  helpDialog: 'helpDialog',
  textureDialog: 'textureDialog',
  textureViewTabs: 'textureViewTabs',
  textureModalCanvas: 'textureModalCanvas',
  textureViewCaption: 'textureViewCaption',
  texMetaSize: 'texMetaSize',
  texMetaCharts: 'texMetaCharts',
  texMetaSource: 'texMetaSource',
  texMetaUvNote: 'texMetaUvNote',
  texMetaLayers: 'texMetaLayers',
  texMetaDecals: 'texMetaDecals',
  decalMapList: 'decalMapList',
  textureSaveBtn: 'textureSaveBtn',
  textureSaveTgaBtn: 'textureSaveTgaBtn',
  textureFinalPreviewBtn: 'textureFinalPreviewBtn',
  textureDirectPaintBtn: 'textureDirectPaintBtn',
  textureSyncBlenderBtn: 'textureSyncBlenderBtn',
  modelFileInput: 'modelFileInput',
  modelFolderInput: 'modelFolderInput',
  projectFileInput: 'projectFileInput',
  imageFileInput: 'imageFileInput',
  saveProjectBtn: 'saveProjectBtn',
  openProjectBtn: 'openProjectBtn',
  emptyOpenProjectBtn: 'emptyOpenProjectBtn',
  workspaceEmpty: 'workspaceEmpty',
  projectFileLabel: 'projectFileLabel',
  projectSavedAt: 'projectSavedAt',
  projectSizeLabel: 'projectSizeLabel',
  quickSavePngBtn: 'quickSavePngBtn',
  quickSaveGlbBtn: 'quickSaveGlbBtn',
  quickExportBtn: 'quickExportBtn',
  importZipBtn: 'importZipBtn',
  importFolderBtn: 'importFolderBtn',
  importModeSelect: 'importModeSelect',
  importUnwrapUv: 'importUnwrapUv',
  importModeNote: 'importModeNote',
  exitAppBtn: 'exitAppBtn',
  resetOrientation: 'resetOrientation',
  openBlenderBtn: 'openBlenderBtn',
  openBlenderSceneBtn: 'openBlenderSceneBtn',
  isolateUvBtn: 'isolateUvBtn',
  blenderExportBtn: 'blenderExportBtn',
  blenderPullBtn: 'blenderPullBtn',
  blenderReloadMeshBtn: 'blenderReloadMeshBtn',
  blenderModelOp: 'blenderModelOp',
  blenderModelOpBtn: 'blenderModelOpBtn',
};

async function readDroppedEntry(entry) {
  if (!entry) return [];
  if (entry.isFile) {
    return new Promise((resolve) => {
      entry.file(
        (file) => resolve([file]),
        () => resolve([]),
      );
    });
  }
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const files = [];
  while (true) {
    const batch = await new Promise((resolve) => {
      reader.readEntries(
        (entries) => resolve(entries),
        () => resolve([]),
      );
    });
    if (!batch.length) break;
    for (const child of batch) {
      files.push(...(await readDroppedEntry(child)));
    }
  }
  return files;
}

async function collectDroppedFiles(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const entries = items
    .map((item) => {
      try {
        return item.webkitGetAsEntry?.() || null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (entries.length) {
    const files = [];
    for (const entry of entries) {
      files.push(...(await readDroppedEntry(entry)));
    }
    if (files.length) return files;
  }
  return Array.from(dataTransfer?.files || []);
}

class WarpaintApp {
  constructor() {
    this.el = Object.fromEntries(
      Object.entries(IDS).map(([key, id]) => [key, document.getElementById(id)]),
    );
    this.el.rail = document.querySelector('.rail');
    this.storageSettings = loadStoredSettings();
    this.state = {
      tool: 'brush',
      mode: 'paint',
      panel: 'layers',
      busy: false,
      exporting: false,
      brush: { ...this.storageSettings.brush },
      stamp: { ...this.storageSettings.stamp },
      shape: { type: 'rect' },
      fill: { ...this.storageSettings.fill },
      color: this.storageSettings.brush.color,
      textureSize: 4096,
      projectName: '未命名涂装',
      modelData: null,
      layers: null,
      decals: [],
      selectedDecalId: null,
      decalEditBefore: null,
      decalSerial: 0,
      importMode: this.storageSettings.importMode || 'body',
      dirty: false,
      spaceHeld: false,
      autoRotate: false,
      wireframe: false,
      history: [],
      historyIndex: -1,
      historyBytes: 0,
      historyBusy: false,
      textureView: 'skin',
      finalPreview: false,
      decalResolution: 4096,
      textureDirectPaint: false,
      exportFormat: 'glb',
      exportResolution: 4096,
      tankTemplateId: 'auto',
      tankTemplateProfile: null,
      cdkSettings: { executable: '', gameDir: '', outputDir: '', commandTemplate: '' },
      cdkWatching: false,
      extractVehicleId: '',
      extractorInstalled: false,
      extractorInstalling: false,
      lastExportBase: '',
      assetCount: 0,
      importing: false,
      blenderScenePath: '',
      canvasModelName: '',
      projectFileName: '',
      projectFileBase: '',
      projectSavedAt: null,
      projectSize: 0,
      projectSaving: false,
      projectLoading: false,
      decalPlacing: false,
      activePartId: null,
      partFilter: '',
      partCategoryFilter: 'all',
      hiddenPartIds: new Set(),
      selectedPartIds: new Set(),
      partPicking: false,
      partBoxSelecting: false,
      partSelectionLocked: false,
      filterHiddenPartIds: new Set(),
      collapsedPartGroups: new Set(),
    };
    this.toasts = new Toasts(this.el.toastStack);
    this.assetLibrary = null;
    this.viewer = null;
    this.painter = null;
    this._layerUiScheduled = 0;
    this._texturePreviewTimer = 0;
    this._lastTexturePreviewAt = 0;
    this._settingsTimer = 0;
    this._dragDepth = 0;
    this._screenshotBusy = false;
    this._projectNameOriginal = '';
    this._etchStencil = null;
    this._etchPending = null;
    this._etchSession = null;
    this._etchFinalizing = false;
    this._etchLive = null;
    this._etchRaycaster = null;

    this._bound = {};
  }

  async init() {
    hydrateIcons(document);
    this.renderPalette();
    bindDialogClosers(document);

    this.assetLibrary = new AssetLibrary(() => this.handleAssetsChanged());

    this.createViewer();
    this.createPainter();
    this.bindPartPicking();
    this.bindUI();
    this.bindDecalPreview();
    window.addEventListener('pointermove', (event) => this.updateShapeDrag(event));
    window.addEventListener('pointerup', () => this.finishShapeDrag());
    this.bindFileControls();
    this.bindPartControls();
    this.bindKeyboard();
    this.bindDragAndDrop();
    this.bindDialogs();

    this.applyStoredVisualSettings();
    this.updateToolUI();
    this.updateBrushUI();
    this.updateStampUI();
    this.updateFillUI();
    this.updateHistoryButtons();
    this.updateSaveState();
    this.updatePanelHeader();
    this.setLoading(0, 'BOOT', '初始化涂装工作台');

    this.state.busy = true;
    this.el.appShell.classList.add('is-busy');
    this.showLoader({
      kicker: 'INITIALIZING WORKSHOP',
      title: '正在准备涂装工作台',
      detail: '准备本地涂装工作区…',
    });

    const assetsPromise = this.assetLibrary
      .init()
      .then(() => {
        this.renderAssets();
        this.updatePanelHeader();
      })
      .catch((error) => {
        console.warn('[HANGAR] Asset library init failed:', error);
        this.renderAssets();
      });

    await wait(80);
    await assetsPromise;

    this.el.projectName.textContent = this.state.projectName;
    this.el.stageModelName.textContent = '尚未导入模型';
    this.el.stageFormat.textContent = '—';
    this.el.modelCardName.textContent = '尚未导入模型';
    this.el.statusModel.textContent = 'NO MODEL';
    this.el.workspaceEmpty.hidden = false;
    this.renderLayersPanel();
    this.updateActiveLayerUI();
    document.title = 'HANGAR — 战雷涂装工坊';

    this.state.busy = false;
    this.el.appShell.classList.remove('is-busy');
    this.hideLoader();
    this.updateToolUI();
    this.updateHistoryButtons();
    this.updateSaveState();
    this.updateFilePanel();
    setTimeout(() => this.painter?.refreshCursor(), 120);
  }

  createViewer() {
    try {
      this.viewer = new Viewer(this.el.stage, this.el.viewport, {
        axisCanvas: this.el.axisGizmo,
        reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      });
      this.viewer.onModelTransform = ({ matrix, translation }) =>
        this.transformDecalsForOrientation(matrix, translation);
      this.viewer.setFlatShading(!this.el.smoothShading.checked);
      this.el.gpuLabel.textContent = this.viewer.renderer.capabilities.isWebGL2 ? 'WEBGL 2' : 'WEBGL 1';
      this.viewer.controls.addEventListener('start', () => {
        if (this.state.autoRotate) {
          this.state.autoRotate = false;
          this.viewer.setAutoRotate(false);
          this.el.autoRotateToggle.checked = false;
        }
      });
    } catch (error) {
      console.error('[HANGAR] WebGL init failed:', error);
      this.toasts.error('无法初始化 WebGL 渲染器，请使用最新版 Edge / Chrome。', 10000);
    }
  }

  createPainter() {
    this.painter = new Painter({
      viewer: this.viewer,
      stage: this.el.stage,
      canvas: this.el.viewport,
      cursor: this.el.brushCursor,
      cursorLabel: this.el.cursorSizeLabel,
      cursorStampImage: this.el.cursorStampImg,
      getLayerStack: () => this.state.layers,
      getTool: () => this.state.tool,
      getBrush: () => this.state.brush,
      getStamp: () => this.state.stamp,
      getStampMode: () => this.state.stamp.mode || 'project',
      getEtchBrushSize: () => this.state.stamp.brushSize || 48,
      getFill: () => this.state.fill,
      getAssetLibrary: () => this.assetLibrary,
      getChartMask: () => this.state.modelData?.chartMask || null,
      onPlaceDecal: (payload) => this.placeDecalLayer(payload),
      isFaceAllowed: (faceIndex, hit = null) => {
        if (this.viewer?.partMeshes?.length) {
          const selected = this.state.selectedPartIds;
          if (!(selected instanceof Set) || selected.size === 0) return true;
          const partId = hit?.object?.userData?.partId;
          return partId != null && selected.has(partId);
        }
        const faceParts = this.state.modelData?.faceParts;
        if (!faceParts) return true;
        const partId = faceParts[faceIndex];
        if (this.state.hiddenPartIds?.has(partId)) return false;
        if (this.state.filterHiddenPartIds?.has(partId)) return false;
        const selected = this.state.selectedPartIds;
        if (selected?.size) return selected.has(partId);
        const activePart = this.state.activePartId;
        return activePart == null || partId === activePart;
      },
      isBusy: () => this.state.busy || this.state.decalPlacing || this.isDialogOpen(),
      isViewOverride: () => this.state.mode === 'view' || this.state.spaceHeld,
      pressureEnabled: () => this.state.brush.pressure,
      toasts: this.toasts,
      callbacks: {
        pressureEnabled: () => this.state.brush.pressure,
        onColorPicked: (hex) => this.setColor(hex, { picked: true }),
        onHistory: (entry) => this.pushHistory(entry),
        onLayerPainted: (layer, info) => {
          this.paintActivity();
          this.refreshLayersAfterPaint();
          if (!info?.history) this.markDirty(true);
        },
        onStrokeStart: () => {
          this.el.stage.classList.add('is-painting');
          this.state.autoRotate = false;
          this.viewer?.setAutoRotate(false);
          this.el.autoRotateToggle.checked = false;
          this.refreshLayersAfterPaint();
        },
        onStrokeEnd: () => {
          this.el.stage.classList.remove('is-painting');
        },
        onLayerIntent: () => {},
        onInteractionStart: () => {
          if (this.state.autoRotate) {
            this.state.autoRotate = false;
            this.viewer?.setAutoRotate(false);
            this.el.autoRotateToggle.checked = false;
          }
        },
        onInteractionEnd: () => {},
        openAssets: () => this.setPanel('assets'),
      },
    });
  }

  bindDecalPreview() {
    const stage = this.el.stage;
    stage.addEventListener('pointerenter', (event) => {
      this._lastStagePointer = { clientX: event.clientX, clientY: event.clientY };
      this.updateDecalPreviewAt(event.clientX, event.clientY);
    });
    stage.addEventListener('pointermove', (event) => {
      this._lastStagePointer = { clientX: event.clientX, clientY: event.clientY };
      if (this._etchSession || this._etchPending) return;
      if (!this._decalGesture) this.updateDecalPreviewAt(event.clientX, event.clientY);
    });
    stage.addEventListener('pointerleave', () => {
      if (!this._decalGesture) this.hideDecalPreview();
    });
    stage.addEventListener(
      'pointerdown',
      (event) => {
        if (this.handleShapePointerDown(event)) return;
        if (this.handleEtchPointerDown(event)) return;
        if (!this.beginDecalGesture(event)) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
    stage.addEventListener('contextmenu', (event) => {
      if (this.canPreviewDecal()) event.preventDefault();
    });
    window.addEventListener(
      'pointermove',
      (event) => {
        if (this._etchSession) {
          if (this.updateEtchSession(event)) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        if (this._etchPending) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (!this._decalGesture) return;
        if (this.updateDecalGesture(event)) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true,
    );
    window.addEventListener(
      'pointerup',
      (event) => {
        if (this._etchSession) {
          event.preventDefault();
          event.stopPropagation();
          this.finishEtchSession();
          return;
        }
        if (this._etchPending) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (!this._decalGesture) return;
        this.endDecalGesture(event);
      },
      true,
    );
    window.addEventListener('pointercancel', () => {
      this.cancelEtchSession();
      this.endDecalGesture(null);
    });
    window.addEventListener('blur', () => {
      this.cancelEtchSession();
      this.endDecalGesture(null);
    });
  }

  bindUI() {
    this.el.projectNameBtn?.addEventListener('click', () => this.beginProjectRename());
    this.el.undoBtn?.addEventListener('click', () => this.undo());
    this.el.redoBtn?.addEventListener('click', () => this.redo());
    this.el.exportBtn?.addEventListener('click', () => this.openExportDialog());
    this.el.headerTemplateBtn?.addEventListener('click', () => {
      if (!this.state.exporting) this.openCdkDialog();
    });
    this.el.headerImportBtn?.addEventListener('click', () => this.requestModelImport());
    this.el.importModelBtn?.addEventListener('click', () => this.requestModelImport());
    this.el.headerTextureBtn?.addEventListener('click', () => this.openTextureDialog());
    this.el.openTextureBtn?.addEventListener('click', () => this.openTextureDialog());
    this.el.stageTextureBtn?.addEventListener('click', () => this.openTextureDialog());
    this.el.texturePeek?.addEventListener('click', () => this.openTextureDialog());
    this.el.helpBtn?.addEventListener('click', () => this.openHelpDialog());

    this.el.rail.addEventListener('click', (event) => {
      const toolButton = event.target.closest('[data-tool]');
      if (toolButton) {
        const tool = toolButton.dataset.tool;
        if (tool === 'view') this.setMode('view');
        else this.setTool(tool);
        return;
      }
      const panelButton = event.target.closest('[data-panel]');
      if (panelButton) {
        this.setPanel(panelButton.dataset.panel);
      }
    });
    $$('.shape-btn').forEach((button) => {
      button.addEventListener('click', () => {
        this.setShapeType(button.dataset.shapeType || 'rect');
      });
    });
    this.el.shapeApplyBtn?.addEventListener('click', () => this.applyShape());
    this.el.shapeCancelBtn?.addEventListener('click', () => this.clearShapePreview());
    this.el.fitViewTool?.addEventListener('click', () => {
      this.viewer?.frameModel(undefined, { animate: true });
    });
    $$('.mode-btn').forEach((button) => {
      button.addEventListener('click', () => this.setMode(button.dataset.mode));
    });
    this.el.screenshotBtn?.addEventListener('click', () => this.captureScreenshot());
    this.el.fullscreenBtn?.addEventListener('click', () => this.toggleFullscreen());
    this.el.stageFrameBtn?.addEventListener('click', () => {
      this.viewer?.frameModel(undefined, { animate: true });
    });
    this.el.stageWireBtn?.addEventListener('click', () => this.toggleWireframe());
    this.el.stageTextureBtn?.addEventListener('click', () => this.openTextureDialog());

    this.bindLayerControls();
    this.bindAssetControls();
    this.bindColorControls();
    this.bindBrushControls();
    this.bindStampControls();
    this.bindModelControls();
    this.bindTextureControls();
    this.bindExportControls();
    this.bindFileInputs();

    document.addEventListener('fullscreenchange', () => this.updateFullscreenIcon());
    document.addEventListener('dialog-close', () => this.painter?.hideCursor());

    $$('.modal').forEach((dialog) => {
      dialog.addEventListener('close', () => {
        this.painter?.hideCursor();
        if (dialog === this.el.exportDialog) this.resetExportDialog();
      });
    });
  }

  bindFileInputs() {
    if (this.el.importModeSelect) {
      this.el.importModeSelect.value = this.state.importMode;
      this.el.importModeSelect.addEventListener('change', () => {
        this.state.importMode = this.el.importModeSelect.value === 'full' ? 'full' : 'body';
        if (this.el.importModeNote) {
          this.el.importModeNote.textContent =
            this.state.importMode === 'body'
              ? '机体贴图模式面向飞机：使用主材质及原始 UV/贴图，排除座舱内饰、座椅、武器等。检测到坦克、直升机或舰船时自动改用完整模型，保留全部载具部件。'
              : '完整模型模式会把所有材质打包进一张共享贴图，适合需要保留座舱、座椅、武器等全部部件的场景。';
        }
        this.saveSettingsSoon();
      });
    }
    this.el.modelFileInput.addEventListener('change', async () => {
      const files = Array.from(this.el.modelFileInput.files || []);
      this.el.modelFileInput.value = '';
      if (files.length) await this.handleModelImport(files);
    });
    this.el.imageFileInput.addEventListener('change', async () => {
      const files = Array.from(this.el.imageFileInput.files || []);
      this.el.imageFileInput.value = '';
      if (files.length) await this.handleImageImport(files);
    });
    $$('[data-trigger-model-import]').forEach((button) => {
      button.addEventListener('click', () => this.requestModelImport());
    });
  }

  requestModelImport() {
    if (this.state.busy || this.state.importing) return;
    this.el.modelFileInput.click();
  }

  async openCdkDialog() {
    if (!window.desktop?.cdk) {
      this.toasts.error('资产提取接入仅在桌面版可用');
      return;
    }
    const result = await window.desktop.cdk.getSettings();
    if (result?.ok) this.state.cdkSettings = result.settings;
    if (this.state.tankTemplateProfile && this.el.cdkTemplatePath) {
      this.el.cdkTemplatePath.textContent =
        this.state.tankTemplateProfile.folder || '已添加';
      this.state.extractVehicleId = this.deriveVehicleId(
        this.state.tankTemplateProfile,
      );
    }
    if (this.el.extractCommand) {
      this.el.extractCommand.value =
        this.state.cdkSettings.commandTemplate || '';
    }
    this.updateCdkUI();
    await this.refreshExtractorStatus();
    openDialog(this.el.cdkDialog);
  }

  deriveVehicleId(profile) {
    if (!profile) return '';
    return String(profile.blkName || '')
      .replace(/\.blk$/i, '')
      .replace(/^template_/i, '') ||
      String(profile.folder || '').replace(/^template_/i, '');
  }

  updateCdkUI() {
    const settings = this.state.cdkSettings || {};
    if (this.el.cdkExePath) {
      this.el.cdkExePath.textContent = settings.executable || '未设置';
      this.el.cdkExePath.title = settings.executable || '';
    }
    if (this.el.cdkOutputPath) {
      this.el.cdkOutputPath.textContent = settings.outputDir || '未设置';
      this.el.cdkOutputPath.title = settings.outputDir || '';
    }
    if (this.el.extractGamePath) {
      this.el.extractGamePath.textContent = settings.gameDir || '未设置';
      this.el.extractGamePath.title = settings.gameDir || '';
    }
    if (this.el.extractVehicleId) {
      this.el.extractVehicleId.textContent =
        this.state.extractVehicleId || '未确定';
    }
    if (this.el.extractCommand && !this.el.extractCommand.value) {
      this.el.extractCommand.value = settings.commandTemplate || '';
    }
    if (this.el.cdkTemplatePath && !this.state.tankTemplateProfile) {
      this.el.cdkTemplatePath.textContent = '未添加';
    }
    if (this.el.cdkWatchBtn) {
      const label = this.el.cdkWatchBtn.querySelector('span:last-child');
      if (label) label.textContent = this.state.cdkWatching ? '停止监听' : '监听输出目录';
    }
  }

  updateCdkStatus(text) {
    if (this.el.cdkStatusText) this.el.cdkStatusText.textContent = text;
  }

  async chooseCdkExecutable() {
    const result = await window.desktop?.cdk?.chooseExecutable();
    if (!result?.ok || result.canceled) return;
    this.state.cdkSettings = result.settings;
    this.updateCdkUI();
    this.updateCdkStatus('已设置资产提取工具');
  }

  async chooseCdkOutput() {
    const result = await window.desktop?.cdk?.chooseOutput();
    if (!result?.ok || result.canceled) return;
    this.state.cdkSettings = result.settings;
    this.updateCdkUI();
    this.updateCdkStatus('已设置模型输出目录');
  }

  async chooseExtractorGame() {
    const result = await window.desktop?.cdk?.chooseGame();
    if (!result?.ok || result.canceled) {
      if (result?.error) this.toasts.error(result.error, 7000);
      return;
    }
    this.state.cdkSettings = result.settings;
    this.updateCdkUI();
    this.updateCdkStatus(
      `已设置战雷游戏目录：${result.resolvedGameRoot || result.settings.gameDir}`,
    );
  }

  async refreshExtractorStatus() {
    const result = await window.desktop?.extractor?.status();
    if (!result?.ok) return;
    this.state.extractorInstalled = Boolean(result.installed);
    if (this.el.cdkExePath) {
      this.el.cdkExePath.textContent = result.installed
        ? `内置 · 已安装 · ${formatBytes(result.size)}`
        : '内置 · 未安装';
      this.el.cdkExePath.title = result.path || '';
    }
  }

  async installExtractor(launchAfter = false) {
    if (this.state.extractorInstalling) return false;
    const status = await window.desktop?.extractor?.status();
    if (status?.ok && status.installed) {
      this.state.extractorInstalled = true;
      if (launchAfter) return this.launchBuiltinExtractor();
      this.updateCdkStatus('内置 Dagor Asset Explorer 已安装');
      return true;
    }
    this.state.extractorInstalling = true;
    if (this.el.extractRunBtn) this.el.extractRunBtn.disabled = true;
    if (this.el.extractorInstallBtn) this.el.extractorInstallBtn.disabled = true;
    if (this.el.extractorProgressText) {
      this.el.extractorProgressText.textContent = '正在下载内置提取器…';
    }
    this.updateCdkStatus('正在从官方 Release 下载 Dagor Asset Explorer…');
    try {
      const result = await window.desktop?.extractor?.install();
      if (!result?.ok) {
        this.updateCdkStatus(`内置提取器安装失败：${result?.error || '未知错误'}`);
        this.toasts.error(
          `内置提取器安装失败：${result?.error || '未知错误'}`,
          8000,
        );
        return false;
      }
      this.state.extractorInstalled = true;
      if (this.el.extractorProgressText) {
        this.el.extractorProgressText.textContent =
          `内置提取器已安装 · ${formatBytes(result.size)}`;
      }
      this.updateCdkStatus('内置 Dagor Asset Explorer 已安装');
      this.toasts.success('内置提取器安装完成', 3500);
      await this.refreshExtractorStatus();
      if (launchAfter) return this.launchBuiltinExtractor();
      return true;
    } finally {
      this.state.extractorInstalling = false;
      if (this.el.extractRunBtn) this.el.extractRunBtn.disabled = false;
      if (this.el.extractorInstallBtn) this.el.extractorInstallBtn.disabled = false;
    }
  }

  async installAndLaunchExtractor() {
    const installed = await this.installExtractor(true);
    if (installed === false) return;
  }

  async launchBuiltinExtractor() {
    if (!this.state.extractorInstalled) {
      this.state.extractorInstalled = Boolean(
        (await window.desktop?.extractor?.status())?.installed,
      );
    }
    if (!this.state.extractorInstalled) {
      return this.installAndLaunchExtractor();
    }
    const result = await window.desktop?.extractor?.launch();
    if (!result?.ok) {
      this.toasts.error(`提取器启动失败：${result?.error || '未知错误'}`);
      return;
    }
    this.toasts.success('Dagor Asset Explorer 已启动', 4000);
    this.updateCdkStatus(
      '在提取器中选择游戏目录/模型并导出 OBJ，然后点击“监听输出目录”。',
    );
  }

  async launchCdk() {
    return this.launchBuiltinExtractor();
  }

  async toggleCdkWatch() {
    if (!window.desktop?.cdk) return;
    if (this.state.cdkWatching) {
      await window.desktop.cdk.stopWatch();
      this.state.cdkWatching = false;
      this.updateCdkUI();
      this.updateCdkStatus('已停止监听导出目录');
      return;
    }
    if (!this.state.cdkSettings?.outputDir) {
      this.toasts.error('请先选择 OBJ 导出目录');
      return;
    }
    const result = await window.desktop.cdk.startWatch(
      this.state.cdkSettings.outputDir,
    );
    if (!result?.ok) {
      this.toasts.error(`监听失败：${result?.error || '未知错误'}`);
      return;
    }
    this.state.cdkWatching = true;
    this.updateCdkUI();
    this.updateCdkStatus(
      `正在监听 ${this.state.cdkSettings.outputDir}，发现新 OBJ 后自动导入。`,
    );
  }

  async runAutoExtractor() {
    const vehicle = this.state.extractVehicleId;
    const gameDir = this.state.cdkSettings?.gameDir || '';
    const outputDir = this.state.cdkSettings?.outputDir || '';
    if (!vehicle) {
      this.toasts.error('请先导入官方范本以确定载具');
      return;
    }
    if (!gameDir) {
      this.toasts.error('请先选择战雷游戏目录');
      return;
    }
    if (!outputDir) {
      this.toasts.error('请先选择模型输出目录');
      return;
    }
    const button = this.el.extractRunBtn;
    if (button) button.disabled = true;
    if (this.el.extractorProgressText) {
      this.el.extractorProgressText.textContent = '正在读取 GRP、导出模型和贴图…';
    }
    this.updateCdkStatus(`正在自动提取 ${vehicle}…`);
    try {
      const result = await window.desktop?.extractor?.runHeadless({
        gameDir,
        vehicle,
        outputDir,
        lod: Number(this.el.extractLod?.value) || 0,
      });
      if (!result?.ok) {
        this.updateCdkStatus(`自动提取失败：${result?.error || '未知错误'}`);
        this.toasts.error(
          `自动提取失败：${result?.error || '未知错误'}`,
          9000,
        );
        return;
      }
      this.updateCdkStatus(
        `提取完成：${result.payload?.model || vehicle} · ${result.files?.length || 0} 个文件`,
      );
      await this.importExtractedBundle(result);
    } finally {
      if (button) button.disabled = false;
    }
  }

  async runExtractor() {
    const vehicle = this.state.extractVehicleId;
    if (!vehicle) {
      this.toasts.error('请先导入官方范本以确定载具');
      return;
    }
    const command = this.el.extractCommand?.value.trim() || '';
    if (!this.state.cdkSettings?.executable) {
      this.toasts.error('请先选择资产提取工具');
      return;
    }
    const isScript = /\.(bat|cmd)$/i.test(
      this.state.cdkSettings.executable,
    );
    if (!command && !isScript) {
      this.toasts.error('请填写提取工具命令模板');
      return;
    }
    if (!this.state.cdkSettings?.gameDir) {
      this.toasts.error('请先选择战雷游戏目录');
      return;
    }
    if (!this.state.cdkSettings?.outputDir) {
      this.toasts.error('请先选择模型输出目录');
      return;
    }
    this.state.cdkSettings.commandTemplate = command;
    await window.desktop?.cdk?.saveSettings({
      commandTemplate: command,
      executable: this.state.cdkSettings.executable,
      gameDir: this.state.cdkSettings.gameDir,
      outputDir: this.state.cdkSettings.outputDir,
    });
    const button = this.el.extractRunBtn;
    if (button) button.disabled = true;
    this.updateCdkStatus(`正在提取 ${vehicle}，请稍候…`);
    try {
      const result = await window.desktop.cdk.run(vehicle);
      if (!result?.ok) {
        this.updateCdkStatus(`提取失败：${result?.error || '未知错误'}`);
        this.toasts.error(`提取失败：${result?.error || '未知错误'}`, 7000);
        return;
      }
      this.updateCdkStatus(`提取完成：${result.modelPath}`);
      await this.importExtractedBundle(result);
    } finally {
      if (button) button.disabled = false;
    }
  }

  async importExtractedBundle(result) {
    const files = (result.files || []).map(
      (file) =>
        new File([file.data], file.name, {
          type: /\.(obj|mtl|gltf)$/i.test(file.name)
            ? 'text/plain'
            : /\.(glb|bin)$/i.test(file.name)
              ? 'application/octet-stream'
              : 'application/octet-stream',
        }),
    );
    this.state.cdkWatching = false;
    await window.desktop?.cdk?.stopWatch();
    this.updateCdkUI();
    closeDialog(this.el.cdkDialog);
    this.state.skipCoverageMaskForImport = true;
    try {
      await this.handleModelImport(files);
    } finally {
      this.state.skipCoverageMaskForImport = false;
    }
  }

  async importCdkObject(modelPath) {
    if (this.state.busy || this.state.importing) {
      this.toasts.show('当前正在导入模型，提取输出稍后重试', 'info', 3000);
      return;
    }
    this.updateCdkStatus(`发现模型：${modelPath}`);
    const result = await window.desktop?.cdk?.readBundle(modelPath);
    if (!result?.ok) {
      this.toasts.error(`模型读取失败：${result?.error || '未知错误'}`);
      return;
    }
    await this.importExtractedBundle(result);
  }

  bindCdkControls() {
    this.el.cdkExtractBtn?.addEventListener('click', () => this.openCdkDialog());
    this.el.emptyCdkExtractBtn?.addEventListener('click', () => this.openCdkDialog());
    this.el.cdkChooseExe?.addEventListener('click', () => this.chooseCdkExecutable());
    this.el.cdkChooseOutput?.addEventListener('click', () => this.chooseCdkOutput());
    this.el.extractChooseGame?.addEventListener('click', () => this.chooseExtractorGame());
    this.el.cdkChooseTemplate?.addEventListener('click', () => {
      this.el.cdkTemplateInput?.click();
    });
    this.el.cdkLaunchBtn?.addEventListener('click', () => this.launchBuiltinExtractor());
    this.el.cdkWatchBtn?.addEventListener('click', () => this.toggleCdkWatch());
    this.el.extractRunBtn?.addEventListener('click', () => this.runAutoExtractor());
    this.el.extractCommand?.addEventListener('change', () => {
      this.state.cdkSettings.commandTemplate = this.el.extractCommand.value;
      window.desktop?.cdk?.saveSettings({
        commandTemplate: this.state.cdkSettings.commandTemplate,
      });
    });
    this.el.cdkManualImportBtn?.addEventListener('click', () => {
      this.el.cdkManualInput?.click();
    });
    this.el.cdkTemplateInput?.addEventListener('change', async () => {
      const input = this.el.cdkTemplateInput;
      const files = [...(input.files || [])];
      input.value = '';
      if (!files.length) return;
      const imported = await this.importTankTemplateFiles(files);
      if (imported) {
        const profile = this.state.tankTemplateProfile;
        this._cdkPendingTemplate = profile ? { profile } : null;
        this.state.extractVehicleId = this.deriveVehicleId(profile);
        if (this.el.cdkTemplatePath) {
          this.el.cdkTemplatePath.textContent = profile?.folder || '已添加';
        }
        if (this.el.extractVehicleId) {
          this.el.extractVehicleId.textContent =
            this.state.extractVehicleId || '未确定';
        }
        this.updateCdkStatus(
          `官方范本已应用：${profile?.folder || ''} · 载具 ${this.state.extractVehicleId || '未识别'}`,
        );
      }
    });
    this.el.cdkManualInput?.addEventListener('change', async () => {
      const input = this.el.cdkManualInput;
      const files = [...(input.files || [])];
      input.value = '';
      if (!files.length) return;
      closeDialog(this.el.cdkDialog);
      await this.handleModelImport(files);
    });
    if (window.desktop?.cdk) {
      this._cdkUnsubscribe = window.desktop.cdk.onObjDetected((objPath) => {
        this.importCdkObject(objPath);
      });
    }
    if (window.desktop?.extractor) {
      this._extractorProgressUnsubscribe = window.desktop.extractor.onProgress(
        ({ received, total }) => {
          const percent = total ? Math.min(100, (received / total) * 100) : 0;
          if (this.el.extractorProgressText) {
            this.el.extractorProgressText.textContent =
              `正在下载内置提取器 ${percent.toFixed(0)}% · ${formatBytes(received)} / ${formatBytes(total)}`;
          }
        },
      );
    }
  }

  async autoEnsureExtractor() {
    if (!window.desktop?.extractor || this.state.extractorInstalling) return;
    const status = await window.desktop.extractor.status();
    if (status?.installed) {
      this.state.extractorInstalled = true;
      return;
    }
    this.state.extractorInstalling = true;
    this.updateCdkStatus('首次启动：正在自动下载内置 Dagor Asset Explorer…');
    this.toasts.show('正在后台下载内置提取器，完成后即可直接使用', 'info', 5000);
    try {
      const result = await window.desktop.extractor.ensure();
      if (!result?.ok) {
        this.updateCdkStatus(
          `内置提取器自动下载失败：${result?.error || '未知错误'}`,
        );
        this.toasts.error(
          `内置提取器自动下载失败：${result?.error || '未知错误'}；可稍后手动重试`,
          8000,
        );
        return;
      }
      this.state.extractorInstalled = true;
      this.updateCdkStatus('内置 Dagor Asset Explorer 已自动安装');
      this.toasts.success('内置提取器已自动安装', 4000);
      if (this.el.extractorProgressText) {
        this.el.extractorProgressText.textContent =
          `内置提取器已安装 · ${formatBytes(result.size)}`;
      }
      await this.refreshExtractorStatus();
    } catch (error) {
      this.updateCdkStatus(`内置提取器自动下载失败：${error.message || error}`);
    } finally {
      this.state.extractorInstalling = false;
    }
  }

  bindFileControls() {
    this.bindCdkControls();
    this.el.saveProjectBtn?.addEventListener('click', () => this.saveProject());
    this.el.openProjectBtn?.addEventListener('click', () => {
      if (!this.state.busy) this.el.projectFileInput?.click();
    });
    this.el.emptyOpenProjectBtn?.addEventListener('click', () => {
      if (!this.state.busy) this.el.projectFileInput?.click();
    });
    this.el.projectFileInput?.addEventListener('change', async () => {
      const file = this.el.projectFileInput.files?.[0];
      this.el.projectFileInput.value = '';
      if (file) await this.handleProjectOpen(file);
    });
    this.el.quickSavePngBtn?.addEventListener('click', () => this.quickSavePng());
    this.el.quickSaveGlbBtn?.addEventListener('click', () => this.openExportDialog('glb'));
    this.el.quickExportBtn?.addEventListener('click', () => this.openExportDialog());
    this.el.importZipBtn?.addEventListener('click', () => this.requestModelImport());
    this.el.importFolderBtn?.addEventListener('click', () => {
      if (!this.state.busy) this.el.modelFolderInput?.click();
    });
    this.el.modelFolderInput?.addEventListener('change', async () => {
      const files = Array.from(this.el.modelFolderInput.files || []);
      this.el.modelFolderInput.value = '';
      if (files.length) await this.handleModelImport(files);
    });
    this.el.exitAppBtn?.addEventListener('click', () => this.requestExit());
    this.updateFilePanel();
  }

  bindPartControls() {
    this.el.partList?.addEventListener('click', (event) => {
      const groupToggle = event.target.closest('[data-part-group-toggle]');
      if (groupToggle) {
        event.preventDefault();
        event.stopPropagation();
        const id = groupToggle.dataset.partGroupToggle;
        if (!this.state.collapsedPartGroups) this.state.collapsedPartGroups = new Set();
        if (this.state.collapsedPartGroups.has(id)) this.state.collapsedPartGroups.delete(id);
        else this.state.collapsedPartGroups.add(id);
        this.renderPartList();
        return;
      }
      const groupEye = event.target.closest('[data-part-group-eye]');
      if (groupEye) {
        event.preventDefault();
        event.stopPropagation();
        this.togglePartGroupVisibility(groupEye.dataset.partGroupEye);
        return;
      }
      const groupCheck = event.target.closest('[data-part-group-check]');
      if (groupCheck) {
        event.preventDefault();
        event.stopPropagation();
        this.togglePartGroupSelection(groupCheck.dataset.partGroupCheck);
        return;
      }
      const eye = event.target.closest('[data-part-eye]');
      if (eye) {
        event.preventDefault();
        event.stopPropagation();
        this.togglePartHidden(Number(eye.dataset.partEye));
        return;
      }
      const checkbox = event.target.closest('[data-part-check]');
      if (checkbox) {
        event.stopPropagation();
        this.togglePartSelected(Number(checkbox.dataset.partCheck));
        return;
      }
      const row = event.target.closest('[data-part-id]');
      if (!row) return;
      this.selectPart(Number(row.dataset.partId), {
        additive: event.ctrlKey || event.metaKey || event.shiftKey,
      });
    });
    this.el.partSearch?.addEventListener('input', () => {
      this.state.partFilter = this.el.partSearch.value || '';
      this.renderPartList();
      this.applyPartFilter();
    });
    this.el.partCategorySelect?.addEventListener('change', () => {
      this.state.partCategoryFilter = this.el.partCategorySelect.value || 'all';
      this.renderPartList();
      this.applyPartFilter();
    });
    this.el.partSelectAllBtn?.addEventListener('click', () => this.selectAllVisibleParts());
    this.el.partClearSelectionBtn?.addEventListener('click', () => this.clearPartSelection());
    this.el.partHideSelectedBtn?.addEventListener('click', () => this.hideSelectedParts());
    this.el.partIsolateBtn?.addEventListener('click', () => this.isolateSelectedParts());
    this.el.partBoxBtn?.addEventListener('click', () => this.setPartBoxSelect(!this.state.partBoxSelecting));
    this.el.partLockBtn?.addEventListener('click', () => this.togglePartSelectionLock());
    this.bindPartBoxSelect();
    this.el.partHideCategoryBtn?.addEventListener('click', () => {
      this.hidePartCategory(this.state.partCategoryFilter || 'all');
    });
    this.el.partShowAllBtn?.addEventListener('click', () => this.showAllParts());
    this.el.partClearBtn?.addEventListener('click', () => this.clearPartSelection());
    this.el.partPickBtn?.addEventListener('click', () => {
      this.setPartPicking(!this.state.partPicking);
    });
    this.renderPartList();
  }

  showAssetDragGhost(assetId, clientX, clientY) {
    const ghost = this.el.assetDragGhost;
    if (!ghost) return;
    const asset = this.assetLibrary?.assetById(assetId);
    if (!asset) {
      this.hideAssetDragGhost();
      return;
    }
    const image = ghost.querySelector('img');
    if (image && image.getAttribute('src') !== asset.src) {
      image.setAttribute('src', asset.src);
    }
    const size = Math.max(36, Math.min(180, this.state.brush.size));
    ghost.style.width = `${size}px`;
    ghost.style.left = `${clientX}px`;
    ghost.style.top = `${clientY}px`;
    ghost.hidden = false;
  }

  hideAssetDragGhost() {
    const ghost = this.el.assetDragGhost;
    if (ghost) ghost.hidden = true;
  }

  setPartPicking(value) {
    if (value && this.state.partSelectionLocked) {
      this.toasts.show('部件选区已锁定，先解锁再拾取', 'info', 2200);
      return;
    }
    this.state.partPicking = Boolean(value);
    if (this.state.partPicking) this.setPartBoxSelect(false);
    this.el.partPickBtn?.classList.toggle('is-active', this.state.partPicking);
    this.viewer?.canvas.classList.toggle('is-part-picking', this.state.partPicking);
    if (this.state.partPicking) {
      this.toasts.show(
        '点击替换选择 · Shift/Ctrl 追加 · 再点已选部件取消 · Esc 完成',
        'info',
        3600,
      );
    }
  }

  setPartBoxSelect(value) {
    if (value && this.state.partSelectionLocked) {
      this.toasts.show('部件选区已锁定，先解锁再框选', 'info', 2200);
      return;
    }
    this.state.partBoxSelecting = Boolean(value);
    if (this.state.partBoxSelecting) this.setPartPicking(false);
    this.el.partBoxBtn?.classList.toggle('is-active', this.state.partBoxSelecting);
    this.viewer?.canvas.classList.toggle('is-part-boxing', this.state.partBoxSelecting);
    if (this.state.partBoxSelecting) {
      this.toasts.show('在模型上拖出选框，松开后选中框内部件', 'info', 3000);
    }
  }

  togglePartSelectionLock() {
    this.state.partSelectionLocked = !this.state.partSelectionLocked;
    this.el.partLockBtn?.classList.toggle('is-active', this.state.partSelectionLocked);
    if (this.el.partLockBtn) {
      this.el.partLockBtn.textContent = this.state.partSelectionLocked
        ? '解锁选区'
        : '锁定选区';
    }
    if (this.state.partSelectionLocked) {
      this.setPartPicking(false);
      this.setPartBoxSelect(false);
    }
    this.toasts.show(
      this.state.partSelectionLocked
        ? '部件选区已锁定，点击/框选不会改变选择'
        : '部件选区已解锁',
      'info',
      2400,
    );
  }

  bindPartBoxSelect() {
    const canvas = this.viewer?.canvas;
    if (!canvas) return;
    let start = null;
    const overlay = this.el.partBoxOverlay;
    const stageRect = () => this.el.stage?.getBoundingClientRect() || canvas.getBoundingClientRect();
    const update = (event) => {
      if (!start) return;
      const rect = stageRect();
      const left = Math.min(start.x, event.clientX) - rect.left;
      const top = Math.min(start.y, event.clientY) - rect.top;
      const width = Math.abs(event.clientX - start.x);
      const height = Math.abs(event.clientY - start.y);
      if (!overlay) return;
      overlay.hidden = false;
      overlay.style.left = `${left}px`;
      overlay.style.top = `${top}px`;
      overlay.style.width = `${width}px`;
      overlay.style.height = `${height}px`;
    };
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (!this.state.partBoxSelecting || event.button !== 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        start = { x: event.clientX, y: event.clientY };
        this.viewer.controls.enabled = false;
        canvas.setPointerCapture?.(event.pointerId);
        update(event);
      },
      true,
    );
    window.addEventListener('pointermove', (event) => {
      if (!start) return;
      event.preventDefault();
      update(event);
    });
    window.addEventListener('pointerup', (event) => {
      if (!start) return;
      const begin = start;
      start = null;
      if (overlay) overlay.hidden = true;
      this.viewer.controls.enabled = true;
      const width = Math.abs(event.clientX - begin.x);
      const height = Math.abs(event.clientY - begin.y);
      if (width < 6 || height < 6) return;
      this.selectPartsInBox(
        {
          left: Math.min(begin.x, event.clientX),
          right: Math.max(begin.x, event.clientX),
          top: Math.min(begin.y, event.clientY),
          bottom: Math.max(begin.y, event.clientY),
        },
        event.ctrlKey || event.metaKey || event.shiftKey,
      );
    });
  }

  selectPartsInBox(box, additive = false) {
    const parts = this.state.modelData?.parts || [];
    const camera = this.viewer?.camera;
    const mesh = this.viewer?.mesh;
    if (!camera || !mesh) return;
    const projected = [];
    const world = new THREE.Vector3();
    const canvasRect = this.viewer.canvas.getBoundingClientRect();
    for (const part of parts) {
      if (!part.bounds?.center) continue;
      if (this.state.hiddenPartIds?.has(part.id)) continue;
      world.set(part.bounds.center.x, part.bounds.center.y, part.bounds.center.z);
      mesh.localToWorld(world);
      world.project(camera);
      const screenX = canvasRect.left + ((world.x + 1) / 2) * canvasRect.width;
      const screenY = canvasRect.top + ((1 - world.y) / 2) * canvasRect.height;
      if (
        screenX >= box.left &&
        screenX <= box.right &&
        screenY >= box.top &&
        screenY <= box.bottom
      ) {
        projected.push(part.id);
      }
    }
    if (!projected.length) {
      this.toasts.show('框选范围内没有部件，请扩大选框', 'info', 2200);
      return;
    }
    const next = additive ? new Set(this.state.selectedPartIds) : new Set();
    for (const id of projected) next.add(id);
    this.state.selectedPartIds = next;
    this.state.activePartId = projected[0];
    this.viewer.setPartHighlights(this.state.modelData.faceParts, next);
    this.renderPartList();
    this.toasts.show(`框选 ${projected.length} 个部件`, 'info', 2200);
  }

  bindPartPicking() {
    this.viewer?.canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (!this.state.partPicking || event.button !== 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const faceParts = this.state.modelData?.faceParts;
        const hidden = this.state.hiddenPartIds;
        const hit = this.viewer.getIntersection(
          event.clientX,
          event.clientY,
          (faceIndex) => !faceParts || !hidden?.has(faceParts[faceIndex]),
        );
        const partId =
          hit?.object?.userData?.partId ??
          (hit?.point ? this.resolvePartAtPoint(hit.point) : null);
        if (partId == null) {
          this.toasts.show('没有点中部件，请再试一次', 'info', 2200);
          return;
        }
        this.selectPart(partId, {
          additive:
            event.ctrlKey || event.metaKey || event.shiftKey || event.altKey,
        });
      },
      true,
    );
  }

  resolvePartAtPoint(worldPoint) {
    const mesh = this.viewer?.mesh;
    const parts = this.state.modelData?.parts || [];
    if (!mesh || !worldPoint) return null;
    const local = mesh.worldToLocal(worldPoint.clone());
    let bestId = null;
    let bestVolume = Infinity;
    for (const part of parts) {
      const bounds = part.bounds;
      if (!bounds?.min || !bounds?.max) continue;
      const size = bounds.size || { x: 0, y: 0, z: 0 };
      const eps = Math.max(0.0005, Math.max(size.x, size.y, size.z) * 0.04);
      if (
        local.x >= bounds.min.x - eps &&
        local.x <= bounds.max.x + eps &&
        local.y >= bounds.min.y - eps &&
        local.y <= bounds.max.y + eps &&
        local.z >= bounds.min.z - eps &&
        local.z <= bounds.max.z + eps
      ) {
        const volume = Math.max(1e-8, size.x * size.y * size.z);
        if (volume < bestVolume) {
          bestVolume = volume;
          bestId = part.id;
        }
      }
    }
    return bestId;
  }

  renderPartList() {
    const list = this.el.partList;
    if (!list) return;
    const parts = (this.state.modelData?.parts || []).filter((part) => part.faceCount > 0);
    const hidden = this.state.hiddenPartIds || new Set();
    const selected = this.state.selectedPartIds || new Set();
    const filter = String(this.state.partFilter || '').trim().toLowerCase();
    const categoryFilter = this.state.partCategoryFilter || 'all';
    const categoryCounts = new Map();
    for (const part of parts) {
      const category = part.category || 'other';
      categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
    }

    if (this.el.partCategorySelect) {
      const options = [
        `<option value="all">全部类型 · ${parts.length}</option>`,
        ...PART_CATEGORIES.filter((item) => categoryCounts.get(item.id)).map(
          (item) =>
            `<option value="${item.id}">${item.label} · ${categoryCounts.get(item.id)}</option>`,
        ),
      ];
      this.el.partCategorySelect.innerHTML = options.join('');
      const nextCategory =
        categoryFilter === 'all' || categoryCounts.has(categoryFilter)
          ? categoryFilter
          : 'all';
      this.state.partCategoryFilter = nextCategory;
      this.el.partCategorySelect.value = nextCategory;
    }

    const filtered = parts.filter((part) => {
      if (categoryFilter !== 'all' && (part.category || 'other') !== categoryFilter) {
        return false;
      }
      return !filter || part.name.toLowerCase().includes(filter);
    });
    const active = parts.find((part) => part.id === this.state.activePartId) || null;
    const hiddenCount = parts.filter((part) => hidden.has(part.id)).length;
    if (this.el.partCurrent) {
      this.el.partCurrent.textContent =
        selected.size > 1
          ? `已选 ${selected.size} 个部件`
          : active
            ? `${active.name} · ${formatNumber(active.faceCount)} 面`
            : hiddenCount
              ? `全部部件 · 已隐藏 ${hiddenCount}`
              : '全部部件';
    }
    if (this.el.partVisibleCount) {
      this.el.partVisibleCount.textContent = `${filtered.length} / ${parts.length}`;
    }
    if (this.el.partPickBtn) this.el.partPickBtn.disabled = !parts.length;
    if (this.el.partShowAllBtn) {
      this.el.partShowAllBtn.disabled = hiddenCount === 0;
      this.el.partShowAllBtn.textContent = hiddenCount
        ? `显示全部 (${hiddenCount})`
        : '显示全部';
    }
    if (this.el.partHideCategoryBtn) {
      const cat = categoryInfo(categoryFilter);
      this.el.partHideCategoryBtn.disabled = !parts.length;
      this.el.partHideCategoryBtn.textContent =
        categoryFilter === 'all' ? '隐藏全部' : `隐藏${cat.label}`;
    }
    if (!parts.length) {
      list.innerHTML = '<div class="layer-empty">此模型没有可选择的部件</div>';
      return;
    }
    if (!filtered.length) {
      list.innerHTML = '<div class="layer-empty">没有匹配的部件</div>';
      return;
    }
    const useCollections = Boolean(this.state.modelData?.blenderCollections?.length);
    const groups = new Map();
    for (const part of filtered) {
      const id = useCollections
        ? part.blenderCollection || 'Collection'
        : part.category || 'other';
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(part);
    }
    const ordered = useCollections
      ? [...groups.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, items]) => ({
            id,
            label: id,
            color: categoryInfo(items[0]?.category || 'other').color,
            items: [...items].sort((a, b) => a.name.localeCompare(b.name)),
          }))
      : PART_CATEGORIES.filter((item) => groups.has(item.id)).map((item) => ({
          id: item.id,
          label: item.label,
          color: item.color,
          items: [...groups.get(item.id)].sort((a, b) =>
            a.name.localeCompare(b.name),
          ),
        }));
    const rootLabel = useCollections ? 'Scene Collection' : 'Collection';
    const rows = [
      `<div class="outliner-root"><span class="outliner-arrow">▾</span>${icon('folderOpen', 12)}<b>场景集合</b><small>${rootLabel}</small></div>`,
      `<div class="outliner-root outliner-collection"><span class="outliner-arrow">▾</span>${icon('folderOpen', 12)}<b>Collection</b><small>${filtered.length} 个对象</small></div>`,
    ];
    for (const category of ordered) {
      const items = category.items;
      const collapsed = this.state.collapsedPartGroups?.has(category.id);
      const allHidden = items.every((part) => hidden.has(part.id));
      const allSelected = items.every((part) => selected.has(part.id));
      rows.push(`
        <div class="outliner-group" data-part-group="${category.id}">
          <button class="outliner-arrow" data-part-group-toggle="${category.id}" title="展开/折叠">${collapsed ? '▸' : '▾'}</button>
          <span class="outliner-icon" style="--part-color:${category.color}">${icon('folderOpen', 12)}</span>
          <b>${category.label}</b>
          <small>${items.length}</small>
          <input type="checkbox" class="part-row-check" data-part-group-check="${category.id}" ${allSelected ? 'checked' : ''} title="选择整组" />
          <button class="part-eye" data-part-group-eye="${category.id}" title="${allHidden ? '显示整组' : '隐藏整组'}">${icon(allHidden ? 'eyeOff' : 'eye', 12)}</button>
        </div>`);
      if (collapsed) continue;
      for (const part of items) {
        const isHidden = hidden.has(part.id);
        const isSelected = selected.has(part.id);
        rows.push(`
          <div class="part-row outliner-object${isSelected || part.id === this.state.activePartId ? ' is-active' : ''}${isHidden ? ' is-part-hidden' : ''}" data-part-id="${part.id}" title="${escapeHtml(part.name)}">
            <span class="outliner-arrow-spacer"></span>
            <span class="outliner-icon outliner-mesh-icon" style="--part-color:${category.color}">${icon('box', 11)}</span>
            <span class="outliner-name">${escapeHtml(part.name)}</span>
            <span class="part-row-faces">${formatNumber(part.faceCount)} 面</span>
            <input type="checkbox" class="part-row-check" data-part-check="${part.id}" ${isSelected ? 'checked' : ''} title="选择此对象" />
            <button class="part-eye" data-part-eye="${part.id}" title="${isHidden ? '显示此部件' : '隐藏此部件'}">${icon(isHidden ? 'eyeOff' : 'eye', 12)}</button>
          </div>`);
      }
    }
    list.innerHTML = rows.join('');
    this.queueBlenderVisibilitySync();
  }

  partGroupParts(categoryId) {
    const model = this.state.modelData;
    if (String(categoryId).startsWith('name:')) {
      const prefix = String(categoryId).slice(5);
      return (model?.parts || []).filter((part) => {
        if (!part.faceCount) return false;
        const hash = part.name.lastIndexOf('#');
        const partPrefix = hash > 0 ? part.name.slice(0, hash) : '';
        return partPrefix === prefix;
      });
    }
    const useCollections = Boolean(model?.blenderCollections?.length);
    return (model?.parts || []).filter(
      (part) =>
        part.faceCount > 0 &&
        !this.state.hiddenPartIds?.has(part.id) &&
        (useCollections
          ? (part.blenderCollection || 'Collection') === categoryId
          : (part.category || 'other') === categoryId),
    );
  }

  togglePartGroupVisibility(categoryId) {
    const items = this.partGroupParts(categoryId);
    if (!items.length) return;
    const allHidden = items.every((part) => this.state.hiddenPartIds.has(part.id));
    for (const part of items) {
      if (allHidden) this.state.hiddenPartIds.delete(part.id);
      else this.state.hiddenPartIds.add(part.id);
    }
    this.syncPartVisibility();
    this.renderPartList();
    this.toasts.show(
      `${allHidden ? '已显示' : '已隐藏'}「${categoryInfo(categoryId).label}」${items.length} 个对象`,
      'info',
      2000,
    );
  }
  togglePartGroupSelection(categoryId) {
    const items = this.partGroupParts(categoryId);
    if (!items.length) return;
    if (!this.state.selectedPartIds) this.state.selectedPartIds = new Set();
    const allSelected = items.every((part) => this.state.selectedPartIds.has(part.id));
    for (const part of items) {
      if (allSelected) this.state.selectedPartIds.delete(part.id);
      else if (!this.state.hiddenPartIds.has(part.id)) this.state.selectedPartIds.add(part.id);
    }
    if (this.state.selectedPartIds.size) {
      this.state.activePartId = [...this.state.selectedPartIds][0];
      this.viewer?.setPartHighlights(this.state.modelData.faceParts, this.state.selectedPartIds);
    } else {
      this.state.activePartId = null;
      this.viewer?.clearPartHighlight();
    }
    this.renderPartList();
  }

  togglePartHidden(partId) {
    const part = this.state.modelData?.parts?.find((entry) => entry.id === partId);
    if (!part) return;
    if (this.state.hiddenPartIds.has(partId)) {
      this.state.hiddenPartIds.delete(partId);
    } else {
      this.state.hiddenPartIds.add(partId);
      this.state.selectedPartIds?.delete(partId);
      if (this.state.activePartId === partId) this.state.activePartId = null;
    }
    this.syncPartVisibility();
    this.toasts.show(
      `${this.state.hiddenPartIds.has(partId) ? '已隐藏' : '已显示'}「${part.name}」`,
      'info',
      1800,
    );
  }

  hidePartCategory(categoryId) {
    const parts = (this.state.modelData?.parts || []).filter(
      (part) =>
        part.faceCount > 0 &&
        (categoryId === 'all' || (part.category || 'other') === categoryId),
    );
    if (!parts.length) return;
    for (const part of parts) this.state.hiddenPartIds.add(part.id);
    this.syncPartVisibility();
    const label = categoryId === 'all' ? '全部部件' : categoryInfo(categoryId).label;
    this.toasts.show(`已隐藏${label}（${parts.length} 个）`, 'info', 2200);
  }

  showAllParts() {
    const hadFilter =
      (this.state.partCategoryFilter || 'all') !== 'all' ||
      Boolean(String(this.state.partFilter || '').trim()) ||
      Boolean(this.state.filterHiddenPartIds?.size);
    if (!this.state.hiddenPartIds.size && !hadFilter) return;
    this.state.hiddenPartIds.clear();
    this.state.filterHiddenPartIds = new Set();
    this.state.partFilter = '';
    this.state.partCategoryFilter = 'all';
    if (this.el.partSearch) this.el.partSearch.value = '';
    if (this.el.partCategorySelect) this.el.partCategorySelect.value = 'all';
    this.syncPartVisibility();
    this.renderPartList();
    this.toasts.show('已显示全部部件', 'info', 1800);
  }

  applyPartFilter() {
    // Blender-outliner behaviour: filtering narrows the list only. It must not
    // hide the rest of the model; visibility is controlled by eye toggles.
    this.state.filterHiddenPartIds = new Set();
    this.syncPartVisibility();
  }

  queueBlenderVisibilitySync() {
    if (!this.state.blenderScenePath || !window.desktop?.blender?.syncScene) return;
    clearTimeout(this._blenderHideTimer);
    this._blenderHideTimer = setTimeout(async () => {
      const parts = this.state.modelData?.parts || [];
      const hidden = parts
        .filter((part) => this.state.hiddenPartIds?.has(part.id))
        .map((part) => part.name);
      const selected = parts
        .filter((part) => this.state.selectedPartIds?.has(part.id))
        .map((part) => part.name);
      try {
        await window.desktop.blender.syncScene({
          scenePath: this.state.blenderScenePath,
          hidden,
          selected,
          transform: this.readModelTransform(),
        });
      } catch (error) {
        console.warn('[HANGAR] Blender scene sync failed:', error);
      }
    }, 350);
  }

  syncPartVisibility() {
    const hidden = new Set([
      ...(this.state.hiddenPartIds || []),
      ...(this.state.filterHiddenPartIds || []),
    ]);
    this.viewer?.setPartVisibility(hidden, this.state.modelData?.faceParts);
    for (const id of hidden) this.state.selectedPartIds?.delete(id);
    if (!this.state.selectedPartIds?.size) this.viewer?.clearPartHighlight();
    this.rebuildDecals();
    this.renderDecalObjects();
    this.hideDecalPreview();
    this.queueBlenderVisibilitySync();
    if (
      this.state.activePartId != null &&
      (this.state.hiddenPartIds.has(this.state.activePartId) ||
        this.state.filterHiddenPartIds?.has(this.state.activePartId))
    ) {
      this.state.activePartId = null;
      this.viewer?.clearPartHighlight();
    }
    this.renderPartList();
  }

  selectPart(partId, { additive = false } = {}) {
    if (this.state.partSelectionLocked) {
      this.toasts.show('部件选区已锁定，先解锁再修改选择', 'info', 1800);
      return;
    }
    const part = this.state.modelData?.parts?.find((entry) => entry.id === partId);
    if (!part) return;
    if (this.state.hiddenPartIds?.has(partId)) {
      this.toasts.show('该部件已隐藏，先点眼睛显示后再绘制', 'info', 2200);
      return;
    }
    if (!this.state.selectedPartIds) this.state.selectedPartIds = new Set();
    if (additive) {
      if (this.state.selectedPartIds.has(partId)) {
        this.state.selectedPartIds.delete(partId);
      } else {
        this.state.selectedPartIds.add(partId);
      }
    } else {
      this.state.selectedPartIds.clear();
      this.state.selectedPartIds.add(partId);
    }
    if (this.state.selectedPartIds.size) {
      this.state.activePartId = this.state.selectedPartIds.has(partId)
        ? partId
        : [...this.state.selectedPartIds][0];
      this.viewer?.setPartHighlights(
        this.state.modelData.faceParts,
        this.state.selectedPartIds,
      );
    } else {
      this.state.activePartId = null;
      this.viewer?.clearPartHighlight();
    }
    this.renderPartList();
    requestAnimationFrame(() => {
      this.el.partList
        ?.querySelector('.part-row.is-active')
        ?.scrollIntoView({ block: 'nearest' });
    });
    this.toasts.show(
      this.state.selectedPartIds.size > 1
        ? `已选择 ${this.state.selectedPartIds.size} 个部件 · 绘制作用于所选部件`
        : `已选择部件「${part.name}」· 仅在该部件上绘制`,
      'info',
      2600,
    );
  }

  selectPartComponent(partId, { additive = false } = {}) {
    if (this.state.partSelectionLocked) {
      this.toasts.show('部件选区已锁定，先解锁再修改选择', 'info', 1800);
      return;
    }
    const parts = this.state.modelData?.parts || [];
    const part = parts.find((entry) => entry.id === partId);
    if (!part) return;
    const root = part.name.split('#')[0];
    const componentIds = parts
      .filter((entry) => entry.name.split('#')[0] === root)
      .map((entry) => entry.id);
    if (!this.state.selectedPartIds) this.state.selectedPartIds = new Set();
    if (additive) {
      const allSelected = componentIds.every((id) => this.state.selectedPartIds.has(id));
      for (const id of componentIds) {
        if (allSelected) this.state.selectedPartIds.delete(id);
        else if (!this.state.hiddenPartIds.has(id)) this.state.selectedPartIds.add(id);
      }
    } else {
      this.state.selectedPartIds = new Set(
        componentIds.filter((id) => !this.state.hiddenPartIds.has(id)),
      );
    }
    if (this.state.selectedPartIds.size) {
      this.state.activePartId = componentIds.find((id) =>
        this.state.selectedPartIds.has(id),
      );
      this.viewer?.setPartHighlights(
        this.state.modelData.faceParts,
        this.state.selectedPartIds,
      );
    } else {
      this.state.activePartId = null;
      this.viewer?.clearPartHighlight();
    }
    this.renderPartList();
    this.toasts.show(
      `已选择组件「${root}」· ${componentIds.length} 个 Blender 对象`,
      'info',
      2600,
    );
  }

  togglePartSelected(partId) {
    if (this.state.partSelectionLocked) {
      this.toasts.show('部件选区已锁定，先解锁再修改选择', 'info', 1800);
      return;
    }
    if (!this.state.selectedPartIds) this.state.selectedPartIds = new Set();
    if (this.state.selectedPartIds.has(partId)) {
      this.state.selectedPartIds.delete(partId);
    } else {
      if (!this.state.hiddenPartIds?.has(partId)) this.state.selectedPartIds.add(partId);
    }
    if (this.state.selectedPartIds.size) {
      this.state.activePartId = [...this.state.selectedPartIds][0];
      this.viewer?.setPartHighlights(
        this.state.modelData.faceParts,
        this.state.selectedPartIds,
      );
    } else {
      this.state.activePartId = null;
      this.viewer?.clearPartHighlight();
    }
    this.renderPartList();
  }

  selectAllVisibleParts() {
    const parts = (this.state.modelData?.parts || []).filter((part) => part.faceCount > 0);
    const filter = String(this.state.partFilter || '').trim().toLowerCase();
    const category = this.state.partCategoryFilter || 'all';
    const visible = parts.filter((part) => {
      if (category !== 'all' && (part.category || 'other') !== category) return false;
      return !filter || part.name.toLowerCase().includes(filter);
    });
    this.state.selectedPartIds = new Set(
      visible.filter((part) => !this.state.hiddenPartIds.has(part.id)).map((part) => part.id),
    );
    this.state.activePartId = visible.length ? visible[0].id : null;
    if (this.state.activePartId != null) {
      this.viewer?.setPartHighlights(
        this.state.modelData.faceParts,
        this.state.selectedPartIds,
      );
    } else {
      this.viewer?.clearPartHighlight();
    }
    this.renderPartList();
    this.toasts.show(`已选择 ${this.state.selectedPartIds.size} 个部件`, 'info', 2000);
  }

  hideSelectedParts() {
    if (!this.state.selectedPartIds?.size) return;
    const count = this.state.selectedPartIds.size;
    for (const id of this.state.selectedPartIds) this.state.hiddenPartIds.add(id);
    this.state.selectedPartIds.clear();
    this.state.activePartId = null;
    this.viewer?.clearPartHighlight();
    this.state.selectedPartIds.clear();
    this.state.activePartId = null;
    this.viewer?.clearPartHighlight();
    this.syncPartVisibility();
    this.toasts.show(`已隐藏 ${count} 个部件`, 'info', 2000);
  }

  isolateSelectedParts() {
    if (!this.state.selectedPartIds?.size) {
      this.toasts.show('请先选择部件', 'info', 1800);
      return;
    }
    const parts = this.state.modelData?.parts || [];
    this.state.hiddenPartIds = new Set(
      parts
        .filter((part) => !this.state.selectedPartIds.has(part.id))
        .map((part) => part.id),
    );
    this.syncPartVisibility();
    this.toasts.show(
      `仅显示 ${this.state.selectedPartIds.size} 个选中部件，点“显示全部”恢复`,
      'info',
      2600,
    );
  }

  clearPartSelection() {
    if (this.state.activePartId == null && !this.state.selectedPartIds?.size) return;
    this.state.activePartId = null;
    this.state.selectedPartIds = new Set();
    this.viewer?.clearPartHighlight();
    this.renderPartList();
    this.toasts.show('已恢复全模型绘制', 'info', 2200);
  }

  resetPartSelectionForModel() {
    this.state.activePartId = null;
    this.state.partFilter = '';
    this.state.partCategoryFilter = 'all';
    this.state.hiddenPartIds = new Set();
    this.state.filterHiddenPartIds = new Set();
    this.state.selectedPartIds = new Set();
    this.setPartPicking(false);
    if (this.el.partSearch) this.el.partSearch.value = '';
    if (this.el.partCategorySelect) this.el.partCategorySelect.value = 'all';
    this.viewer?.clearPartHighlight();
    this.renderPartList();
  }

  readModelTransform() {
    const number = (key, fallback) => {
      const value = Number(this.el[key]?.value);
      return Number.isFinite(value) ? value : fallback;
    };
    return {
      location: [
        number('modelLocX', 0),
        number('modelLocY', 0),
        number('modelLocZ', 0),
      ],
      rotation: [
        number('modelRotX', 0),
        number('modelRotY', 0),
        number('modelRotZ', 0),
      ],
      scale: [
        number('modelScaleX', 1) || 1,
        number('modelScaleY', 1) || 1,
        number('modelScaleZ', 1) || 1,
      ],
    };
  }

  applyModelTransform() {
    if (!this.state.modelData || !this.viewer) return;
    const transform = this.readModelTransform();
    const snap = Number(this.el.modelSnapSelect?.value) || 0;
    if (snap > 0) {
      transform.location = transform.location.map((value) => Math.round(value / snap) * snap);
      transform.rotation = transform.rotation.map((value) => Math.round(value / 15) * 15);
      transform.scale = transform.scale.map((value) => Math.max(0.01, Math.round(value / snap) * snap));
      ['modelLocX', 'modelLocY', 'modelLocZ'].forEach((key, index) => {
        if (this.el[key]) this.el[key].value = String(transform.location[index]);
      });
      ['modelRotX', 'modelRotY', 'modelRotZ'].forEach((key, index) => {
        if (this.el[key]) this.el[key].value = String(transform.rotation[index]);
      });
      ['modelScaleX', 'modelScaleY', 'modelScaleZ'].forEach((key, index) => {
        if (this.el[key]) this.el[key].value = String(transform.scale[index]);
      });
    }
    this.viewer.setModelTransform(transform);
    this.applyViewportOverlays();
    this.queueBlenderVisibilitySync();
    this.markDirty(true);
  }

  resetModelTransform() {
    ['modelLocX', 'modelLocY', 'modelLocZ'].forEach((key) => {
      if (this.el[key]) this.el[key].value = '0';
    });
    ['modelRotX', 'modelRotY', 'modelRotZ'].forEach((key) => {
      if (this.el[key]) this.el[key].value = '0';
    });
    ['modelScaleX', 'modelScaleY', 'modelScaleZ'].forEach((key) => {
      if (this.el[key]) this.el[key].value = '1';
    });
    this.viewer?.setModelTransform({
      location: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    });
    this.applyViewportOverlays();
    this.markDirty(true);
  }

  applyViewportOverlays() {
    this.viewer?.setViewportOverlays({
      grid: this.el.overlayGrid?.checked !== false,
      axes: Boolean(this.el.overlayAxes?.checked),
      bounds: Boolean(this.el.overlayBounds?.checked),
    });
  }

  updateFilePanel() {
    if (!this.el.projectFileLabel) return;
    const hasModel = Boolean(this.state.modelData && this.state.layers);
    const locked = this.state.busy || this.state.projectSaving || this.state.projectLoading;
    if (this.el.saveProjectBtn) this.el.saveProjectBtn.disabled = !hasModel || locked;
    if (this.el.openProjectBtn) this.el.openProjectBtn.disabled = locked;
    if (this.el.quickSavePngBtn) this.el.quickSavePngBtn.disabled = !hasModel || locked;
    if (this.el.quickSaveGlbBtn) this.el.quickSaveGlbBtn.disabled = !hasModel || locked;
    if (this.el.quickExportBtn) this.el.quickExportBtn.disabled = !hasModel || locked;
    if (this.el.importZipBtn) this.el.importZipBtn.disabled = locked;
    if (this.el.importFolderBtn) this.el.importFolderBtn.disabled = locked;
    if (this.el.exitAppBtn) this.el.exitAppBtn.disabled = this.state.projectSaving || this.state.projectLoading;
    this.el.projectFileLabel.textContent = this.state.projectFileName || '未保存';
    this.el.projectFileLabel.title = this.state.projectFileName || '尚未保存工程';
    this.el.projectSavedAt.textContent = this.state.projectSavedAt
      ? new Date(this.state.projectSavedAt).toLocaleString('zh-CN', { hour12: false })
      : '—';
    this.el.projectSizeLabel.textContent = this.state.projectSize
      ? formatBytes(this.state.projectSize)
      : '—';
    if (this.state.panel === 'files') this.updatePanelHeader();
  }

  resetProjectFileState() {
    this.state.projectFileName = '';
    this.state.projectFileBase = '';
    this.state.projectSavedAt = null;
    this.state.projectSize = 0;
    this.updateFilePanel();
  }

  requestExit() {
    if (window.desktop?.quitApp) {
      window.desktop.quitApp().catch(() => window.close());
      return;
    }
    if (this.state.dirty && !window.confirm('当前工程尚未保存，确定关闭页面并丢弃修改吗？')) return;
    window.close();
    this.toasts.show('浏览器版本请直接关闭当前标签页', 'info', 4200);
  }

  requestImageImport() {
    if (this.state.busy) return;
    this.el.imageFileInput.click();
  }

  bindLayerControls() {
    this.el.addLayerBtn.addEventListener('click', () => {
      if (!this.state.layers || this.state.busy) return;
      this.state.layers.addLayer({ activate: true });
      this.markDirty(true);
      this.scheduleLayerUI();
      this.toasts.show('已新建涂装图层');
    });

    this.el.duplicateLayerBtn.addEventListener('click', () => {
      if (!this.state.layers?.active || this.state.busy) return;
      this.state.layers.duplicate();
      this.markDirty(true);
      this.scheduleLayerUI();
      this.toasts.show('已复制当前图层');
    });

    this.el.mergeLayerBtn.addEventListener('click', () => {
      const layers = this.state.layers;
      if (!layers?.active || this.state.busy) return;
      if (layers.activeIndex <= 0) {
        this.toasts.show('当前图层下方没有可合并的图层');
        return;
      }
      if (layers.mergeDown()) {
        this.resetHistory();
        this.markDirty(true);
        this.scheduleLayerUI();
        this.toasts.show('图层已向下合并');
      }
    });

    this.el.deleteLayerBtn.addEventListener('click', () => {
      const layers = this.state.layers;
      if (!layers?.active || this.state.busy) return;
      if (layers.layers.length <= 1) {
        this.toasts.show('工程至少需要保留一个图层');
        return;
      }
      if (!window.confirm(`删除图层「${layers.active.name}」？此操作无法撤销。`)) return;
      layers.remove();
      this.resetHistory();
      this.markDirty(true);
      this.scheduleLayerUI();
      this.toasts.show('图层已删除');
    });

    this.el.layerBlend.addEventListener('change', () => {
      const layer = this.state.layers?.active;
      if (!layer) return;
      this.state.layers.setBlend(layer.id, this.el.layerBlend.value);
      this.markDirty(true);
      this.updateActiveLayerUI();
      this.updateLayerRowMeta(layer);
      this.saveSettingsSoon();
    });

    this.el.layerOpacity.addEventListener('input', () => {
      const layer = this.state.layers?.active;
      if (!layer) return;
      const value = clamp(Number(this.el.layerOpacity.value), 0, 100);
      this.state.layers.setOpacity(layer.id, value / 100);
      this.el.layerOpacityOut.textContent = `${Math.round(value)}%`;
      updateRangeFill(this.el.layerOpacity);
      this.updateActiveLayerUI();
      this.updateLayerRowMeta(layer);
      this.markDirty(true);
      this.saveSettingsSoon();
    });
    this.el.layerOpacity.addEventListener('change', () => this.scheduleLayerUI());

    this.el.layerLockBtn.addEventListener('click', () => {
      const layer = this.state.layers?.active;
      if (!layer) return;
      this.state.layers.setLocked(layer.id, !layer.locked);
      this.updateActiveLayerUI();
      this.scheduleLayerUI();
    });
    this.el.layerVisibleBtn.addEventListener('click', () => {
      const layer = this.state.layers?.active;
      if (!layer) return;
      this.state.layers.setVisible(layer.id, !layer.visible);
      this.markDirty(true);
      this.updateActiveLayerUI();
      this.scheduleLayerUI();
    });
    this.el.layerRenameBtn.addEventListener('click', () => {
      if (this.state.layers?.active) this.beginLayerRename(this.state.layers.active.id);
    });
    this.el.layerList.addEventListener('click', (event) => {
      const decalEye = event.target.closest('[data-decal-visibility]');
      if (decalEye) {
        event.stopPropagation();
        const decal = (this.state.decals || []).find(
          (entry) => entry.id === decalEye.dataset.decalVisibility,
        );
        if (!decal) return;
        decal.setVisible(!decal.visible);
        this.renderDecalObjects();
        this.markDirty(true);
        if (this.el.textureDialog?.open) this.renderTextureDialog();
        return;
      }
      const decalRow = event.target.closest('[data-decal-id]');
      if (decalRow) {
        event.stopPropagation();
        this.selectDecal(decalRow.dataset.decalId);
        return;
      }
      const actionButton = event.target.closest('[data-layer-action]');
      if (actionButton) {
        event.stopPropagation();
        const row = actionButton.closest('[data-layer-id]');
        const id = row?.dataset.layerId;
        const layer = id ? this.state.layers?.getLayer(id) : null;
        if (!layer) return;
        const action = actionButton.dataset.layerAction;
        if (action === 'visible') {
          this.state.layers.setVisible(id, !layer.visible);
          this.markDirty(true);
          this.scheduleLayerUI();
        } else if (action === 'lock') {
          this.state.layers.setLocked(id, !layer.locked);
          this.scheduleLayerUI();
        }
        return;
      }
      const row = event.target.closest('[data-layer-id]');
      if (row?.dataset.layerId) {
        this.state.layers?.setActive(row.dataset.layerId);
        this.scheduleLayerUI();
      }
    });
    this.el.layerList.addEventListener('dblclick', (event) => {
      const row = event.target.closest('[data-layer-id]');
      if (row?.dataset.layerId) {
        event.preventDefault();
        this.beginLayerRename(row.dataset.layerId);
      }
    });

    let dragged = null;
    this.el.layerList.addEventListener('dragstart', (event) => {
      const row = event.target.closest('[data-drag-type]');
      if (!row) return;
      dragged = {
        type: row.dataset.dragType,
        id: row.dataset.decalId || row.dataset.layerId,
      };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', JSON.stringify(dragged));
      row.classList.add('is-dragging');
    });
    this.el.layerList.addEventListener('dragover', (event) => {
      if (!dragged) return;
      const row = event.target.closest('[data-drag-type]');
      if (!row) return;
      const compatible =
        row.dataset.dragType === dragged.type ||
        (dragged.type === 'decal' && row.dataset.dragType === 'layer');
      if (!compatible) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      this.el.layerList
        .querySelectorAll('.is-drop-target')
        .forEach((item) => item.classList.remove('is-drop-target'));
      row.classList.add('is-drop-target');
    });
    this.el.layerList.addEventListener('dragleave', (event) => {
      event.target.closest('[data-drag-type]')?.classList.remove('is-drop-target');
    });
    this.el.layerList.addEventListener('drop', (event) => {
      const row = event.target.closest('[data-drag-type]');
      if (!row || !dragged) return;
      if (
        row.dataset.dragType !== dragged.type &&
        !(dragged.type === 'decal' && row.dataset.dragType === 'layer')
      ) {
        return;
      }
      event.preventDefault();
      const targetId = row.dataset.decalId || row.dataset.layerId;
      if (dragged.type === 'decal' && row.dataset.dragType === 'layer' && this.state.layers) {
        const decal = (this.state.decals || []).find((entry) => entry.id === dragged.id);
        const layerIndex = this.state.layers.layers.findIndex(
          (entry) => entry.id === row.dataset.layerId,
        );
        if (decal && layerIndex >= 0) {
          const rect = row.getBoundingClientRect();
          const above = event.clientY < rect.top + rect.height / 2;
          decal.stackIndex = layerIndex + (above ? 1 : 0);
          decal.stackPinned = true;
          this.markDirty(true);
          this.renderDecalObjects();
        }
      } else if (targetId && targetId !== dragged.id) {
        if (dragged.type === 'decal') {
          const decals = this.state.decals || [];
          const from = decals.findIndex((entry) => entry.id === dragged.id);
          const target = decals.findIndex((entry) => entry.id === targetId);
          if (from >= 0 && target >= 0) {
            const [moved] = decals.splice(from, 1);
            const targetDecal = decals[Math.max(0, target > from ? target - 1 : target)];
            if (targetDecal) {
              moved.stackIndex = targetDecal.stackIndex;
              moved.stackPinned = Boolean(targetDecal.stackPinned);
            }
            decals.splice(target > from ? target - 1 : target, 0, moved);
            decals.forEach((entry, index) => {
              if (entry.mesh) entry.mesh.renderOrder = 60 + index;
            });
            this.markDirty(true);
            this.renderDecalObjects();
          }
        } else if (dragged.type === 'layer' && this.state.layers) {
          const layers = this.state.layers;
          const from = layers.layers.findIndex((entry) => entry.id === dragged.id);
          const target = layers.layers.findIndex((entry) => entry.id === targetId);
          if (from >= 0 && target >= 0) {
            const [moved] = layers.layers.splice(from, 1);
            layers.layers.splice(target > from ? target - 1 : target, 0, moved);
            layers.render();
            layers.emitComposite();
            layers.emitLayers();
            this.renderLayersPanel();
            this.markDirty(true);
          }
        }
      }
      this.el.layerList
        .querySelectorAll('.is-drop-target, .is-dragging')
        .forEach((item) => item.classList.remove('is-drop-target', 'is-dragging'));
      dragged = null;
    });
    this.el.layerList.addEventListener('dragend', () => {
      dragged = null;
      this.el.layerList
        .querySelectorAll('.is-drop-target, .is-dragging')
        .forEach((item) => item.classList.remove('is-drop-target', 'is-dragging'));
    });

    this.el.activeLayerRow.addEventListener('click', () => {
      this.setPanel('layers');
      this.painter?.hideCursor();
    });
  }

  bindAssetControls() {
    this.el.importAssetBtn.addEventListener('click', () => this.requestImageImport());
    this.el.assetAddTile.addEventListener('click', () => this.requestImageImport());
    this.el.assetGrid.addEventListener('click', async (event) => {
      if (this._suppressAssetClick) {
        this._suppressAssetClick = false;
        return;
      }
      const deleteButton = event.target.closest('[data-delete-asset]');
      if (deleteButton) {
        event.preventDefault();
        event.stopPropagation();
        const id = deleteButton.dataset.deleteAsset;
        const asset = this.assetLibrary.assetById(id);
        if (!asset) return;
        await this.assetLibrary.remove(id);
        if (this.state.stamp.assetId === id) {
          this.state.stamp.assetId = null;
          this.updateStampUI();
        }
        this.toasts.show(`已删除素材「${asset.name}」`);
        return;
      }
      const card = event.target.closest('[data-asset-id]');
      if (!card) return;
      this.selectAsset(card.dataset.assetId);
    });

    // Dragging an image card is handled with pointer events so it works in the
    // desktop shell and in browsers that do not initiate native button drags.
    this.el.assetGrid.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const card = event.target.closest('[data-asset-id]');
      if (!card) return;
      this._assetPointer = {
        id: card.dataset.assetId,
        startX: event.clientX,
        startY: event.clientY,
        dragging: false,
      };
    });
    window.addEventListener('pointermove', (event) => {
      const pointer = this._assetPointer;
      if (!pointer) return;
      const dx = event.clientX - pointer.startX;
      const dy = event.clientY - pointer.startY;
      if (!pointer.dragging && Math.hypot(dx, dy) < 7) return;
      if (!pointer.dragging) {
        pointer.dragging = true;
        document.body.classList.add('is-dragging-asset');
        this.el.stage.classList.add('is-asset-drag');
      }
      event.preventDefault();
      this.showAssetDragGhost(pointer.id, event.clientX, event.clientY);
    });
    const finishAssetDrag = (event) => {
      const pointer = this._assetPointer;
      if (!pointer) return;
      this._assetPointer = null;
      document.body.classList.remove('is-dragging-asset');
      this.el.stage.classList.remove('is-asset-drag');
      this.hideAssetDragGhost();
      if (!pointer.dragging) return;
      this._suppressAssetClick = true;
      setTimeout(() => {
        this._suppressAssetClick = false;
      }, 600);
      const rect = this.viewer?.canvas?.getBoundingClientRect();
      if (
        !rect ||
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      ) {
        return;
      }
      if (this.state.busy || !this.state.layers) return;
      this.selectAsset(pointer.id, { toast: false });
      this.setTool('stamp');
      this.painter?.stampAt(event.clientX, event.clientY);
    };
    window.addEventListener('pointerup', finishAssetDrag);
    window.addEventListener('pointercancel', finishAssetDrag);

    this.el.assetGrid.addEventListener('dragstart', (event) => {
      const card = event.target.closest('[data-asset-id]');
      if (!card) return;
      const id = card.dataset.assetId;
      this._draggedAssetId = id;
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('application/x-hangar-asset', id);
      event.dataTransfer.setData('text/plain', `hangar-asset:${id}`);
    });
    this.el.assetGrid.addEventListener('dragend', () => {
      this.el.stage.classList.remove('is-asset-drag');
      this.hideAssetDragGhost();
      this._draggedAssetId = null;
    });

    this.el.stampChooseBtn.addEventListener('click', () => {
      this.setPanel('assets');
      this.painter?.hideCursor();
    });
  }

  bindColorControls() {
    this.el.colorInput.addEventListener('input', () => {
      this.setColor(this.el.colorInput.value, { fromInput: true });
    });
    this.el.hexInput.addEventListener('change', () => {
      const color = normalizeHex(this.el.hexInput.value, this.state.brush.color);
      this.setColor(color);
    });
    this.el.hexInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.el.hexInput.blur();
        const color = normalizeHex(this.el.hexInput.value, this.state.brush.color);
        this.setColor(color);
      }
    });
    this.el.swatchGrid.addEventListener('click', (event) => {
      const swatch = event.target.closest('[data-color]');
      if (!swatch) return;
      this.setColor(swatch.dataset.color);
    });
    this.el.pickerInlineBtn.addEventListener('click', () => {
      this.setTool('picker');
      this.toasts.show('吸管已启用：点击模型拾取颜色');
    });
  }

  bindBrushControls() {
    const bindSlider = (input, output, key, formatter, apply = () => {}) => {
      input.addEventListener('input', () => {
        const value = Number(input.value);
        this.state.brush[key] = value;
        if (output) output.textContent = formatter(value);
        if (input === this.el.brushSize && this.el.decalSizeInput) {
          this.el.decalSizeInput.value = String(value);
        }
        updateRangeFill(input);
        this.markBrushPresetCustom(key);
        this.updateBrushReadout();
        this.painter?.refreshCursor();
        apply();
        this.saveSettingsSoon();
      });
    };
    bindSlider(this.el.brushSize, this.el.brushSizeOut, 'size', (v) => `${v} px`, () => {
      if (this.getSelectedDecal()) this.resizeSelectedDecal(this.state.brush.size);
      this.syncDecalPreview();
    });
    bindSlider(this.el.brushHardness, this.el.brushHardnessOut, 'hardness', (v) => `${v}%`);
    bindSlider(this.el.brushOpacity, this.el.brushOpacityOut, 'opacity', (v) => `${v}%`);
    bindSlider(this.el.brushFlow, this.el.brushFlowOut, 'flow', (v) => `${v}%`);
    bindSlider(this.el.brushSpacing, this.el.brushSpacingOut, 'spacing', (v) => `${v}%`);

    this.el.brushPresets.addEventListener('click', (event) => {
      const button = event.target.closest('[data-preset]');
      if (!button) return;
      this.applyBrushPreset(button.dataset.preset);
    });

    this.el.pressureToggle.addEventListener('change', () => {
      this.state.brush.pressure = this.el.pressureToggle.checked;
      this.saveSettingsSoon();
    });

    this.el.fillTolerance.addEventListener('input', () => {
      this.state.fill.tolerance = Number(this.el.fillTolerance.value);
      this.el.fillToleranceOut.textContent = String(this.state.fill.tolerance);
      updateRangeFill(this.el.fillTolerance);
      this.updateReadout();
      this.saveSettingsSoon();
    });
    this.el.fillOpacity.addEventListener('input', () => {
      this.state.fill.opacity = Number(this.el.fillOpacity.value);
      this.el.fillOpacityOut.textContent = `${this.state.fill.opacity}%`;
      updateRangeFill(this.el.fillOpacity);
      this.updateReadout();
      this.saveSettingsSoon();
    });
  }

  bindStampControls() {
    $$('[data-stamp-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        this.setStampMode(button.dataset.stampMode);
      });
    });
    this.el.etchBrushSize?.addEventListener('input', () => {
      const value = clamp(Number(this.el.etchBrushSize.value) || 48, 2, 256);
      this.state.stamp.brushSize = value;
      if (this.el.etchBrushSizeOut) this.el.etchBrushSizeOut.textContent = `${value} px`;
      updateRangeFill(this.el.etchBrushSize);
      this.painter?.refreshCursor();
      this.saveSettingsSoon();
    });
    this.el.etchRepositionBtn?.addEventListener('click', () => {
      this.clearEtchStencil();
      this.toasts.show('请重新单击模型确定贴花位置', 'info', 2200);
    });
    const selectedDecal = () => this.getSelectedDecal();
    const pushSelected = (before, label = '调整贴花') => {
      const decal = selectedDecal();
      if (!before || !decal) return;
      const after = decal.snapshot();
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      this.pushHistory({
        type: 'decal',
        label,
        before,
        after,
        bytes: 0,
      });
    };

    this.el.decalObjectList?.addEventListener('click', (event) => {
      const row = event.target.closest('[data-decal-id]');
      if (!row) return;
      this.selectDecal(row.dataset.decalId);
    });
    this.el.layerDecalList?.addEventListener('click', (event) => {
      const eye = event.target.closest('[data-decal-visibility]');
      if (eye) {
        event.stopPropagation();
        const decal = (this.state.decals || []).find(
          (entry) => entry.id === eye.dataset.decalVisibility,
        );
        if (!decal) return;
        decal.setVisible(!decal.visible);
        this.renderDecalObjects();
        this.markDirty(true);
        if (this.el.textureDialog?.open) this.renderTextureDialog();
        return;
      }
      const row = event.target.closest('[data-decal-id]');
      if (!row) return;
      this.selectDecal(row.dataset.decalId);
    });
    this.el.decalBakeBtn?.addEventListener('click', () => {
      this.bakeSelectedDecalToLayer().catch((error) => {
        console.error(error);
        this.toasts.error(`烘焙贴花失败：${error.message}`);
      });
    });
    this.el.decalDeleteBtn?.addEventListener('click', () => {
      const decal = selectedDecal();
      if (!decal) return;
      const before = decal.snapshot();
      this.removeDecalById(decal.id, { dispose: true });
      this.pushHistory({
        type: 'decal',
        label: '删除贴花',
        before,
        after: null,
        bytes: 0,
      });
      this.markDirty(true);
      this.toasts.show('已删除贴花对象', 'info', 1600);
    });
    this.el.decalDeselectBtn?.addEventListener('click', () => this.selectDecal(null));

    this.el.decalSizeInput?.addEventListener('focus', () => this.beginDecalEdit());
    this.el.decalSizeInput?.addEventListener('pointerdown', () => this.beginDecalEdit());
    this.el.decalSizeInput?.addEventListener('change', () => {
      if (!this.state.decalEditBefore) this.beginDecalEdit();
      const value = clamp(
        Math.round(Number(this.el.decalSizeInput.value) || 1),
        1,
        1000,
      );
      this.el.decalSizeInput.value = String(value);
      this.state.brush.size = value;
      this.el.brushSize.value = String(value);
      this.el.brushSizeOut.textContent = `${value} px`;
      updateRangeFill(this.el.brushSize);
      if (this.getSelectedDecal()) {
        this.resizeSelectedDecal(value);
      } else {
        this.updateStampUI();
      }
      this.commitDecalEdit();
    });
    this.el.decalSizeInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.el.decalSizeInput.blur();
      }
    });

    for (const input of [
      this.el.brushSize,
      this.el.stampOpacity,
      this.el.stampRotation,
    ]) {
      input?.addEventListener('pointerdown', () => this.beginDecalEdit());
      input?.addEventListener('focus', () => this.beginDecalEdit());
      input?.addEventListener('change', () => this.commitDecalEdit());
    }

    this.el.stampBlend.addEventListener('change', () => {
      const decal = selectedDecal();
      const before = decal?.snapshot();
      this.state.stamp.blend = this.el.stampBlend.value;
      if (decal) {
        decal.setBlend(this.state.stamp.blend);
        pushSelected(before, '调整贴花混合模式');
      }
      this.saveSettingsSoon();
    });
    this.el.stampOpacity.addEventListener('input', () => {
      const decal = selectedDecal();
      this.state.stamp.opacity = Number(this.el.stampOpacity.value);
      if (decal) decal.setOpacity(this.state.stamp.opacity);
      this.el.stampOpacityOut.textContent = `${this.state.stamp.opacity}%`;
      updateRangeFill(this.el.stampOpacity);
      this.updateReadout();
      this.saveSettingsSoon();
    });
    this.el.stampRotation.addEventListener('input', () => {
      const decal = selectedDecal();
      this.state.stamp.rotation = Number(this.el.stampRotation.value);
      if (decal) {
        decal.setRotation(this.state.stamp.rotation);
        this.scheduleDecalRebuild(decal);
      }
      this.el.stampRotationOut.textContent = `${this.state.stamp.rotation}°`;
      updateRangeFill(this.el.stampRotation);
      this.syncDecalPreview();
      this.saveSettingsSoon();
    });
    this.el.stampFlipX.addEventListener('click', () => {
      const decal = selectedDecal();
      const before = decal?.snapshot();
      if (decal) {
        decal.setFlips(!decal.flipX, decal.flipY);
      } else {
        this.state.stamp.flipX = !this.state.stamp.flipX;
      }
      if (decal) {
        if (decal.mesh) {
          decal.rebuild(
            this.state.modelData.geometry,
            this.decalFaceFilter(decal.partId),
          );
        }
        pushSelected(before, '水平翻转贴花');
      }
      this.syncStampFlipButtons();
      this.saveSettingsSoon();
    });
    this.el.stampFlipY.addEventListener('click', () => {
      const decal = selectedDecal();
      const before = decal?.snapshot();
      if (decal) {
        decal.setFlips(decal.flipX, !decal.flipY);
      } else {
        this.state.stamp.flipY = !this.state.stamp.flipY;
      }
      if (decal) {
        if (decal.mesh) {
          decal.rebuild(
            this.state.modelData.geometry,
            this.decalFaceFilter(decal.partId),
          );
        }
        pushSelected(before, '垂直翻转贴花');
      }
      this.syncStampFlipButtons();
      this.saveSettingsSoon();
    });
  }

  bindModelControls() {
    $$('[data-rotate]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!this.state.modelData || this.state.busy) return;
        this.viewer?.rotateModel(button.dataset.rotate, 90);
        this.markDirty(true);
        this.el.wireframeToggle.checked = this.state.wireframe;
      });
    });
    this.el.isolateUvBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”生成 Blender 场景');
        return;
      }
      if (this.state.busy) return;
      this.state.busy = true;
      try {
        this.toasts.show('正在分离左右材质并烘焙独立贴图…', 'info', 6000);
        const result = await window.desktop.blender.isolateUV({
          scenePath: this.state.blenderScenePath,
        });
        if (!result?.ok || !result.data) throw new Error('UV 隔离失败');
        const bytes = result.data instanceof Uint8Array
          ? result.data
          : new Uint8Array(result.data);
        const file = new File([bytes], result.name || 'uv-isolated.glb', {
          type: 'model/gltf-binary',
        });
        await this.handleModelImport([file], {
          skipDirtyConfirm: true,
        });
        this.toasts.success('UV 已隔离：左右部件使用独立材质贴图', 6000);
      } catch (error) {
        this.toasts.error(`UV 隔离失败：${error.message}`, 7000);
      } finally {
        this.state.busy = false;
      }
    });
    this.el.openBlenderSceneBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”生成 Blender 场景');
        return;
      }
      try {
        const result = await window.desktop.blender.open({
          scenePath: this.state.blenderScenePath,
        });
        this.toasts.success(`已在 Blender 中打开场景：${result.blender}`, 4200);
      } catch (error) {
        this.toasts.error(`打开 Blender 失败：${error.message}`, 6000);
      }
    });
    this.el.openBlenderBtn?.addEventListener('click', async () => {
      if (!window.desktop?.blender?.open) {
        this.toasts.error('当前不是桌面版，无法启动 Blender');
        return;
      }
      try {
        const result = await window.desktop.blender.importScene();
        if (result?.canceled) return;
        const file = new File([result.data], result.name.replace(/\.[^.]+$/, '.glb'), {
          type: 'model/gltf-binary',
        });
        this.toasts.success(
          `Blender 已解析 ${result.objects?.length || 0} 个对象，正在导入 HANGAR`,
          3000,
        );
        this.state.blenderScenePath = result.scenePath || '';
        await this.handleModelImport([file], {
          blenderObjects: result.objects || [],
        });
      } catch (error) {
        this.toasts.error(`Blender 内核导入失败：${error.message}`, 6000);
      }
    });
    this.el.blenderExportBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”创建 Blender 场景');
        return;
      }
      try {
        const result = await window.desktop.blender.exportScene({
          scenePath: this.state.blenderScenePath,
        });
        if (result?.canceled) return;
        this.toasts.success(`Blender 已导出：${result.path}`, 5000);
      } catch (error) {
        this.toasts.error(`Blender 导出失败：${error.message}`, 6000);
      }
    });
    this.el.blenderPullBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”创建 Blender 场景');
        return;
      }
      try {
        const state = await window.desktop.blender.pullScene({
          scenePath: this.state.blenderScenePath,
        });
        const byName = new Map();
        for (const entry of state.objects || []) byName.set(entry.name, entry);
        const hidden = new Set();
        const selected = new Set();
        let topologyChanged = false;
        for (const part of this.state.modelData?.parts || []) {
          const entry = byName.get(part.name);
          if (!entry) continue;
          if (entry.polygons && entry.polygons !== part.faceCount) topologyChanged = true;
          part.blenderCollection = entry.collection || 'Collection';
          part.blenderParent = entry.parent || null;
          if (entry.hidden) hidden.add(part.id);
          if (entry.selected) selected.add(part.id);
        }
        this.state.hiddenPartIds = hidden;
        this.state.selectedPartIds = selected;
        this.state.activePartId = selected.size ? [...selected][0] : null;
        const root = state.root || {};
        const inputs = [
          ['modelLocX', root.location?.[0] ?? 0],
          ['modelLocY', root.location?.[1] ?? 0],
          ['modelLocZ', root.location?.[2] ?? 0],
          ['modelRotX', root.rotation?.[0] ?? 0],
          ['modelRotY', root.rotation?.[1] ?? 0],
          ['modelRotZ', root.rotation?.[2] ?? 0],
          ['modelScaleX', root.scale?.[0] ?? 1],
          ['modelScaleY', root.scale?.[1] ?? 1],
          ['modelScaleZ', root.scale?.[2] ?? 1],
        ];
        for (const [key, value] of inputs) {
          if (this.el[key]) this.el[key].value = String(Number(value).toFixed(4));
        }
        this.viewer?.setModelTransform({
          location: root.location,
          rotation: root.rotation,
          scale: root.scale,
        });
        this.viewer?.setPartHighlights(
          this.state.modelData.faceParts,
          selected,
        );
        this.renderPartList();
        this.syncPartVisibility();
        this.toasts.success(
          topologyChanged
            ? '已拉取 Blender 状态；几何面数有变化，建议重新导入模型'
            : '已从 Blender 拉取选择、隐藏和变换状态',
          4200,
        );
      } catch (error) {
        this.toasts.error(`拉取 Blender 状态失败：${error.message}`, 6000);
      }
    });
    this.el.blenderReloadMeshBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”创建 Blender 场景');
        return;
      }
      const proceed = window.confirm(
        '从 Blender 重载网格会保留现有涂装图层，但贴花需要重新放置；若 UV 改动，旧笔触可能错位。是否继续？',
      );
      if (!proceed) return;
      try {
        const manifest = await window.desktop.blender.pullScene({
          scenePath: this.state.blenderScenePath,
        });
        const mesh = await window.desktop.blender.pullMesh({
          scenePath: this.state.blenderScenePath,
        });
        if (!mesh?.data) throw new Error('Blender 没有返回网格');
        const file = new File([mesh.data], 'blender-scene.glb', {
          type: 'model/gltf-binary',
        });
        await this.handleModelImport([file], {
          blenderObjects: manifest.objects || [],
          preservePaint: true,
        });
        this.toasts.success('已从 Blender 重载网格与对象结构', 3600);
      } catch (error) {
        this.toasts.error(`重载 Blender 网格失败：${error.message}`, 6000);
      }
    });
    this.el.blenderModelOpBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”创建 Blender 场景');
        return;
      }
      const op = this.el.blenderModelOp?.value || 'triangulate';
      try {
        this.toasts.show(`Blender 正在执行：${op}…`, 'info', 3000);
        await window.desktop.blender.modelOp({
          scenePath: this.state.blenderScenePath,
          op,
        });
        const manifest = await window.desktop.blender.pullScene({
          scenePath: this.state.blenderScenePath,
        });
        const mesh = await window.desktop.blender.pullMesh({
          scenePath: this.state.blenderScenePath,
        });
        if (!mesh?.data) throw new Error('Blender 没有返回网格');
        const file = new File([mesh.data], 'blender-scene.glb', {
          type: 'model/gltf-binary',
        });
        await this.handleModelImport([file], {
          blenderObjects: manifest.objects || [],
          preservePaint: true,
          skipDirtyConfirm: true,
        });
        this.toasts.success(`Blender 操作完成：${op}`, 3600);
      } catch (error) {
        this.toasts.error(`Blender 建模操作失败：${error.message}`, 6000);
      }
    });
    this.el.resetOrientation.addEventListener('click', () => {
      if (!this.state.modelData) return;
      this.viewer?.resetOrientation();
      this.markDirty(true);
    });
    const transformInputs = [
      'modelLocX',
      'modelLocY',
      'modelLocZ',
      'modelRotX',
      'modelRotY',
      'modelRotZ',
      'modelScaleX',
      'modelScaleY',
      'modelScaleZ',
    ];
    transformInputs.forEach((key) => {
      this.el[key]?.addEventListener('input', () => this.applyModelTransform());
      this.el[key]?.addEventListener('change', () => this.applyModelTransform());
    });
    this.el.resetModelTransform?.addEventListener('click', () => {
      this.resetModelTransform();
    });
    this.el.overlayGrid?.addEventListener('change', () => this.applyViewportOverlays());
    this.el.overlayAxes?.addEventListener('change', () => this.applyViewportOverlays());
    this.el.overlayBounds?.addEventListener('change', () => this.applyViewportOverlays());
    this.el.overlayStats?.addEventListener('change', () => {
      const stats = this.el.statTris?.closest('.model-stats');
      if (stats) stats.hidden = !this.el.overlayStats.checked;
    });

    this.el.roughness.addEventListener('input', () => {
      const value = Number(this.el.roughness.value);
      this.el.roughnessOut.textContent = `${value}%`;
      updateRangeFill(this.el.roughness);
      this.viewer?.setRoughness(value / 100);
    });
    this.el.metalness.addEventListener('input', () => {
      const value = Number(this.el.metalness.value);
      this.el.metalnessOut.textContent = `${value}%`;
      updateRangeFill(this.el.metalness);
      this.viewer?.setMetalness(value / 100);
    });
    this.el.smoothShading.addEventListener('change', () => {
      this.viewer?.setFlatShading(!this.el.smoothShading.checked);
    });
    this.el.wireframeToggle.addEventListener('change', () => {
      this.state.wireframe = this.el.wireframeToggle.checked;
      this.viewer?.setWireframe(this.state.wireframe);
      this.el.stageWireBtn.classList.toggle('is-active', this.state.wireframe);
    });
    this.el.floorToggle.addEventListener('change', () => {
      this.viewer?.setFloorVisible(this.el.floorToggle.checked);
    });
    this.el.autoRotateToggle.addEventListener('change', () => {
      this.state.autoRotate = this.el.autoRotateToggle.checked;
      this.viewer?.setAutoRotate(this.state.autoRotate);
    });
  }

  bindTextureControls() {
    this.el.textureViewTabs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-tex-view]');
      if (!button) return;
      this.state.textureView = button.dataset.texView;
      $$('[data-tex-view]', this.el.textureViewTabs).forEach((tab) => {
        tab.classList.toggle('is-active', tab.dataset.texView === this.state.textureView);
      });
      this.renderTextureDialog();
    });
    this.el.decalMapList?.addEventListener('click', (event) => {
      const row = event.target.closest('[data-decal-map-id]');
      if (!row) return;
      this.selectDecal(row.dataset.decalMapId);
      this.renderTextureDialog();
    });
    this.el.textureDirectPaintBtn?.addEventListener('click', () => {
      this.state.textureDirectPaint = !this.state.textureDirectPaint;
      this.el.textureDirectPaintBtn.classList.toggle('accent', this.state.textureDirectPaint);
      this.el.textureDirectPaintBtn.innerHTML = `${icon(
        this.state.textureDirectPaint ? 'brush' : 'brush',
        13,
      )}<span>${this.state.textureDirectPaint ? '退出 2D 直绘' : '2D 贴图直绘'}</span>`;
      this.toasts.show(
        this.state.textureDirectPaint
          ? '2D 直绘已开启：在皮肤贴图上拖动即可绘制，选中素材时单击盖印'
          : '已退出 2D 贴图直绘',
        'info',
        3000,
      );
    });
    const pointOnTexture = (event) => {
      const canvas = this.el.textureModalCanvas;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        x: ((event.clientX - rect.left) / rect.width) * canvas.width,
        y: ((event.clientY - rect.top) / rect.height) * canvas.height,
        nx: (event.clientX - rect.left) / rect.width,
        ny: (event.clientY - rect.top) / rect.height,
      };
    };
    const draw2d = async (event, first) => {
      if (!this.state.textureDirectPaint || this.state.textureView !== 'skin') return false;
      const point = pointOnTexture(event);
      const layer = this.state.layers?.active;
      if (!point || !layer || layer.locked) {
        if (layer?.locked) this.toasts.show('当前图层已锁定', 'info', 1800);
        return false;
      }
      const ctx = layer.canvas.getContext('2d');
      const size = layer.canvas.width;
      const asset = this.getActiveStampAsset();
      if (first && asset) {
        const image = await this.assetLibrary.getImage(asset);
        if (image) {
          const width = Math.max(8, (this.state.brush.size / 800) * size);
          const height = width * ((image.height || 1) / Math.max(1, image.width || 1));
          ctx.save();
          ctx.globalAlpha = this.state.brush.opacity / 100;
          ctx.drawImage(image, point.nx * size - width / 2, point.ny * size - height / 2, width, height);
          ctx.restore();
        }
      } else {
        const radius = Math.max(1, (this.state.brush.size / 800) * size * 0.5);
        ctx.save();
        ctx.globalAlpha = this.state.brush.opacity / 100;
        ctx.fillStyle = this.state.color || '#e8b15a';
        ctx.beginPath();
        ctx.arc(point.nx * size, point.ny * size, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      this.state.layers.emitComposite();
      this.markDirty(true);
      this.renderTextureDialog();
      return true;
    };
    this.el.textureModalCanvas?.addEventListener('pointerdown', (event) => {
      if (!this.state.textureDirectPaint || this.state.textureView !== 'skin') return;
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      this._texturePainting = true;
      this.el.textureModalCanvas.setPointerCapture?.(event.pointerId);
      draw2d(event, true);
    });
    this.el.textureModalCanvas?.addEventListener('pointermove', (event) => {
      if (!this._texturePainting) return;
      event.preventDefault();
      draw2d(event, false);
    });
    this.el.textureModalCanvas?.addEventListener('pointerup', () => {
      this._texturePainting = false;
    });
    this.el.textureModalCanvas?.addEventListener('pointercancel', () => {
      this._texturePainting = false;
    });
    this.el.textureModalCanvas?.addEventListener('click', (event) => {
      if (this.state.textureDirectPaint) return;
      if (!['skin', 'decal', 'uv'].includes(this.state.textureView)) return;
      const rect = this.el.textureModalCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((event.clientX - rect.left) / rect.width) * this.el.textureModalCanvas.width;
      const y = ((event.clientY - rect.top) / rect.height) * this.el.textureModalCanvas.height;
      const size = this.el.textureModalCanvas.width;
      let best = null;
      for (const entry of this.decalMapEntries()) {
        if (!entry.footprint) continue;
        const mx = entry.footprint.center[0] * size;
        const my = (1 - entry.footprint.center[1]) * size;
        const distance = Math.hypot(mx - x, my - y);
        if (distance <= size / 28 && (!best || distance < best.distance)) {
          best = { id: entry.decal.id, distance };
        }
      }
      if (best) {
        this.selectDecal(best.id);
        this.renderTextureDialog();
      }
    });
    this.el.textureSyncBlenderBtn?.addEventListener('click', async () => {
      if (!this.state.blenderScenePath) {
        this.toasts.error('请先用“Blender 内核导入模型”创建 Blender 场景');
        return;
      }
      try {
        const canvas = await this.buildExportCanvas();
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('无法生成贴图');
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('读取贴图失败'));
          reader.readAsDataURL(blob);
        });
        await window.desktop.blender.syncTexture({
          scenePath: this.state.blenderScenePath,
          imageBase64: dataUrl.split(',')[1] || '',
        });
        this.toasts.success('贴图已写入 Blender 材质', 3200);
      } catch (error) {
        this.toasts.error(`同步到 Blender 失败：${error.message}`, 5000);
      }
    });
    this.el.textureFinalPreviewBtn?.addEventListener('click', () => {
      this.toggleFinalPreview().catch((error) => {
        console.error(error);
        this.toasts.error(`最终预览失败：${error.message}`);
      });
    });
    this.el.textureSaveBtn.addEventListener('click', async () => {
      if (!this.state.layers) return;
      try {
        const baked = await this.buildExportCanvas();
        const exportStack = { ...this.state.layers, compositeCanvas: baked };
        const result = await exportTexture(exportStack, this.state.projectName);
        if (result?.canceled) return;
        const location =
          result?.path && result.path !== result.filename ? ` · ${result.path}` : '';
        this.toasts.success(`贴图已保存：${result.filename || result.path}${location}`, 3600);
        if (result?.path) console.info('[HANGAR] Texture saved to', result.path);
      } catch (error) {
        console.error(error);
        this.toasts.error(`贴图保存失败：${error.message}`);
      }
    });
    this.el.textureSaveTgaBtn?.addEventListener('click', async () => {
      if (!this.state.layers) return;
      try {
        const baked = await this.buildExportCanvas();
        const exportStack = { ...this.state.layers, compositeCanvas: baked };
        const result = await exportTga(exportStack, this.state.projectName);
        if (result?.canceled) return;
        const location =
          result?.path && result.path !== result.filename ? ` · ${result.path}` : '';
        this.toasts.success(`TGA 已保存：${result.filename || result.path}${location}`, 3600);
        if (result?.path) console.info('[HANGAR] TGA saved to', result.path);
      } catch (error) {
        console.error(error);
        this.toasts.error(`TGA 保存失败：${error.message}`);
      }
    });
  }

  bindExportControls() {
    this.el.exportOptions.addEventListener('click', (event) => {
      const card = event.target.closest('[data-format]');
      if (!card) return;
      this.state.exportFormat = card.dataset.format;
      $$('.export-card', this.el.exportOptions).forEach((option) => {
        option.classList.toggle('is-selected', option.dataset.format === this.state.exportFormat);
      });
      const labels = {
        glb: 'GLB',
        obj: 'OBJ + MTL + PNG',
        png: 'PNG',
        tga: 'TGA',
        wtpack: 'WT SKIN',
        tankpack: 'WT VEHICLE',
      };
      this.el.exportFormatLabel.textContent = labels[this.state.exportFormat] || 'GLB';
      if (this.el.exportTextureMeta) {
        this.el.exportTextureMeta.textContent =
          this.state.exportFormat === 'tga'
            ? 'TGA · 4096²'
            : this.state.exportFormat === 'wtpack'
              ? 'TGA + BLK · 4096²'
              : this.state.exportFormat === 'tankpack'
                ? 'TGA × N + BLK'
                : 'PNG · 4096²';
      }
      this.updateTankTemplateUI();
    });
    this.initTankTemplateSelect();
    this.el.tankTemplateSelect?.addEventListener('change', () => {
      const value = this.el.tankTemplateSelect.value;
      if (value === 'custom' && !this.state.tankTemplateProfile) {
        this.state.tankTemplateId = 'auto';
        this.updateTankTemplateUI();
        return;
      }
      this.state.tankTemplateId = value;
      this.updateTankTemplateUI();
    });
    this.el.importTankTemplateBtn?.addEventListener('click', () => {
      if (!this.state.exporting) this.el.tankTemplateInput?.click();
    });
    this.el.tankTemplateInput?.addEventListener('change', async () => {
      const input = this.el.tankTemplateInput;
      const files = [...(input.files || [])];
      input.value = '';
      if (files.length) await this.importTankTemplateFiles(files);
    });
    this.el.templatePromptAdd?.addEventListener('click', () => {
      this.el.templatePromptInput?.click();
    });
    this.el.templatePromptAuto?.addEventListener('click', () => {
      closeDialog(this.el.templatePromptDialog);
    });
    this.el.templatePromptInput?.addEventListener('change', async () => {
      const input = this.el.templatePromptInput;
      const files = [...(input.files || [])];
      input.value = '';
      if (!files.length) return;
      const imported = await this.importTankTemplateFiles(files);
      if (imported) closeDialog(this.el.templatePromptDialog);
    });
    this.el.confirmExportBtn.addEventListener('click', () => this.confirmExport());
    this.el.exportFilename.addEventListener('input', () => {
      this.state.lastExportBase = this.el.exportFilename.value;
    });
    this.el.exportResolution?.addEventListener('change', () => {
      this.state.exportResolution = Number(this.el.exportResolution.value) || 4096;
      if (this.el.exportTextureMeta) {
        this.el.exportTextureMeta.textContent = `PNG · ${this.state.exportResolution}²`;
      }
    });
    this.el.decalResolution?.addEventListener('change', () => {
      this.state.decalResolution = Number(this.el.decalResolution.value) || 4096;
    });
  }

  async importTankTemplateFiles(files) {
    try {
      const profile = await parseTankTemplateFiles(files);
      this.state.tankTemplateProfile = profile;
      this.state.tankTemplateId = 'custom';
      this.addCustomTankTemplateOption(profile);
      this.updateTankTemplateUI();
      this.toasts.success(
        `已添加官方载具范本：${profile.folder} · ${profile.setCount} 个材质`,
        4200,
      );
      return true;
    } catch (error) {
      console.error('[HANGAR] Tank template import failed:', error);
      this.toasts.error(`模板导入失败：${error.message || error}`, 6000);
      return false;
    }
  }

  offerTankTemplateAfterImport(model) {
    const stats = model?.stats || {};
    if (!stats.tankTextures?.length || stats.bodyOnly) return;
    if (this.state.tankTemplateId === 'custom' && this.state.tankTemplateProfile) {
      return;
    }
    if (!this.el.templatePromptDialog) return;
    const vehicle =
      model.name ||
      (stats.vehicleKind === 'tank'
        ? '坦克'
        : stats.vehicleKind === 'helicopter'
          ? '直升机'
          : stats.vehicleKind === 'ship'
            ? '舰船'
            : '载具');
    const auto = resolveTankTemplateProfile('auto', stats.tankTextures);
    if (this.el.templatePromptVehicle) {
      this.el.templatePromptVehicle.textContent = vehicle;
    }
    if (this.el.templatePromptAutoName) {
      this.el.templatePromptAutoName.textContent = auto
        ? `${auto.label || auto.folder} · ${auto.blkName || `${auto.folder}.blk`}`
        : '未匹配到内置模板';
    }
    openDialog(this.el.templatePromptDialog);
  }

  resetTankTemplateSelection() {
    this.state.tankTemplateId = 'auto';
    this.state.tankTemplateProfile = null;
    this.el.tankTemplateSelect
      ?.querySelector('option[value="custom"]')
      ?.remove();
    if (this.el.tankTemplateSelect) this.el.tankTemplateSelect.value = 'auto';
    this.updateTankTemplateUI();
  }

  initTankTemplateSelect() {
    const select = this.el.tankTemplateSelect;
    if (!select) return;
    const options = [
      '<option value="auto">自动匹配当前坦克</option>',
      ...listTankTemplates().map(
        (template) =>
          `<option value="${template.id}">${template.label} · ${template.blkName}</option>`,
      ),
    ];
    select.innerHTML = options.join('');
    select.value = this.state.tankTemplateId || 'auto';
  }

  addCustomTankTemplateOption(profile) {
    const select = this.el.tankTemplateSelect;
    if (!select) return;
    let option = select.querySelector('option[value="custom"]');
    if (!option) {
      option = document.createElement('option');
      option.value = 'custom';
      select.appendChild(option);
    }
    option.textContent = profile.label || '已导入的官方模板';
  }

  updateTankTemplateUI() {
    const show = this.state.exportFormat === 'tankpack';
    if (this.el.tankTemplateRow) this.el.tankTemplateRow.hidden = !show;
    if (this.el.tankTemplateNote) this.el.tankTemplateNote.hidden = !show;
    if (!show) return;
    const select = this.el.tankTemplateSelect;
    if (this.state.tankTemplateId !== 'custom') {
      this.state.tankTemplateProfile = null;
      select?.querySelector('option[value="custom"]')?.remove();
    }
    if (select) {
      if (this.state.tankTemplateId === 'custom' && !this.state.tankTemplateProfile) {
        this.state.tankTemplateId = 'auto';
      }
      select.value = this.state.tankTemplateId || 'auto';
    }
    if (!this.el.tankTemplateNote) return;
    if (this.state.tankTemplateId === 'custom' && this.state.tankTemplateProfile) {
      const profile = this.state.tankTemplateProfile;
      this.el.tankTemplateNote.textContent = `已导入 ${profile.folder}/${profile.blkName} · ${profile.setCount} 个 set_tex · 共享迷彩 ${profile.shared?.name || '无'}`;
      return;
    }
    const selected = listTankTemplates().find(
      (template) => template.id === this.state.tankTemplateId,
    );
    this.el.tankTemplateNote.textContent = selected
      ? `使用官方模板 ${selected.label} · ${selected.blkName}`
      : '自动按当前载具材质匹配；也可以在下方下拉中选择内置模板，或导入 UserSkins 里的 template_* 文件夹。';
  }

  bindDialogs() {
    // Dialog open/close bindings live in bindDialogClosers(); this hook keeps
    // room for future modal-specific behaviour.
  }

  openHelpDialog() {
    this.painter?.hideCursor();
    openDialog(this.el.helpDialog);
  }

  // ---------------------------------------------------------------------
  // Model import / apply
  // ---------------------------------------------------------------------

  phaseLabel(phase) {
    const map = {
      读取文件: 'READ SOURCE',
      合并网格: 'MERGE MESH',
      焊接拓扑: 'WELD TOPOLOGY',
      '展开 UV': 'UNWRAP UV',
      '原生 UV': 'NATIVE UV',
      '材质分块': 'MATERIAL TILES',
      生成网格: 'BUILD MESH',
      生成画布: 'CREATE CANVAS',
      烘焙源贴图: 'BAKE SOURCE',
      完成: 'FINALIZE',
    };
    return map[phase] || String(phase || 'PROCESS').toUpperCase();
  }

  async handleModelImport(inputFiles, options = {}) {
    if (this.state.busy || this.state.importing) return;
    let files = Array.from(inputFiles || []);
    let modelFiles = files.filter((file) => isModelFile(file));
    const zips = files.filter((file) => isZipFile(file));
    if (!modelFiles.length && !zips.length) {
      this.toasts.error('拖入内容中没有可识别的模型（STL / OBJ / GLTF / GLB 或 ZIP）');
      return;
    }
    if (this.state.dirty && !options.skipDirtyConfirm) {
      const proceed = window.confirm('当前涂装包含尚未保存的修改。载入新模型会替换当前工程，是否继续？');
      if (!proceed) return;
    }
    this.cancelCurrentStrokeIfAny();
    this.state.busy = true;
    this.state.importing = true;
    this.el.appShell.classList.add('is-busy');
    this.painter?.hideCursor();
    const sourceName = modelFiles[0] || zips[0];
    this.showLoader({
      kicker: zips.length ? 'ARCHIVE IMPORT' : 'IMPORT PIPELINE',
      title: zips.length ? '正在解压模型包' : '正在展开涂装表面',
      detail: sourceName.name,
    });
    this.setLoading(1, zips.length ? 'READ ZIP' : 'READ SOURCE', sourceName.name);
    try {
      if (zips.length) {
        files = await expandModelArchives(files, {
          onProgress: ({ percent, stage, detail }) => {
            this.setLoading(2 + clamp(percent, 0, 100) * 0.1, stage || '解压模型包', detail);
          },
        });
        modelFiles = files.filter((file) => isModelFile(file));
        if (!modelFiles.length) throw new Error('ZIP 中没有找到可导入的模型文件');
        const loaderTitle = document.getElementById('loadingTitle');
        if (loaderTitle) loaderTitle.textContent = '正在展开涂装表面';
        this.setLoading(13, 'UNPACKED', `${modelFiles.length} 个文件 · ${modelFiles[0].name}`);
      }
      const model = await importModelFiles(files, {
        textureSize: 4096,
        bodyOnly: this.state.importMode === 'body',
        forceUnwrap: Boolean(this.el.importUnwrapUv?.checked),
        blenderObjects: options.blenderObjects || null,
        skipCoverageMask: Boolean(this.state.skipCoverageMaskForImport),
        skipSmoothNormals: Boolean(this.state.skipCoverageMaskForImport),
        onProgress: (event) => {
          this.setLoading(
            clamp(event.progress, 1, 99),
            this.phaseLabel(event.phase),
            event.detail || event.phase,
          );
        },
      });
      if (options.blenderObjects?.length) {
        const byName = new Map();
        for (const entry of options.blenderObjects) byName.set(entry.name, entry);
        const collections = new Set();
        for (const part of model.parts || []) {
          const entry =
            byName.get(part.name) ||
            byName.get(part.name.replace(/\.\d+$/, ''));
          if (!entry) continue;
          part.blenderCollection = entry.collection || 'Collection';
          part.blenderParent = entry.parent || null;
          collections.add(part.blenderCollection);
        }
        model.blenderObjects = options.blenderObjects;
        model.blenderCollections = [...collections];
      }
      const preservedCdkTemplate = this._cdkPendingTemplate;
      this.applyModel(model, { preservePaint: Boolean(options.preservePaint) });
      if (preservedCdkTemplate?.profile) {
        this.state.tankTemplateId = 'custom';
        this.state.tankTemplateProfile = preservedCdkTemplate.profile;
        this.addCustomTankTemplateOption(preservedCdkTemplate.profile);
        this.updateTankTemplateUI();
      }
      this._cdkPendingTemplate = null;
      this.setLoading(100, 'READY', '模型已进入涂装工作区');
      await wait(240);
      this.hideLoader();
      this.setPanel('layers');
      const uvSummary =
        model.stats.uvMode === 'original'
          ? '保留原生 UV'
          : model.stats.uvMode === 'material-tiles'
            ? `保留原生材质分块 UV（${model.stats.materialTiles || model.stats.materials} 个材质）`
            : `${model.stats.charts} 个 UV 岛`;
      const bodyInfo = model.stats?.bodyOnlyInfo;
      this.toasts.success(
        `已导入 ${model.name}：${formatNumber(model.stats.sourceTriangles)} 三角面，${uvSummary}${
          bodyInfo
            ? ' · 机体贴图模式'
            : model.stats?.vehicleKind === 'tank'
              ? ' · 坦克完整部件'
              : model.stats?.vehicleKind === 'helicopter'
                ? ' · 直升机完整部件'
                : model.stats?.vehicleKind === 'ship'
                  ? ' · 舰船完整部件'
                  : ''
        }。`,
        4000,
      );
      if (bodyInfo) {
        this.toasts.show(
          `机体贴图：保留主材质 ${formatNumber(bodyInfo.faceCount)} 面，排除 ${formatNumber(
            bodyInfo.excludedFaces,
          )} 个座舱/内饰/武器面。`,
          'info',
          6200,
        );
        if (this.el.importModeNote) {
          this.el.importModeNote.textContent =
            `已按机体贴图导入：主材质 ${formatNumber(bodyInfo.faceCount)} 面，排除 ${formatNumber(
              bodyInfo.excludedFaces,
            )} 面；贴图布局沿用原始机体 UV。`;
        }
      } else if (model.stats?.vehicleKind === 'tank') {
        this.toasts.show(
          '检测到坦克/装甲车辆：已自动保留车体、炮塔、火炮、履带和轮组等全部部件，不执行飞机座舱提取。',
          'info',
          6500,
        );
        if (this.el.importModeNote) {
          this.el.importModeNote.textContent =
            '检测到坦克/装甲车辆：已自动使用完整模型，保留炮塔、火炮、履带、轮组等全部部件。';
        }
      } else if (model.stats?.vehicleKind === 'helicopter') {
        this.toasts.show(
          '检测到直升机：已自动保留机身、旋翼、尾桨、武器和挂架等全部部件，不执行飞机座舱提取。',
          'info',
          6500,
        );
        if (this.el.importModeNote) {
          this.el.importModeNote.textContent =
            '检测到直升机：已自动使用完整模型，保留旋翼、尾桨、武器等全部部件。';
        }
      } else if (model.stats?.vehicleKind === 'ship') {
        this.toasts.show(
          '检测到舰船：已自动保留船体、上层建筑、甲板、炮塔和武器等全部部件，不执行飞机座舱提取。',
          'info',
          6500,
        );
        if (this.el.importModeNote) {
          this.el.importModeNote.textContent =
            '检测到舰船：已自动使用完整模型，保留船体、上层建筑、甲板、炮塔等全部部件。';
        }
      }
      if (model.stats?.uvFallback) {
        this.toasts.show(
          '模型复杂度较高，已自动启用兼容 UV 打包，完整模型已导入。',
          'info',
          6000,
        );
      }
      if (model.warnings?.length) {
        this.toasts.show(model.warnings[0], 'info', 5500);
        console.warn('[HANGAR] Import warnings:', model.warnings);
      }
      if (model.stats?.tankTextures?.length && !model.stats.bodyOnly) {
        clearTimeout(this._templatePromptTimer);
        this._templatePromptTimer = setTimeout(
          () => this.offerTankTemplateAfterImport(model),
          420,
        );
      }
    } catch (error) {
      console.error('[HANGAR] Import failed:', error);
      this.hideLoader();
      this.toasts.error(error.message || '模型导入失败', 8000);
    } finally {
      this.state.busy = false;
      this.state.importing = false;
      this.el.appShell.classList.remove('is-busy');
      this.updateFilePanel();
      this.updateSaveState();
      this.updateHistoryButtons();
      setTimeout(() => this.painter?.refreshCursor(), 100);
    }
  }

  applyModel(model, { preservePaint = false } = {}) {
    this.cancelCurrentStrokeIfAny();
    const oldStack =
      preservePaint && this.state.layers?.size === model.textureSize
        ? this.state.layers
        : null;
    if (!oldStack) {
      this.clearDecals({ silent: true });
      try {
        this.state.layers?.destroy();
      } catch {
        /* ignore */
      }
    }

    const stack = oldStack || new LayerStack(model.textureSize, {
      onCompositeChange: (canvas) => {
        if (this.viewer) this.viewer.updateTexture();
        this.scheduleTexturePreview();
      },
      onLayersChange: () => this.scheduleLayerUI(),
      onActiveChange: () => this.scheduleLayerUI(),
    });
    const baseName = '原始涂装';
    if (!oldStack) stack.reset(model.baseCanvas, { baseName, baseLocked: true });
    this.state.modelData = model;
    classifyParts(model);
    this.state.layers = stack;
    this.state.textureSize = model.textureSize;
    this.state.projectName = model.name || '未命名涂装';
    this.state.autoRotate = false;
    this.resetPartSelectionForModel();
    this.resetProjectFileState();

    if (this.viewer) {
      this.viewer.setModel(model);
      this.resetModelTransform();
      this.viewer.attachTexture(stack.compositeCanvas);
      this.viewer.setPartVisibility(this.state.hiddenPartIds, model.faceParts);
      this.viewer.setAutoRotate(false);
      if (oldStack) this.rebuildDecals();
    }
    this.el.autoRotateToggle.checked = false;
    this.updateTexMetaLayers();
    this.el.roughness.value = '80';
    this.el.metalness.value = '6';
    this.el.roughnessOut.textContent = '80%';
    this.el.metalnessOut.textContent = '6%';
    updateRangeFill(this.el.roughness);
    updateRangeFill(this.el.metalness);
    this.viewer?.setRoughness(0.8);
    this.viewer?.setMetalness(0.06);

    this.el.projectName.textContent = this.state.projectName;
    this.el.exportFilename.value = this.suggestBaseName();
    this.state.lastExportBase = this.el.exportFilename.value;
    this.resetHistory();
    if (!oldStack) this.resetTankTemplateSelection();
    this.markDirty(Boolean(oldStack));
    this.updateModelUI();
    this.updateTexturePreview();
    this.renderLayersPanel();
    this.updateFilePanel();
    this.updateSaveState();
    this.updateHistoryButtons();
    this.updateToolUI();
    this.setMode('paint');
    this.painter?.refreshCursor();
    document.title = `${this.state.projectName} — HANGAR 战雷涂装工坊`;
    setTimeout(() => this.viewer?.frameModel(undefined, { animate: true }), 50);
  }

  captureProjectSettings() {
    return {
      roughness: Number(this.el.roughness.value) || 0,
      metalness: Number(this.el.metalness.value) || 0,
      smoothShading: this.el.smoothShading.checked,
      wireframe: this.el.wireframeToggle.checked,
      floor: this.el.floorToggle.checked,
      autoRotate: this.el.autoRotateToggle.checked,
      brush: { ...this.state.brush },
      stamp: { ...this.state.stamp },
      fill: { ...this.state.fill },
      color: this.state.color,
      activePartId: this.state.activePartId,
      selectedPartIds: [...(this.state.selectedPartIds || [])],
      hiddenPartIds: [...this.state.hiddenPartIds],
      partCategoryFilter: this.state.partCategoryFilter,
      lastExportBase: this.state.lastExportBase,
    };
  }

  applyProjectSettings(settings = {}) {
    const roughness = clamp(Number(settings.roughness ?? 80), 0, 100);
    const metalness = clamp(Number(settings.metalness ?? 6), 0, 100);
    this.el.roughness.value = String(roughness);
    this.el.metalness.value = String(metalness);
    this.el.roughnessOut.textContent = `${Math.round(roughness)}%`;
    this.el.metalnessOut.textContent = `${Math.round(metalness)}%`;
    updateRangeFill(this.el.roughness);
    updateRangeFill(this.el.metalness);
    this.viewer?.setRoughness(roughness / 100);
    this.viewer?.setMetalness(metalness / 100);

    const smooth = settings.smoothShading !== false;
    this.el.smoothShading.checked = smooth;
    this.viewer?.setFlatShading(!smooth);

    this.state.wireframe = Boolean(settings.wireframe);
    this.el.wireframeToggle.checked = this.state.wireframe;
    this.viewer?.setWireframe(this.state.wireframe);
    this.el.stageWireBtn?.classList.toggle('is-active', this.state.wireframe);

    const floor = settings.floor !== false;
    this.el.floorToggle.checked = floor;
    this.viewer?.setFloorVisible(floor);

    this.state.autoRotate = Boolean(settings.autoRotate);
    this.el.autoRotateToggle.checked = this.state.autoRotate;
    this.viewer?.setAutoRotate(this.state.autoRotate);

    if (settings.brush) this.state.brush = { ...this.state.brush, ...settings.brush };
    if (settings.stamp) this.state.stamp = { ...this.state.stamp, ...settings.stamp };
    if (settings.fill) this.state.fill = { ...this.state.fill, ...settings.fill };
    if (settings.color) this.setColor(settings.color, { silent: true });
    if (settings.lastExportBase) this.state.lastExportBase = settings.lastExportBase;
    this.updateBrushUI();
    this.updateStampUI();
    this.updateFillUI();
  }

  async saveProject() {
    if (this.state.busy || this.state.projectSaving || !this.state.layers || !this.state.modelData) {
      if (!this.state.modelData) this.toasts.show('请先载入模型');
      return;
    }
    this.cancelCurrentStrokeIfAny();
    this.state.projectSaving = true;
    this.state.busy = true;
    this.el.appShell.classList.add('is-busy');
    this.painter?.hideCursor();
    this.showLoader({
      kicker: 'PROJECT SAVE',
      title: '正在打包工程',
      detail: '模型几何、图层与 UV 掩码将写入 .hangar 文件…',
    });
    this.setLoading(1, 'PROJECT SAVE', '准备工程数据…');
    this.updateFilePanel();
    try {
      const project = await buildProjectFile({
        model: this.state.modelData,
        layers: this.state.layers.layers,
        activeId: this.state.layers.activeId,
        projectName: this.state.projectName,
        settings: this.captureProjectSettings(),
        camera: this.viewer?.getCameraState?.() || null,
        decals: this.state.decals || [],
        onProgress: ({ percent, stage, detail }) => {
          this.setLoading(clamp(percent, 1, 96), 'PROJECT SAVE', detail || stage);
        },
      });
      this.setLoading(97, 'CHOOSE FILE', '选择工程保存位置…');
      await wait(100);
      const filename = this.state.projectFileBase
        ? `${this.state.projectFileBase}.hangar`
        : project.filename;
      const result = await saveFile({
        filename,
        blob: project.blob,
        mime: 'application/zip',
        filters: [{ name: 'HANGAR Project', extensions: ['hangar'] }],
      });
      if (result?.canceled || result?.saved === false) {
        this.toasts.show('已取消保存工程');
        return;
      }
      const fileName = result?.path ? baseName(result.path) : filename;
      this.state.projectFileName = fileName;
      this.state.projectFileBase = stripExtension(fileName);
      this.state.projectSavedAt = Date.now();
      this.state.projectSize = project.size || project.blob.size;
      this.markDirty(false);
      this.updateFilePanel();
      this.setLoading(100, 'SAVED', '工程已保存');
      await wait(260);
      this.toasts.success(`工程已保存：${fileName}`, 4200);
    } catch (error) {
      console.error('[HANGAR] Project save failed:', error);
      this.toasts.error(`工程保存失败：${error.message || error}`, 7000);
    } finally {
      this.state.projectSaving = false;
      this.state.busy = false;
      this.el.appShell.classList.remove('is-busy');
      this.hideLoader();
      this.updateFilePanel();
      this.updateSaveState();
      setTimeout(() => this.painter?.refreshCursor(), 100);
    }
  }

  async handleProjectOpen(file) {
    if (!file || this.state.busy) return;
    if (this.state.dirty) {
      const proceed = window.confirm(
        '当前工程包含尚未保存的修改。打开新工程会替换当前工作区，是否继续？',
      );
      if (!proceed) return;
    }
    this.cancelCurrentStrokeIfAny();
    this.state.busy = true;
    this.state.projectLoading = true;
    this.el.appShell.classList.add('is-busy');
    this.painter?.hideCursor();
    this.showLoader({
      kicker: 'PROJECT LOAD',
      title: '正在打开工程',
      detail: file.name,
    });
    this.setLoading(1, 'PROJECT LOAD', file.name);
    this.updateFilePanel();
    try {
      const project = await readProjectFile(file, {
        onProgress: ({ percent, stage, detail }) => {
          this.setLoading(clamp(percent, 1, 94), 'PROJECT LOAD', detail || stage);
        },
      });
      this.setLoading(96, 'BUILD VIEW', '恢复模型与图层…');
      this.applyProject(project, file);
      this.setLoading(100, 'READY', '工程已恢复');
      await wait(240);
      this.hideLoader();
      this.toasts.success(`工程已打开：${file.name}`, 4000);
    } catch (error) {
      console.error('[HANGAR] Project open failed:', error);
      this.hideLoader();
      this.toasts.error(`打开工程失败：${error.message || error}`, 8000);
    } finally {
      this.state.busy = false;
      this.state.projectLoading = false;
      this.el.appShell.classList.remove('is-busy');
      this.updateFilePanel();
      this.updateSaveState();
      this.updateHistoryButtons();
      setTimeout(() => this.painter?.refreshCursor(), 100);
    }
  }

  applyProject(project, file) {
    this.cancelCurrentStrokeIfAny();
    this.clearDecals({ silent: true });
    try {
      this.state.layers?.destroy();
    } catch {
      /* ignore */
    }
    const stack = new LayerStack(project.model.textureSize, {
      onCompositeChange: (canvas) => {
        if (this.viewer) this.viewer.updateTexture();
        this.scheduleTexturePreview();
      },
      onLayersChange: () => this.scheduleLayerUI(),
      onActiveChange: () => this.scheduleLayerUI(),
    });
    const entries = project.layerCanvases.map((canvas, index) => {
      const meta = project.layers[index] || {};
      return {
        canvas,
        name: meta.name || `图层 ${index + 1}`,
        opacity: meta.opacity,
        blend: meta.blend,
        visible: meta.visible,
        locked: meta.locked,
        decal: meta.decal,
      };
    });
    if (!entries.length) throw new Error('工程没有可恢复的图层');
    stack.restoreLayers(entries, project.activeIndex);
    project.model.baseCanvas = stack.compositeCanvas;

    this.state.modelData = project.model;
    this.state.layers = stack;
    this.state.textureSize = project.model.textureSize;
    this.state.projectName = project.projectName || project.model.name || '涂装工程';
    this.state.projectFileName = file.name;
    this.state.projectFileBase = stripExtension(file.name);
    this.state.projectSavedAt = file.lastModified || Date.now();
    this.state.projectSize = file.size;
    this.state.autoRotate = false;
    this.resetPartSelectionForModel();

    classifyParts(project.model);
    if (this.viewer) {
      this.viewer.setModel(project.model);
      this.viewer.attachTexture(stack.compositeCanvas);
      if (project.camera) this.viewer.setCameraState(project.camera);
    }
    this.applyProjectSettings(project.settings);
    const hiddenParts = Array.isArray(project.settings?.hiddenPartIds)
      ? project.settings.hiddenPartIds
      : [];
    this.state.hiddenPartIds = new Set(
      hiddenParts
        .map(Number)
        .filter((id) => project.model.parts?.some((part) => part.id === id)),
    );
    this.state.partCategoryFilter =
      project.settings?.partCategoryFilter || 'all';
    this.viewer?.setPartVisibility(
      this.state.hiddenPartIds,
      project.model.faceParts,
    );
    const savedPartId = project.settings?.activePartId;
    const savedSelected = Array.isArray(project.settings?.selectedPartIds)
      ? project.settings.selectedPartIds
          .map(Number)
          .filter(
            (id) =>
              !this.state.hiddenPartIds.has(id) &&
              project.model.parts?.some((part) => part.id === id),
          )
      : [];
    this.state.selectedPartIds = new Set(savedSelected);
    if (
      savedPartId != null &&
      !this.state.hiddenPartIds.has(savedPartId) &&
      project.model.parts?.some((part) => part.id === savedPartId)
    ) {
      this.state.activePartId = savedPartId;
      if (!this.state.selectedPartIds.size) this.state.selectedPartIds.add(savedPartId);
      this.viewer?.setPartHighlights(
        project.model.faceParts,
        this.state.selectedPartIds,
      );
    }
    this.renderPartList();
    this.restoreProjectDecals(project.decals || []);
    this.el.projectName.textContent = this.state.projectName;
    this.el.exportFilename.value = this.suggestBaseName();
    this.state.lastExportBase = this.el.exportFilename.value;
    this.resetHistory();
    this.resetTankTemplateSelection();
    this.markDirty(false);
    this.updateTexMetaLayers();
    this.updateModelUI();
    this.updateTexturePreview();
    this.renderLayersPanel();
    this.updateFilePanel();
    this.updateSaveState();
    this.updateHistoryButtons();
    this.updateToolUI();
    this.setMode('paint');
    this.setPanel('files');
    this.painter?.refreshCursor();
    document.title = `${this.state.projectName} — HANGAR 战雷涂装工坊`;
  }

  async quickSavePng() {
    if (!this.state.layers || this.state.busy) return;
    try {
      const baked = await this.buildExportCanvas();
      const exportStack = { ...this.state.layers, compositeCanvas: baked };
      const result = await exportTexture(exportStack, this.state.projectName);
      if (!result?.canceled) {
        this.toasts.success(
          result?.path && result.path !== result.filename
            ? `皮肤贴图已保存：${result.path}`
            : '皮肤贴图已保存为 PNG',
          4200,
        );
      }
    } catch (error) {
      this.toasts.error(`保存 PNG 失败：${error.message || error}`, 6000);
    }
  }

  updateModelUI() {
    const model = this.state.modelData;
    if (!model) return;
    if (this.el.workspaceEmpty) this.el.workspaceEmpty.hidden = true;
    const stats = model.stats;
    if (stats.tankTextures?.length && !stats.bodyOnly) {
      this.state.exportFormat = 'tankpack';
    } else if (this.state.exportFormat === 'tankpack') {
      this.state.exportFormat = 'glb';
    }
    const format = model.format || 'MODEL';
    this.el.modelFormatBadge.textContent = format;
    this.el.stageFormat.textContent = format;
    this.el.modelCardName.textContent = model.name || '未命名模型';
    this.el.modelCardMeta.textContent = `本地文件 / ${formatNumber(
      stats.sourceTriangles,
    )} 三角面`;
    this.el.stageModelName.textContent = model.name || '未命名模型';
    this.el.stageModelMeta.textContent = `${formatCompact(stats.sourceTriangles)} TRI · ${Math.round(
      stats.textureSize / 1024,
    )}K TEX`;
    this.el.statTris.textContent = formatNumber(stats.sourceTriangles);
    this.el.statVerts.textContent = formatNumber(stats.sourceVertices);
    const originalUv = stats.uvMode === 'original';
    const materialTiles = stats.uvMode === 'material-tiles';
    this.el.statCharts.textContent = originalUv
      ? '原生'
      : materialTiles
        ? `${formatNumber(stats.materialTiles || stats.materials)} 分区`
        : formatNumber(stats.charts);
    this.el.statMats.textContent = formatNumber(stats.materials);
    this.el.textureSizeLabel.textContent = `${stats.textureSize} × ${stats.textureSize}`;
    this.el.uvFillLabel.textContent = `${Math.round(stats.utilization * 100)}%`;
    this.el.sourceFormatLabel.textContent = `${format}${
      model.fileSize ? ` · ${formatBytes(model.fileSize)}` : ''
    }`;
    this.el.statusModel.textContent = (model.name || 'MODEL').toUpperCase().slice(0, 32);
    this.el.statusTriangles.textContent = `${formatCompact(stats.sourceTriangles)} TRIS`;
    this.el.texMetaSize.textContent = `${stats.textureSize} × ${stats.textureSize}`;
    this.el.texMetaCharts.textContent = originalUv
      ? '保留原始 UV 坐标'
      : materialTiles
        ? `${formatNumber(stats.materialTiles || stats.materials)} 个材质分区`
        : `${formatNumber(stats.charts)} 个 UV 岛`;
    this.el.texMetaSource.textContent = format;
    this.el.texMetaUvNote.textContent = originalUv
      ? '直接使用模型原生 UV，无需重新展开'
      : materialTiles
        ? '保留各材质的原始 UV，按材质排入共享贴图'
        : 'UV 由 xatlas 自动生成';
    this.el.exportUvLabel.textContent = originalUv
      ? `ORIGINAL UV · 4K`
      : materialTiles
        ? `NATIVE MATERIALS · 4K`
        : `${Math.round(stats.utilization * 100)}% · 4K`;
    this.updateStampUI();
    this.updateToolUI();
  }

  suggestBaseName() {
    const raw = String(this.state.projectName || 'warpaint')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '_')
      .replace(/^[_ .-]+|[_ .-]+$/g, '')
      .slice(0, 80);
    return raw || buildSuggestedFilename(this.state.projectName);
  }

  // ---------------------------------------------------------------------
  // Loading overlay
  // ---------------------------------------------------------------------

  showLoader({ kicker = 'PROCESSING', title = '正在处理', detail = '' } = {}) {
    if (!this.el.loadingOverlay) return;
    this._loadingProgress = 0;
    this.el.loadingOverlay.classList.add('is-visible');
    this.el.loadingKicker.textContent = kicker;
    this.el.loadingTitle.textContent = title;
    this.el.loadingDetail.textContent = detail;
    this.el.loadingBar.style.width = '0%';
    this.el.loadingPct.textContent = '0%';
    this.el.loadingPhase.textContent = 'BOOT';
  }

  setLoading(progress, phase = '', detail = '') {
    const raw = clamp(Number(progress) || 0, 0, 100);
    this._loadingProgress = Math.max(this._loadingProgress || 0, raw);
    const value = this._loadingProgress;
    if (this.el.loadingBar) this.el.loadingBar.style.width = `${value}%`;
    if (this.el.loadingPct) this.el.loadingPct.textContent = `${Math.round(value)}%`;
    if (phase && this.el.loadingPhase) this.el.loadingPhase.textContent = phase;
    if (detail && this.el.loadingDetail) this.el.loadingDetail.textContent = detail;
  }

  hideLoader() {
    if (!this.el.loadingOverlay) return;
    this.el.loadingOverlay.classList.remove('is-visible');
  }

  // ---------------------------------------------------------------------
  // Tools & modes
  // ---------------------------------------------------------------------

  setTool(tool) {
    if (!TOOL_META[tool]) return;
    if (tool !== 'shape') this.clearShapePreview();
    if (tool !== 'stamp') {
      this.cancelEtchSession();
      this.clearEtchStencil();
      this.hideDecalPreview();
    }
    if (this.state.tool === tool && this.state.mode === 'paint') {
      this.updateToolUI();
      return;
    }
    this.state.tool = tool;
    this.state.mode = 'paint';
    this.applyInteractionMode();
    this.updateToolUI();
    this.painter?.refreshCursor();
  }

  setMode(mode) {
    if (this.painter?.isDrawing) return;
    this.state.mode = mode === 'view' ? 'view' : 'paint';
    this.applyInteractionMode();
    this.updateToolUI();
    this.syncModeButtons();
    this.painter?.refreshCursor();
  }

  applyInteractionMode() {
    if (!this.viewer) return;
    const viewing = this.state.mode === 'view' || this.state.spaceHeld;
    if (viewing) this.hideDecalPreview();
    this.viewer.setViewMode(viewing ? 'view' : 'paint');
    this.el.stage.classList.toggle('is-view-mode', viewing);
    this.el.stage.classList.toggle('is-paint-mode', !viewing);
    this.el.stage.classList.toggle('is-space-nav', this.state.spaceHeld && this.state.mode !== 'view');
    this.el.stage.classList.toggle(
      'is-brush-tool',
      !viewing &&
        ['brush', 'eraser', 'stamp', 'rect', 'ellipse', 'line'].includes(this.state.tool),
    );
    if (viewing) this.painter?.hideCursor();
  }

  syncModeButtons() {
    $$('.mode-btn').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.mode === this.state.mode);
    });
    const viewTool = this.el.rail.querySelector('[data-tool="view"]');
    viewTool?.classList.toggle('is-active', this.state.mode === 'view');
    $$('[data-tool]', this.el.rail).forEach((button) => {
      if (button.dataset.tool === 'view') return;
      button.classList.toggle(
        'is-active',
        this.state.mode === 'paint' && button.dataset.tool === this.state.tool,
      );
    });
  }

  updateToolUI() {
    const meta = TOOL_META[this.state.tool] || TOOL_META.brush;
    this.el.toolHeadIcon.innerHTML = icon(meta.icon, 18);
    this.el.toolKicker.textContent = meta.kicker;
    this.el.toolTitle.textContent = meta.title;
    this.el.toolDescription.textContent = meta.description;
    this.el.readoutKicker.textContent = meta.readoutKicker;
    this.el.readoutTool.textContent = meta.readoutTool;

    const tool = this.state.tool;
    const isStamp = tool === 'stamp';
    const isEtch = isStamp && this.state.stamp.mode === 'etch';
    if (this.el.brushSizeLabel) {
      this.el.brushSizeLabel.textContent = isStamp
        ? isEtch
          ? '图案尺寸'
          : '贴花尺寸'
        : '笔刷大小';
    }
    const isShape = tool === 'shape';
    const showColor =
      (['brush', 'fill', 'picker', 'stamp'].includes(tool) || isShape) && !isStamp;
    this.el.colorSection.hidden = !showColor;
    this.el.stampSection.hidden = !isStamp;
    this.el.shapeSection.hidden = !isShape;
    this.el.brushSection.hidden = !['brush', 'eraser', 'stamp'].includes(tool) && !isShape;
    if (this.el.shapeApplyBtn) {
      this.el.shapeApplyBtn.disabled = !this._shapePending;
      this.el.shapeCancelBtn.disabled = !this._shapePending;
    }
    this.el.fillSection.hidden = tool !== 'fill';
    this.el.brushPreviewLabel.hidden = isStamp;

    const hideForStamp = isStamp;
    const hardnessField = this.el.brushHardness.closest('.slider-field');
    const opacityField = this.el.brushOpacity.closest('.slider-field');
    const flowField = this.el.brushFlow.closest('.slider-field');
    const spacingField = this.el.brushSpacing.closest('.slider-field');
    const presetsHeading = $('.presets-heading', this.el.brushSection);
    if (hardnessField) hardnessField.hidden = isStamp && !isEtch;
    if (opacityField) opacityField.hidden = hideForStamp;
    if (flowField) flowField.hidden = hideForStamp;
    if (spacingField) spacingField.hidden = hideForStamp;
    if (presetsHeading) presetsHeading.hidden = hideForStamp;
    this.el.brushPresets.hidden = hideForStamp;
    this.el.pressureToggle.closest('.switch-row').hidden = hideForStamp;
    const sizeLabel = this.el.brushSize.closest('.slider-field')?.querySelector('label');
    if (sizeLabel) {
      sizeLabel.textContent = isStamp
        ? isEtch
          ? '图案尺寸'
          : '贴花尺寸'
        : '笔刷大小';
    }
    if (!isStamp && this.state.brush.size > 320) this.state.brush.size = 320;
    const sizeMax = isStamp ? 1000 : 320;
    this.el.brushSize.max = String(sizeMax);
    this.el.decalSizeWrap.hidden = !isStamp;
    this.el.decalSizeInput.hidden = !isStamp;
    this.el.brushSizeOut.hidden = isStamp;
    if (this.el.brushSizeScale) {
      this.el.brushSizeScale.innerHTML = isStamp
        ? '<span>1</span><span>250</span><span>500</span><span>750</span><span>1000</span>'
        : '<span>1</span><span>80</span><span>160</span><span>240</span><span>320</span>';
    }
    if (isStamp) {
      const selected = this.getSelectedDecal();
      const size = selected
        ? clamp(Math.round(selected.screenSize), 1, 1000)
        : clamp(Math.round(this.state.brush.size), 1, 1000);
      if (selected) this.state.brush.size = size;
      this.el.brushSize.value = String(size);
      this.el.decalSizeInput.value = String(size);
      updateRangeFill(this.el.brushSize);
    } else {
      this.el.brushSize.value = String(this.state.brush.size);
      this.el.brushSizeOut.textContent = `${this.state.brush.size} px`;
      updateRangeFill(this.el.brushSize);
    }
    this.el.brushPresetName.textContent = isStamp
      ? '贴花图章'
      : PRESET_NAMES[this.state.brush.preset] || PRESET_NAMES.custom;

    this.syncModeButtons();
    this.applyInteractionMode();
    this.el.stage.classList.toggle('is-brush-tool', this.state.mode === 'paint' && this.isCursorTool());
    this.updateHints();
    this.updateReadout();
    this.painter?.refreshCursor();
  }

  isCursorTool() {
    return ['brush', 'eraser', 'stamp'].includes(this.state.tool);
  }

  updateHints() {
    const meta = TOOL_META[this.state.tool] || TOOL_META.brush;
    let hint = meta.hint;
    if (this.state.tool === 'stamp') {
      hint =
        this.state.stamp.mode === 'etch'
          ? '笔触刻蚀：单击定位 → 按住左键涂抹 · Ctrl+右键旋转 · Shift+右键缩放'
          : '单击投影：移动对位后单击 · Ctrl+右键旋转 · Shift+右键缩放';
    }
    if (this.state.mode === 'view') hint = '左键旋转视角 · 中键平移 · 滚轮缩放 · V 返回绘制';
    if (this.state.spaceHeld) hint = '临时观察模式：松开空格返回绘制';
    this.el.viewHint.textContent = hint;
    this.el.statusHint.textContent = hint;
  }

  // ---------------------------------------------------------------------
  // Color / brush UI
  // ---------------------------------------------------------------------

  renderPalette() {
    this.el.swatchGrid.innerHTML = PALETTE.map(
      (color) =>
        `<button class="swatch${color.hex === this.state.brush.color ? ' is-active' : ''}" data-color="${color.hex}" title="${color.name} ${color.hex.toUpperCase()}" style="background:${color.hex}"></button>`,
    ).join('');
  }

  applyStoredVisualSettings() {
    this.setColor(this.state.brush.color, { silent: true });
    this.updateBrushUI();
    this.updateStampUI();
    this.updateFillUI();
    [
      this.el.brushSize,
      this.el.brushHardness,
      this.el.brushOpacity,
      this.el.brushFlow,
      this.el.brushSpacing,
      this.el.stampOpacity,
      this.el.stampRotation,
      this.el.fillTolerance,
      this.el.fillOpacity,
      this.el.roughness,
      this.el.metalness,
    ].forEach(updateRangeFill);
    this.el.brushSizeOut.textContent = `${this.state.brush.size} px`;
    this.el.brushHardnessOut.textContent = `${this.state.brush.hardness}%`;
    this.el.brushOpacityOut.textContent = `${this.state.brush.opacity}%`;
    this.el.brushFlowOut.textContent = `${this.state.brush.flow}%`;
    this.el.brushSpacingOut.textContent = `${this.state.brush.spacing}%`;
    this.el.pressureToggle.checked = Boolean(this.state.brush.pressure);
  }

  setColor(hex, { fromInput = false, picked = false, silent = false } = {}) {
    const color = normalizeHex(hex, this.state.brush.color);
    this.state.brush.color = color;
    this.state.color = color;
    if (!fromInput) this.el.colorInput.value = color;
    this.el.hexInput.value = color.replace('#', '').toUpperCase();
    this.el.colorPreviewFill.style.background = color;
    this.el.readoutSwatch.style.background = color;
    document.documentElement.style.setProperty('--brush-color', color);
    $$('.swatch', this.el.swatchGrid).forEach((swatch) => {
      swatch.classList.toggle('is-active', swatch.dataset.color.toLowerCase() === color.toLowerCase());
    });
    this.painter?.refreshCursor();
    if (!silent) this.saveSettingsSoon();
    if (picked) this.updateToolUI?.();
  }

  updateReadout() {
    const meta = TOOL_META[this.state.tool] || TOOL_META.brush;
    const tool = this.state.tool;
    this.el.readoutKicker.textContent = meta.readoutKicker;
    this.el.readoutTool.textContent = meta.readoutTool;
    if (tool === 'fill') {
      this.el.readoutSizeLabel.textContent = 'TOLERANCE';
      this.el.readoutSize.textContent = String(this.state.fill.tolerance);
      this.el.readoutOpacityLabel.textContent = 'FILL';
      this.el.readoutOpacity.textContent = `${this.state.fill.opacity}%`;
    } else if (tool === 'stamp') {
      const selected = this.getSelectedDecal();
      this.el.readoutSizeLabel.textContent = 'DECAL SIZE';
      this.el.readoutSize.textContent = String(
        selected ? Math.round(selected.screenSize) : this.state.brush.size,
      );
      this.el.readoutOpacityLabel.textContent = 'DECAL';
      this.el.readoutOpacity.textContent = `${
        selected ? selected.opacity : this.state.stamp.opacity
      }%`;
    } else if (tool === 'picker') {
      this.el.readoutSizeLabel.textContent = 'MODE';
      this.el.readoutSize.textContent = 'PICK';
      this.el.readoutOpacityLabel.textContent = 'STATUS';
      this.el.readoutOpacity.textContent = 'READY';
    } else {
      this.el.readoutSizeLabel.textContent = 'SIZE';
      this.el.readoutSize.textContent = String(this.state.brush.size);
      this.el.readoutOpacityLabel.textContent = 'OPACITY';
      this.el.readoutOpacity.textContent = `${this.state.brush.opacity}%`;
    }
    this.el.readoutSwatch.style.background = this.state.brush.color;
  }

  updateBrushReadout() {
    this.el.brushPreviewLabel.textContent = `${this.state.brush.size} px`;
    this.el.brushPreviewRing.style.width = `${clamp(10 + this.state.brush.size * 0.16, 10, 33)}px`;
    this.el.brushPreviewRing.style.height = `${clamp(10 + this.state.brush.size * 0.16, 10, 33)}px`;
    document.documentElement.style.setProperty('--brush-color', this.state.brush.color);
    this.el.brushPresetName.textContent =
      this.state.tool === 'stamp'
        ? '独立贴花'
        : PRESET_NAMES[this.state.brush.preset] || PRESET_NAMES.custom;
    this.updateReadout();
  }

  updateBrushUI() {
    const brush = this.state.brush;
    const fields = [
      [this.el.brushSize, brush.size, this.el.brushSizeOut, `${brush.size} px`],
      [this.el.brushHardness, brush.hardness, this.el.brushHardnessOut, `${brush.hardness}%`],
      [this.el.brushOpacity, brush.opacity, this.el.brushOpacityOut, `${brush.opacity}%`],
      [this.el.brushFlow, brush.flow, this.el.brushFlowOut, `${brush.flow}%`],
      [this.el.brushSpacing, brush.spacing, this.el.brushSpacingOut, `${brush.spacing}%`],
    ];
    fields.forEach(([input, value, output, text]) => {
      if (!input) return;
      input.value = String(value);
      if (output) output.textContent = text;
      updateRangeFill(input);
    });
    this.el.pressureToggle.checked = Boolean(brush.pressure);
    this._syncPresetButtons();
    this.updateBrushReadout();
    this.painter?.refreshCursor();
  }

  markBrushPresetCustom(changedKey) {
    if (!this.state.brush.preset) {
      this._syncPresetButtons();
      return;
    }
    this.state.brush.preset = null;
    this.el.brushPresetName.textContent = PRESET_NAMES.custom;
    this._syncPresetButtons();
    this.saveSettingsSoon();
  }

  _syncPresetButtons() {
    $$('[data-preset]', this.el.brushPresets).forEach((button) => {
      button.classList.toggle('is-active', button.dataset.preset === this.state.brush.preset);
    });
  }

  applyBrushPreset(name) {
    const preset = BRUSH_PRESETS[name];
    if (!preset) return;
    Object.assign(this.state.brush, preset, { preset: name });
    this.updateBrushUI();
    this.saveSettingsSoon();
    this.toasts.show(`已切换到「${PRESET_NAMES[name] || name}」笔刷`);
  }

  updateStampUI() {
    const selected = this.getSelectedDecal();
    const asset =
      this.assetLibrary?.assetById(this.state.stamp.assetId) || this.assetLibrary?.selected;
    if (asset) this.state.stamp.assetId = asset.id;
    const display = selected
      ? {
          src: selected.imageSrc,
          name: selected.name,
          meta: `原生 ${selected.imageWidth} × ${selected.imageHeight} · 投影贴花`,
        }
      : asset
        ? { src: asset.src, name: asset.name, meta: assetSummary(asset) }
        : null;
    this.el.stampSelected.innerHTML = `
      <span class="stamp-thumb${display ? ' has-image' : ''}"><img id="stampThumbImg" alt="" ${display ? `src="${display.src}"` : ''}/><i>选择素材</i></span>
      <div><b id="stampName">${display ? escapeHtml(display.name) : '未选择图片'}</b><small id="stampMeta">${
        display ? display.meta : '前往左侧素材面板'
      }</small></div>
      <button class="icon-btn icon-btn-sm" id="stampChooseBtn" title="打开素材库" data-icon="images"></button>
    `;
    hydrateIcons(this.el.stampSelected);
    this.el.stampThumbImg = document.getElementById('stampThumbImg');
    this.el.stampName = document.getElementById('stampName');
    this.el.stampMeta = document.getElementById('stampMeta');
    this.el.stampChooseBtn = document.getElementById('stampChooseBtn');
    this.el.stampChooseBtn?.addEventListener('click', () => {
      this.setPanel('assets');
      this.painter?.hideCursor();
    });

    const blend = selected ? selected.blend : this.state.stamp.blend;
    const opacity = selected ? selected.opacity : this.state.stamp.opacity;
    const rotation = selected ? selected.rotation : this.state.stamp.rotation;
    const screenSize = selected
      ? clamp(Math.round(selected.screenSize), 1, 1000)
      : clamp(Math.round(this.state.brush.size), 1, 1000);
    const stampMode = this.state.stamp.mode === 'etch' ? 'etch' : 'project';
    $$('[data-stamp-mode]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.stampMode === stampMode);
    });
    if (this.el.etchControls) this.el.etchControls.hidden = stampMode !== 'etch';
    if (this.el.etchBrushSize) {
      const etchSize = clamp(Number(this.state.stamp.brushSize) || 48, 2, 256);
      this.el.etchBrushSize.value = String(etchSize);
      if (this.el.etchBrushSizeOut) this.el.etchBrushSizeOut.textContent = `${etchSize} px`;
      updateRangeFill(this.el.etchBrushSize);
    }
    if (this.el.brushSizeLabel) {
      this.el.brushSizeLabel.textContent = stampMode === 'etch' ? '图案尺寸' : '贴花尺寸';
    }
    if (this.el.stampNote) {
      this.el.stampNote.textContent =
        stampMode === 'etch'
          ? '先单击模型确定位置，再按住左键在图案上涂抹；只有笔刷经过的区域会生成高精度刻蚀贴花，换位置单击会新建一张。Ctrl+右键旋转、Shift+右键缩放整个图案。'
          : '选中素材后移动鼠标对位，单击把完整图案投影为独立贴花；Ctrl+右键旋转、Shift+右键缩放。';
    }
    this.el.stampBlend.value = blend;
    this.el.stampOpacity.value = String(opacity);
    this.el.stampOpacityOut.textContent = `${opacity}%`;
    this.el.stampRotation.value = String(rotation);
    this.el.stampRotationOut.textContent = `${rotation}°`;
    this.el.brushSize.value = String(screenSize);
    this.el.brushSizeOut.textContent = `${screenSize} px`;
    if (this.el.decalSizeInput) this.el.decalSizeInput.value = String(screenSize);
    updateRangeFill(this.el.stampOpacity);
    updateRangeFill(this.el.stampRotation);
    updateRangeFill(this.el.brushSize);
    this.syncStampFlipButtons();
    this.renderDecalObjects();
    this.updateReadout();
    this.painter?.refreshCursor();
    this.syncDecalPreview();
  }

  syncStampFlipButtons() {
    const selected = this.getSelectedDecal();
    const flipX = selected ? selected.flipX : this.state.stamp.flipX;
    const flipY = selected ? selected.flipY : this.state.stamp.flipY;
    this.el.stampFlipX.classList.toggle('is-active', flipX);
    this.el.stampFlipY.classList.toggle('is-active', flipY);
  }

  updateFillUI() {
    this.el.fillTolerance.value = String(this.state.fill.tolerance);
    this.el.fillToleranceOut.textContent = String(this.state.fill.tolerance);
    this.el.fillOpacity.value = String(this.state.fill.opacity);
    this.el.fillOpacityOut.textContent = `${this.state.fill.opacity}%`;
    updateRangeFill(this.el.fillTolerance);
    updateRangeFill(this.el.fillOpacity);
    this.updateReadout();
  }

  // ---------------------------------------------------------------------
  // Panels & assets
  // ---------------------------------------------------------------------

  setPanel(panel) {
    if (!['layers', 'assets', 'model', 'parts', 'files'].includes(panel)) return;
    this.state.panel = panel;
    ['layers', 'assets', 'model', 'parts', 'files'].forEach((name) => {
      const pane = this.el[`pane${name[0].toUpperCase()}${name.slice(1)}`];
      pane?.classList.toggle('is-active', name === panel);
    });
    if (panel === 'parts') this.renderPartList();
    $$('.rail-panel-group [data-panel]').forEach((button) => {
      button.classList.toggle('is-panel-active', button.dataset.panel === panel);
    });
    this.updatePanelHeader();
    this.painter?.hideCursor();
  }

  updatePanelHeader() {
    const panel = this.state.panel;
    const meta = {
      layers: { kicker: 'LAYER STACK', title: '图层', count: String(this.state.layers?.layers.length || 0) },
      assets: {
        kicker: 'IMAGE ASSETS',
        title: '图片素材',
        count: String(this.assetLibrary?.assets.length || 0),
      },
      model: { kicker: 'MODEL INFO', title: '模型', count: this.state.modelData ? '01' : '—' },
      parts: {
        kicker: 'PART SELECTION',
        title: '部件',
        count: String(this.state.modelData?.parts?.length || 0),
      },
      files: {
        kicker: 'PROJECT & FILES',
        title: '文件',
        count: this.state.projectFileName ? '01' : '—',
      },
    }[panel];
    if (!meta) return;
    this.el.panelKicker.textContent = meta.kicker;
    this.el.panelTitle.textContent = meta.title;
    this.el.panelCount.textContent = meta.count;
  }

  handleAssetsChanged() {
    this.renderAssets();
    this.updateStampUI();
    this.updatePanelHeader();
  }

  renderAssets() {
    if (!this.assetLibrary) return;
    const assets = this.assetLibrary.assets;
    this.state.assetCount = assets.length;
    this.el.assetCount.textContent = String(assets.length);
    if (!assets.length) {
      this.el.assetGrid.innerHTML = `<div class="layer-empty">还没有素材</div>`;
      return;
    }
    this.el.assetGrid.innerHTML = assets
      .map((asset) =>
        assetCardHtml(asset, asset.id === this.assetLibrary.selectedId, !asset.builtin),
      )
      .join('');
    // Image cards use pointer dragging instead of native HTML5 button drags.
    $$('.asset-card', this.el.assetGrid).forEach((card) => {
      card.setAttribute('draggable', 'false');
    });
    this.updatePanelHeader();
  }

  selectAsset(id, { toast = true } = {}) {
    const asset = this.assetLibrary?.assetById(id);
    if (!asset) return;
    this.clearEtchStencil();
    this.assetLibrary.select(id);
    this.state.stamp.assetId = id;
    this.state.selectedDecalId = null;
    this.setTool('stamp');
    this.setPanel('assets');
    this.updateStampUI();
    this.painter?.refreshCursor();
    if (toast) {
      this.toasts.show(
        `已选择「${asset.name}」· 移动鼠标对位，单击投影到模型；Ctrl+右键旋转，Shift+右键缩放`,
        'info',
        4200,
      );
    }
    if (this._lastStagePointer) {
      this.updateDecalPreviewAt(
        this._lastStagePointer.clientX,
        this._lastStagePointer.clientY,
      );
    }
  }

  setStampMode(mode) {
    const next = mode === 'project' ? 'project' : 'etch';
    if (this.state.stamp.mode === next) return;
    this.cancelEtchSession();
    this.clearEtchStencil();
    this.state.stamp.mode = next;
    if (next === 'etch') this.state.selectedDecalId = null;
    this.hideDecalPreview();
    this.updateStampUI();
    this.updateToolUI();
    this.painter?.refreshCursor();
    this.saveSettingsSoon();
    this.toasts.show(
      next === 'etch'
        ? '笔触刻蚀：左键在图案上拖动，刷到的区域会生成高精度刻蚀贴花。'
        : '单击投影：单击把完整图案投影为一个独立贴花对象。',
      'info',
      3600,
    );
  }

  getActiveStampAsset() {
    return (
      this.assetLibrary?.assetById(this.state.stamp.assetId) ||
      this.assetLibrary?.selected ||
      null
    );
  }

  canPreviewDecal() {
    return Boolean(
      this.state.tool === 'stamp' &&
        this.state.mode === 'paint' &&
        !this.state.spaceHeld &&
        !this.state.busy &&
        !this.state.selectedDecalId &&
        !this.state.decalPlacing &&
        !this._etchFinalizing &&
        !this.painter?.etching &&
        !this._assetPointer?.dragging &&
        this.getActiveStampAsset(),
    );
  }

  hideDecalPreview() {
    this._decalPreviewPosition = null;
    if (this.el.decalStampPreview) this.el.decalStampPreview.hidden = true;
  }

  clearEtchStencil({ deselect = true } = {}) {
    this.cancelEtchSession();
    this.removeEtchLiveDecal();
    this._etchStencil = null;
    this._etchPending = null;
    if (deselect && this.state.selectedDecalId) {
      this.state.selectedDecalId = null;
      this.renderDecalObjects();
      this.updateStampUI();
    }
    this.el.decalStampPreview?.classList.remove('is-stencil-anchored');
    this.hideDecalPreview();
    this.painter?.refreshCursor();
  }

  removeEtchLiveDecal() {
    const live = this._etchLive;
    if (!live) return;
    this._etchLive = null;
    if (live.frame) cancelAnimationFrame(live.frame);
    const decal = live.decal;
    const index = this.state.decals.indexOf(decal);
    if (index >= 0) this.state.decals.splice(index, 1);
    if (this.state.selectedDecalId === decal.id) {
      this.state.selectedDecalId = null;
    }
    decal.dispose();
    this.renderDecalObjects();
    this.updateStampUI();
  }

  syncEtchStencilPreview() {
    if (this._etchLive) {
      this.hideDecalPreview();
      return;
    }
    const stencil = this._etchStencil;
    const preview = this.el.decalStampPreview;
    const image = this.el.decalStampPreviewImage;
    const asset = this.getActiveStampAsset();
    if (!stencil || !preview || !image || !asset || !this.canPreviewDecal()) {
      this.hideDecalPreview();
      return;
    }
    const aspect = (asset.height || 1) / Math.max(1, asset.width || 1);
    const width = clamp(Math.round(this.state.brush.size), 1, 1000);
    const height = Math.max(1, Math.round(width * aspect));
    const rotation = Number(this.state.stamp.rotation) || 0;
    stencil.width = width;
    stencil.height = height;
    stencil.rotation = rotation;
    stencil.assetId = asset.id;
    if (image.getAttribute('src') !== asset.src) image.src = asset.src;
    image.alt = asset.name || '贴花预览';
    if (this.el.decalStampPreviewLabel) {
      this.el.decalStampPreviewLabel.textContent = '已定位 · 按住左键刻蚀';
    }
    const rect = this.el.stage.getBoundingClientRect();
    preview.style.left = `${stencil.centerX - rect.left}px`;
    preview.style.top = `${stencil.centerY - rect.top}px`;
    preview.style.width = `${width}px`;
    preview.style.height = `${height}px`;
    preview.style.transform = `translate(-50%, -50%) rotate(${-rotation}deg)`;
    image.style.transform = `scale(${this.state.stamp.flipX ? -1 : 1}, ${
      this.state.stamp.flipY ? -1 : 1
    })`;
    image.style.opacity = '0.42';
    preview.classList.add('is-stencil-anchored');
    preview.hidden = false;
  }

  async confirmEtchStencil(event) {
    if (
      event.button !== 0 ||
      this.state.stamp.mode !== 'etch' ||
      this.state.tool !== 'stamp' ||
      this.state.mode !== 'paint' ||
      this.state.busy ||
      this.state.selectedDecalId ||
      this._etchFinalizing ||
      this._etchSession ||
      this._etchPending ||
      this._etchLive
    ) {
      return false;
    }
    const asset = this.getActiveStampAsset();
    if (!asset) {
      this.toasts.error('请先在素材库选择一张贴花图片');
      return true;
    }
    event.preventDefault();
    event.stopPropagation();
    const pending = { pointerId: event.pointerId, assetId: asset.id };
    this._etchPending = pending;
    try {
      const image = await this.assetLibrary.getImage(asset);
      if (!image) throw new Error('贴花图片无法读取');
      if (
        this._etchPending !== pending ||
        this.state.stamp.mode !== 'etch' ||
        this.state.tool !== 'stamp'
      ) {
        return true;
      }
      const hit = this.viewer.getIntersection(
        event.clientX,
        event.clientY,
        this.decalFaceFilter(this.state.activePartId),
      );
      if (!hit?.point || !hit.face?.normal) {
        this.toasts.error('请把模板中心单击在模型表面');
        return true;
      }
      const etchPartId =
        hit?.object?.userData?.partId ?? this.state.activePartId;
      const combinedGeometry = this.viewer.getVisibleCombinedGeometry?.();
      const mesh = combinedGeometry
        ? new THREE.Mesh(combinedGeometry, this.viewer.material)
        : this.viewer.partMeshes?.find(
            (partMesh) => partMesh.userData.partId === etchPartId,
          ) || this.viewer.mesh;
      const camera = this.viewer.camera;
      const inverseModel = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
      const localAnchor = mesh.worldToLocal(hit.point.clone());
      const localNormal = hit.face.normal.clone().normalize();
      const anchorWorld = mesh.localToWorld(localAnchor.clone());
      const worldNormal = localNormal
        .clone()
        .transformDirection(mesh.matrixWorld)
        .normalize();
      if (worldNormal.dot(camera.position.clone().sub(anchorWorld)) < 0) {
        localNormal.negate();
      }
      const worldRight = new THREE.Vector3()
        .setFromMatrixColumn(camera.matrixWorld, 0)
        .normalize();
      let localRight = worldRight
        .transformDirection(inverseModel)
        .normalize();
      localRight.addScaledVector(localNormal, -localRight.dot(localNormal));
      if (localRight.lengthSq() < 1e-8) {
        localRight = new THREE.Vector3()
          .setFromMatrixColumn(camera.matrixWorld, 1)
          .normalize()
          .transformDirection(inverseModel)
          .normalize();
        localRight.addScaledVector(localNormal, -localRight.dot(localNormal));
      }
      localRight.normalize();
      const localUp = localNormal.clone().cross(localRight).normalize();
      const screenWidth = clamp(Math.round(this.state.brush.size), 2, 1000);
      const aspect = (image.naturalHeight || image.height || 1) /
        Math.max(1, image.naturalWidth || image.width || 1);
      const worldWidth = this.viewer.getWorldWidthForPixels(hit.point, screenWidth);
      const worldScale = mesh.getWorldScale(new THREE.Vector3()).x || 1;
      const localWidth = worldWidth / Math.max(0.0001, worldScale);
      const localHeight = localWidth * aspect;
      const rotation = Number(this.state.stamp.rotation) || 0;
      const radians = (rotation * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const rightRot = localRight
        .clone()
        .multiplyScalar(cos)
        .addScaledVector(localUp, sin)
        .normalize();
      const upRot = localUp
        .clone()
        .multiplyScalar(cos)
        .addScaledVector(localRight, -sin)
        .normalize();
      const naturalWidth = Math.max(
        1,
        image.naturalWidth || image.width || 1,
      );
      const naturalHeight = Math.max(
        1,
        image.naturalHeight || image.height || 1,
      );
      const decalResolution = Number(this.el.decalResolution?.value) || 4096;
      const textureScale = Math.min(
        1,
        decalResolution / Math.max(naturalWidth, naturalHeight),
      );
      const canvasWidth = Math.max(2, Math.round(naturalWidth * textureScale));
      const canvasHeight = Math.max(2, Math.round(naturalHeight * textureScale));
      const canvas = document.createElement('canvas');
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, canvasWidth, canvasHeight);
      const imageData = ctx.getImageData(0, 0, canvasWidth, canvasHeight);
      const sourceData = new Uint8ClampedArray(imageData.data);
      for (let i = 3; i < imageData.data.length; i += 4) {
        imageData.data[i] = Math.round(imageData.data[i] * 0.22);
      }
      ctx.putImageData(imageData, 0, 0);
      const mask = new Uint8ClampedArray(canvasWidth * canvasHeight);
      const decal = new DecalObject({
        name: '高精度刻蚀',
        assetId: asset.id,
        image: canvas,
        imageSrc: '',
        anchor: localAnchor,
        normal: localNormal,
        right: localRight,
        up: localUp,
        projection: 'screen',
        width: localWidth,
        height: localHeight,
        screenSize: screenWidth,
        rotation,
        flipX: Boolean(this.state.stamp.flipX),
        flipY: Boolean(this.state.stamp.flipY),
        opacity: Number(this.state.stamp.opacity) || 100,
        blend: this.state.stamp.blend,
        partId:
          hit?.object?.userData?.partId ?? this.state.activePartId,
      });
      const added = this.addDecalObject(decal, { history: false });
      if (!added) {
        this.toasts.error('这个位置没有可刻蚀的表面，请换一个位置');
        return true;
      }
      this._etchLive = {
        decal,
        canvas,
        ctx,
        imageData,
        sourceData,
        mask,
        width: canvasWidth,
        height: canvasHeight,
        anchor: localAnchor,
        normal: localNormal,
        right: localRight,
        up: localUp,
        rightRot,
        upRot,
        widthWorld: localWidth,
        heightWorld: localHeight,
        screenWidth,
        rotation,
        flipX: Boolean(this.state.stamp.flipX),
        flipY: Boolean(this.state.stamp.flipY),
        mesh,
        painted: 0,
        frame: 0,
      };
      this._etchStencil = {
        centerX: event.clientX,
        centerY: event.clientY,
        width: screenWidth,
        height: Math.max(1, Math.round(screenWidth * aspect)),
        rotation,
        assetId: asset.id,
      };
      this._decalPreviewPosition = null;
      this.hideDecalPreview();
      this.toasts.show('位置已确定，按住左键在图案上涂抹', 'info', 2800);
    } catch (error) {
      console.error('[HANGAR] Etch live decal failed:', error);
      this.toasts.error(`刻蚀贴花创建失败：${error.message || error}`);
    } finally {
      if (this._etchPending === pending) this._etchPending = null;
    }
    return true;
  }

  handleEtchPointerDown(event) {
    if (
      this.state.stamp.mode !== 'etch' ||
      this.state.tool !== 'stamp' ||
      this.state.mode !== 'paint' ||
      event.button !== 0
    ) {
      return false;
    }
    if (!this._etchLive && this.state.selectedDecalId) {
      this.state.selectedDecalId = null;
      this.updateStampUI();
    }
    const handled = this._etchLive
      ? this.beginEtchSession(event)
      : this.confirmEtchStencil(event);
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
    return handled;
  }

  syncDecalPreview() {
    const preview = this.el.decalStampPreview;
    const image = this.el.decalStampPreviewImage;
    if (!preview || !image) return;
    if (this._etchSession || this._etchPending || this._etchLive) return;
    if (this.state.stamp.mode === 'etch' && this._etchStencil) {
      this.syncEtchStencilPreview();
      return;
    }
    const asset = this.getActiveStampAsset();
    if (!asset || !this.canPreviewDecal() || !this._decalPreviewPosition) {
      preview.hidden = true;
      return;
    }
    if (image.getAttribute('src') !== asset.src) image.src = asset.src;
    image.alt = asset.name || '贴花预览';
    if (this.el.decalStampPreviewLabel) {
      this.el.decalStampPreviewLabel.textContent =
        this.state.stamp.mode === 'etch'
          ? '单击模型确定贴花位置'
          : '投影贴花 · 单击放置';
    }
    const aspect =
      (asset.height || 1) / Math.max(1, asset.width || 1);
    const width = clamp(Math.round(this.state.brush.size), 1, 1000);
    const height = Math.max(1, Math.round(width * aspect));
    preview.style.width = `${width}px`;
    preview.style.height = `${height}px`;
    const flipX = this.state.stamp.flipX ? -1 : 1;
    const flipY = this.state.stamp.flipY ? -1 : 1;
    if (this.state.stamp.mode === 'etch') {
      preview.style.transform = `translate(-50%, -50%) rotate(${-Number(
        this.state.stamp.rotation || 0,
      )}deg)`;
      image.style.transform = `scale(${flipX}, ${flipY})`;
    } else {
      preview.style.transform = `translate(-50%, -50%) rotate(${-Number(
        this.state.stamp.rotation || 0,
      )}deg) scale(${flipX}, ${flipY})`;
      image.style.transform = '';
    }
    image.style.opacity = String(
      0.82 * clamp(Number(this.state.stamp.opacity) || 100, 0, 100) / 100,
    );
    preview.classList.remove('is-stencil-anchored');
    preview.hidden = false;
  }

  updateDecalPreviewAt(clientX, clientY) {
    const preview = this.el.decalStampPreview;
    if (!preview || this._etchLive || !this.canPreviewDecal()) {
      this.hideDecalPreview();
      return;
    }
    if (this.state.stamp.mode === 'etch' && this._etchStencil) {
      this.syncEtchStencilPreview();
      return;
    }
    const rect = this.el.stage.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      this.hideDecalPreview();
      return;
    }
    preview.style.left = `${clientX - rect.left}px`;
    preview.style.top = `${clientY - rect.top}px`;
    this._decalPreviewPosition = { x: clientX, y: clientY };
    this.syncDecalPreview();
  }

  mapEtchPointerToCanvas(live, clientX, clientY) {
    let localPoint = null;
    const surfaceHit = this.viewer.getIntersection(
      clientX,
      clientY,
      this.decalFaceFilter(live.decal.partId),
    );
    if (surfaceHit?.point) {
      localPoint = live.mesh.worldToLocal(surfaceHit.point.clone());
    } else {
      if (!this._etchRaycaster) this._etchRaycaster = new THREE.Raycaster();
      const raycaster = this._etchRaycaster;
      raycaster.setFromCamera(
        this.viewer.pointerToNDC(clientX, clientY),
        this.viewer.camera,
      );
      const ray = raycaster.ray;
      const anchorWorld = live.mesh.localToWorld(
        new THREE.Vector3(live.anchor.x, live.anchor.y, live.anchor.z),
      );
      const normalWorld = live.normal
        .clone()
        .transformDirection(live.mesh.matrixWorld)
        .normalize();
      const denom = ray.direction.dot(normalWorld);
      if (Math.abs(denom) < 1e-8) return null;
      const t = anchorWorld.clone().sub(ray.origin).dot(normalWorld) / denom;
      if (t <= 0) return null;
      const worldPoint = ray.at(t, new THREE.Vector3());
      localPoint = live.mesh.worldToLocal(worldPoint);
    }
    const offset = localPoint.clone().sub(
      new THREE.Vector3(live.anchor.x, live.anchor.y, live.anchor.z),
    );
    let localX = offset.dot(live.rightRot);
    let localY = offset.dot(live.upRot);
    if (live.flipX) localX = -localX;
    if (live.flipY) localY = -localY;
    return {
      x: live.width * (localX / live.widthWorld + 0.5),
      y: live.height * (0.5 - localY / live.heightWorld),
    };
  }

  paintEtchDab(live, clientX, clientY) {
    if (!this.state.decals.includes(live.decal)) return false;
    const point = this.mapEtchPointerToCanvas(live, clientX, clientY);
    if (!point) return false;
    const brush = Math.max(2, Number(this.state.stamp.brushSize) || 48);
    const radius = Math.max(
      0.75,
      (brush / 2) * (live.width / Math.max(1, live.screenWidth)),
    );
    if (
      point.x < -radius ||
      point.y < -radius ||
      point.x > live.width + radius ||
      point.y > live.height + radius
    ) {
      return false;
    }
    const x0 = Math.max(0, Math.floor(point.x - radius));
    const y0 = Math.max(0, Math.floor(point.y - radius));
    const x1 = Math.min(live.width, Math.ceil(point.x + radius));
    const y1 = Math.min(live.height, Math.ceil(point.y + radius));
    if (x1 <= x0 || y1 <= y0) return false;
    const hardness = clamp(Number(this.state.brush.hardness) || 72, 0, 100) / 100;
    const inner = Math.min(0.98, hardness);
    const width = live.width;
    const source = live.sourceData;
    const data = live.imageData.data;
    const mask = live.mask;
    let painted = 0;
    for (let y = y0; y < y1; y += 1) {
      const dy = (y + 0.5 - point.y) / radius;
      for (let x = x0; x < x1; x += 1) {
        const dx = (x + 0.5 - point.x) / radius;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance >= 1) continue;
        let coverage = 1;
        if (distance > inner) {
          const t = (distance - inner) / Math.max(1e-4, 1 - inner);
          coverage = 1 - t * t * (3 - 2 * t);
        }
        const pixel = (y * width + x) * 4;
        const alpha = Math.round(
          coverage * (source[pixel + 3] / 255) * 255,
        );
        if (alpha <= 0) continue;
        if (alpha > mask[y * width + x]) {
          mask[y * width + x] = alpha;
        }
        if (alpha > data[pixel + 3]) {
          data[pixel] = source[pixel];
          data[pixel + 1] = source[pixel + 1];
          data[pixel + 2] = source[pixel + 2];
          data[pixel + 3] = alpha;
        }
        painted += 1;
      }
    }
    if (!painted) return false;
    live.ctx.putImageData(live.imageData, 0, 0, x0, y0, x1 - x0, y1 - y0);
    live.painted += painted;
    if (!live.frame) {
      live.frame = requestAnimationFrame(() => {
        live.frame = 0;
        live.decal?.refreshTexture();
      });
    }
    return true;
  }

  beginEtchSession(event) {
    if (
      event.button !== 0 ||
      this.state.stamp.mode !== 'etch' ||
      this.state.tool !== 'stamp' ||
      this.state.mode !== 'paint' ||
      this.state.busy ||
      this._etchSession ||
      this._etchPending
    ) {
      return false;
    }
    const live = this._etchLive;
    if (!live) return false;
    const session = {
      pointerId: event.pointerId,
      live,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    this._etchSession = session;
    this.hideDecalPreview();
    this.paintEtchDab(live, event.clientX, event.clientY);
    try {
      this.el.stage.setPointerCapture(event.pointerId);
    } catch {
      /* best effort */
    }
    return true;
  }

  updateEtchSession(event) {
    const session = this._etchSession;
    if (!session || session.pointerId !== event.pointerId) return false;
    const brush = Math.max(2, Number(this.state.stamp.brushSize) || 48);
    const spacing = Math.max(1, brush * 0.18);
    const dx = event.clientX - session.lastX;
    const dy = event.clientY - session.lastY;
    const distance = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(distance / spacing));
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      this.paintEtchDab(
        session.live,
        session.lastX + dx * t,
        session.lastY + dy * t,
      );
    }
    session.lastX = event.clientX;
    session.lastY = event.clientY;
    return true;
  }

  finishEtchSession() {
    const session = this._etchSession;
    if (!session) return;
    this._etchSession = null;
    this._etchFinalizing = true;
    try {
      this.el.stage.releasePointerCapture(session.pointerId);
    } catch {
      /* ignore */
    }
    const live = session.live;
    if (live?.frame) {
      cancelAnimationFrame(live.frame);
      live.frame = 0;
    }
    if (!live || live.painted <= 0) {
      this.removeEtchLiveDecal();
      this._etchStencil = null;
      this._etchFinalizing = false;
      this.hideDecalPreview();
      this.toasts.error('没有刻蚀到图案区域，请按住左键在图案上涂抹');
      return;
    }
    const data = live.imageData.data;
    const source = live.sourceData;
    const mask = live.mask;
    for (let i = 0; i < mask.length; i += 1) {
      const pixel = i * 4;
      if (mask[i] <= 0) {
        data[pixel + 3] = 0;
      } else {
        data[pixel] = source[pixel];
        data[pixel + 1] = source[pixel + 1];
        data[pixel + 2] = source[pixel + 2];
        data[pixel + 3] = mask[i];
      }
    }
    live.ctx.putImageData(live.imageData, 0, 0);
    live.decal.imageSrc = live.canvas.toDataURL('image/png');
    live.decal.refreshTexture();
    this.state.selectedDecalId = live.decal.id;
    this.pushHistory({
      type: 'decal',
      label: '高精度刻蚀',
      before: null,
      after: live.decal.snapshot(),
      bytes: 0,
    });
    this._etchLive = null;
    this._etchStencil = null;
    this._etchPending = null;
    this._decalPreviewPosition = null;
    this.hideDecalPreview();
    this.renderDecalObjects();
    this.updateStampUI();
    this.markDirty(true);
    this._etchFinalizing = false;
    this.toasts.success('已生成高精度刻蚀贴花对象', 2600);
  }

  cancelEtchSession() {
    const session = this._etchSession;
    this._etchSession = null;
    this._etchPending = null;
    if (session) {
      try {
        this.el.stage.releasePointerCapture(session.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (this._etchLive) {
      this.removeEtchLiveDecal();
      this._etchStencil = null;
      this.hideDecalPreview();
    }
  }

  applyDecalGestureValues() {
    const size = clamp(Math.round(this.state.brush.size), 1, 1000);
    this.state.brush.size = size;
    this.el.brushSize.value = String(size);
    this.el.brushSizeOut.textContent = `${size} px`;
    if (this.el.decalSizeInput) this.el.decalSizeInput.value = String(size);
    updateRangeFill(this.el.brushSize);
    if (this.el.stampRotation) {
      this.el.stampRotation.value = String(this.state.stamp.rotation);
      updateRangeFill(this.el.stampRotation);
    }
    if (this.el.stampRotationOut) {
      this.el.stampRotationOut.textContent = `${Math.round(
        this.state.stamp.rotation,
      )}°`;
    }
    this.updateStampUI();
    this.syncDecalPreview();
    this.saveSettingsSoon();
  }

  beginDecalGesture(event) {
    if (event.button !== 2 || !this.canPreviewDecal()) return false;
    if (!(event.ctrlKey || event.metaKey || event.shiftKey)) return false;
    this._decalGesture = {
      pointerId: event.pointerId,
      mode: event.shiftKey ? 'scale' : 'rotate',
      startX: event.clientX,
      startY: event.clientY,
      startSize: this.state.brush.size,
      startRotation: Number(this.state.stamp.rotation) || 0,
    };
    try {
      this.el.stage.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is best effort */
    }
    return true;
  }

  updateDecalGesture(event) {
    const gesture = this._decalGesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return false;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (gesture.mode === 'rotate') {
      const raw = gesture.startRotation + dx * 0.65;
      this.state.stamp.rotation = Math.round(clamp(raw, -180, 180));
    } else {
      const raw = gesture.startSize + (dx + dy) * 0.8;
      this.state.brush.size = Math.round(clamp(raw, 1, 1000));
    }
    this.applyDecalGestureValues();
    this.updateDecalPreviewAt(event.clientX, event.clientY);
    return true;
  }

  endDecalGesture(event) {
    const gesture = this._decalGesture;
    if (!gesture || (event && gesture.pointerId !== event.pointerId)) return false;
    this._decalGesture = null;
    try {
      this.el.stage.releasePointerCapture(gesture.pointerId);
    } catch {
      /* ignore */
    }
    return true;
  }

  getSelectedDecal() {
    if (!this.state.selectedDecalId) return null;
    return (
      this.state.decals?.find((decal) => decal.id === this.state.selectedDecalId) || null
    );
  }

  decalFaceFilter(partId, { includeHidden = false } = {}) {
    return (faceIndex, hit = null) => {
      if (this.viewer?.partMeshes?.length) {
        const hitPart = hit?.object?.userData?.partId;
        if (partId != null && hitPart !== partId) return false;
        if (!includeHidden && this.state.hiddenPartIds?.has(hitPart)) return false;
        return true;
      }
      const faceParts = this.state.modelData?.faceParts;
      if (!faceParts) return partId == null;
      const facePart = faceParts[faceIndex];
      if (partId != null && facePart !== partId) return false;
      if (!includeHidden && this.state.hiddenPartIds?.has(facePart)) return false;
      return true;
    };
  }

  decalSourceForPart(partId) {
    if (partId == null || !this.viewer?.partMeshes?.length) return null;
    const partMesh = this.viewer.partMeshes.find(
      (mesh) => mesh.userData.partId === partId,
    );
    return partMesh?.geometry || null;
  }

  resolveDecalPartId(decal) {
    const anchor = decal?.anchor;
    const parts = this.state.modelData?.parts || [];
    if (!anchor) return decal?.partId ?? null;
    let bestId = decal?.partId ?? null;
    let bestVolume = Infinity;
    for (const part of parts) {
      const bounds = part.bounds;
      if (!bounds?.min || !bounds?.max) continue;
      if (
        anchor.x >= bounds.min.x &&
        anchor.x <= bounds.max.x &&
        anchor.y >= bounds.min.y &&
        anchor.y <= bounds.max.y &&
        anchor.z >= bounds.min.z &&
        anchor.z <= bounds.max.z
      ) {
        const size = bounds.size || { x: 0, y: 0, z: 0 };
        const volume = Math.max(1e-8, size.x * size.y * size.z);
        if (volume < bestVolume) {
          bestVolume = volume;
          bestId = part.id;
        }
      }
    }
    return bestId;
  }

  rebuildDecals() {
    if (!this.state.modelData?.geometry) return;
    for (const decal of this.state.decals || []) {
      if (decal.partId == null) decal.partId = this.resolveDecalPartId(decal);
      if (!decal.mesh) decal.attachToViewer(this.viewer);
      if (this.viewer?.partMeshes?.length) {
        decal.raycast = (origin, direction, filter, far) =>
          this.viewer.raycastVisiblePartsLocal(origin, direction, filter, far);
      }
      decal.rebuild(this.state.modelData.geometry, null);
      if (decal.mesh) {
        if (decal.mesh.parent !== this.viewer.decalGroup) {
          this.viewer.decalGroup.add(decal.mesh);
        }
        decal.mesh.visible = decal.visible !== false;
      }
    }
  }

  transformDecalsForOrientation(matrix, translation) {
    if (!this.state.decals?.length || !this.state.modelData?.geometry) return;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
    for (const decal of this.state.decals) {
      const anchor = new THREE.Vector3(
        decal.anchor.x,
        decal.anchor.y,
        decal.anchor.z,
      )
        .applyMatrix4(matrix)
        .add(translation);
      const normal = new THREE.Vector3(
        decal.normal.x,
        decal.normal.y,
        decal.normal.z,
      )
        .applyMatrix3(normalMatrix)
        .normalize();
      decal.anchor = { x: anchor.x, y: anchor.y, z: anchor.z };
      decal.normal = { x: normal.x, y: normal.y, z: normal.z };
      for (const key of ['right', 'up']) {
        if (!decal[key]) continue;
        const vector = new THREE.Vector3(decal[key].x, decal[key].y, decal[key].z)
          .applyMatrix3(normalMatrix)
          .normalize();
        decal[key] = { x: vector.x, y: vector.y, z: vector.z };
      }
      const partGeometry = this.decalSourceForPart(decal.partId);
      decal.rebuild(
        partGeometry || this.state.modelData.geometry,
        partGeometry ? null : this.decalFaceFilter(decal.partId),
      );
    }
  }

  clearDecals({ silent = false } = {}) {
    for (const decal of this.state.decals || []) decal.dispose();
    this.state.decals = [];
    this.state.selectedDecalId = null;
    this.state.decalEditBefore = null;
    if (!silent) {
      this.renderDecalObjects();
      this.updateStampUI();
    }
  }

  addDecalObject(decal, { history = true, historyLabel = '添加贴花' } = {}) {
    decal.attachToViewer(this.viewer);
    if (this.viewer?.partMeshes?.length) {
      decal.raycast = (origin, direction, filter, far) =>
        this.viewer.raycastVisiblePartsLocal(origin, direction, filter, far);
    }
    const triangles = decal.rebuild(this.state.modelData.geometry, null);
    if (!triangles) {
      decal.dispose();
      return false;
    }
    this.state.decals.push(decal);
    this.state.selectedDecalId = decal.id;
    if (history) {
      this.pushHistory({
        type: 'decal',
        label: historyLabel,
        before: null,
        after: decal.snapshot(),
        bytes: 0,
      });
    }
    this.markDirty(true);
    this.renderDecalObjects();
    this.updateStampUI();
    return true;
  }

  async bakeSelectedDecalToLayer() {
    const decal = this.getSelectedDecal();
    if (!decal || !this.state.layers) return;
    const size = this.state.textureSize;
    const geometry =
      this.viewer?.getVisibleCombinedGeometry?.() || this.state.modelData.geometry;
    const result = await renderDecalCanvas({
      geometry,
      image: decal.image,
      anchor: decal.anchor,
      normal: decal.normal,
      width: decal.width,
      height: decal.height,
      rotation: decal.rotation,
      flipX: decal.flipX,
      flipY: decal.flipY,
      basisRight: decal.projection === 'screen' ? decal.right : null,
      basisUp: decal.projection === 'screen' ? decal.up : null,
      textureSize: size,
      faceAllowed: null,
    });
    if (!result.written) {
      this.toasts.error('该贴花没有生成任何像素，无法烘焙');
      return;
    }
    const layer = this.state.layers.addLayer({
      name: `贴花 · ${decal.name || '刻蚀'}`,
      activate: true,
    });
    const ctx = layer.canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = decal.opacity / 100;
    ctx.globalCompositeOperation = decal.blend || 'source-over';
    ctx.drawImage(result.canvas, 0, 0);
    ctx.restore();
    this.state.layers.emitComposite();
    this.removeDecalById(decal.id, { dispose: true });
    this.markDirty(true);
    this.renderDecalObjects();
    this.toasts.success('贴花已烘焙为普通图层，可被画笔覆盖或继续编辑', 3200);
  }

  removeDecalById(id, { dispose = true } = {}) {
    const index = this.state.decals.findIndex((decal) => decal.id === id);
    if (index < 0) return null;
    const [decal] = this.state.decals.splice(index, 1);
    if (this._etchLive?.decal.id === id) {
      this._etchLive = null;
      this._etchStencil = null;
      this._etchPending = null;
      this.hideDecalPreview();
    }
    if (this.state.selectedDecalId === id) this.state.selectedDecalId = null;
    if (dispose) decal.dispose();
    this.renderDecalObjects();
    this.updateStampUI();
    return decal;
  }

  selectDecal(id) {
    this.state.selectedDecalId = id || null;
    this.state.decalEditBefore = null;
    if (id) {
      const decal = this.getSelectedDecal();
      if (decal) {
        this.state.brush.size = clamp(Math.round(decal.screenSize), 1, 1000);
      }
      this.setTool('stamp');
    }
    this.renderDecalObjects();
    this.updateStampUI();
    if (this.el.textureDialog?.open) this.renderTextureDialog();
  }

  renderDecalObjects() {
    const list = this.el.decalObjectList;
    const layerList = this.el.layerDecalList;
    const decals = this.state.decals || [];
    decals.forEach((decal, index) => {
      if (!decal.mesh) return;
      decal.mesh.renderOrder = 60 + index;
      decal.mesh.visible = decal.visible !== false;
    });
    this.el.decalCount.textContent = String(decals.length);
    if (this.el.layerDecalCount) this.el.layerDecalCount.textContent = String(decals.length);
    if (this.el.decalDeleteBtn) this.el.decalDeleteBtn.disabled = !this.getSelectedDecal();
    if (this.el.decalBakeBtn) this.el.decalBakeBtn.disabled = !this.getSelectedDecal();
    if (this.el.decalDeselectBtn) this.el.decalDeselectBtn.disabled = !this.getSelectedDecal();
    if (layerList) {
      layerList.innerHTML = decals.length
        ? [...decals]
            .map((decal, index) => ({ decal, index }))
            .reverse()
            .map(
              ({ decal, index }) => `
                <div class="decal-layer-row${decal.id === this.state.selectedDecalId ? ' is-active' : ''}${decal.visible ? '' : ' is-hidden'}" data-decal-id="${escapeHtml(decal.id)}">
                  <span class="decal-layer-thumb"><img src="${escapeHtml(decal.imageSrc)}" alt="" /></span>
                  <span class="decal-layer-copy">
                    <b>${escapeHtml(decal.name || '贴花')}</b>
                    <small>${index + 1} 层 · ${decal.blend === 'multiply' ? '正片叠底' : decal.blend === 'screen' ? '滤色' : '正常'} · ${decal.opacity}%</small>
                  </span>
                  <button type="button" class="decal-layer-eye" data-decal-visibility="${escapeHtml(decal.id)}" title="${decal.visible ? '隐藏贴花' : '显示贴花'}" data-icon="${decal.visible ? 'eye' : 'eyeOff'}"></button>
                </div>`,
            )
            .join('')
        : '<div class="decal-layer-empty">刻蚀后的贴花会显示在这里</div>';
      hydrateIcons(layerList);
    }
    if (!list) return;
    if (!decals.length) {
      list.innerHTML =
        '<div class="decal-empty">还没有贴花对象<br>拖入素材或单击模型添加</div>';
    } else {
      list.innerHTML = decals
        .map(
          (decal, index) => `
            <div class="decal-object-row${decal.id === this.state.selectedDecalId ? ' is-active' : ''}" data-decal-id="${escapeHtml(decal.id)}">
              <span class="decal-object-thumb"><img src="${escapeHtml(decal.imageSrc)}" alt="" /></span>
              <span class="decal-object-copy">
                <b>${escapeHtml(decal.name || '贴花')}</b>
                <small>原生 ${decal.imageWidth} × ${decal.imageHeight}</small>
              </span>
              <span class="decal-object-index">${String(index + 1).padStart(2, '0')}</span>
            </div>`,
        )
        .join('');
    }
    const selected = this.getSelectedDecal();
    this.el.decalNativeInfo.textContent = selected
      ? `当前贴花纹理 ${selected.imageWidth} × ${selected.imageHeight} px；调整大小只重建表面网格，不重采样图片。`
      : '贴花是独立表面对象，纹理保持原图像素；缩放只重建网格，不重采样图片。';
    if (this.state.layers && this.el.layerList) this.renderLayersPanel();
  }

  scheduleDecalRebuild(decal) {
    if (!decal) return;
    clearTimeout(this._decalRebuildTimer);
    this._decalRebuildTimer = setTimeout(() => {
      const current = this.state.decals.find((entry) => entry.id === decal.id);
      if (!current) return;
      current.rebuild(
        this.state.modelData.geometry,
        this.decalFaceFilter(current.partId),
      );
    }, 90);
  }

  resizeSelectedDecal(nextScreenSize) {
    const decal = this.getSelectedDecal();
    if (!decal) return;
    const value = Math.max(1, Math.min(1000, Number(nextScreenSize) || decal.screenSize));
    const ratio = value / Math.max(1, decal.screenSize);
    decal.setSize(value, decal.width * ratio, decal.height * ratio);
    this.scheduleDecalRebuild(decal);
    this.markDirty(true);
    this.updateStampUI();
  }

  beginDecalEdit() {
    const decal = this.getSelectedDecal();
    this.state.decalEditBefore = decal ? decal.snapshot() : null;
  }

  commitDecalEdit() {
    const before = this.state.decalEditBefore;
    this.state.decalEditBefore = null;
    const decal = this.getSelectedDecal();
    if (!before || !decal) return;
    clearTimeout(this._decalRebuildTimer);
    decal.rebuild(
      this.state.modelData.geometry,
      this.decalFaceFilter(decal.partId),
    );
    const after = decal.snapshot();
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    this.pushHistory({
      type: 'decal',
      label: '调整贴花',
      before,
      after,
      bytes: 0,
    });
  }

  restoreProjectDecals(entries = []) {
    this.clearDecals({ silent: true });
    for (const entry of entries) {
      if (!entry?.image) continue;
      const decal = new DecalObject({
        ...entry,
        image: entry.image,
        imageSrc: entry.imageSrc || entry.image.src || '',
      });
      decal.attachToViewer(this.viewer);
      decal.rebuild(
        this.state.modelData.geometry,
        this.decalFaceFilter(decal.partId),
      );
      this.state.decals.push(decal);
    }
    this.state.selectedDecalId = null;
    this.renderDecalObjects();
    this.updateStampUI();
  }

  async loadDecalImage(src) {
    if (!src) throw new Error('贴花缺少图片数据');
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('贴花图片无法读取'));
      image.src = src;
    });
  }

  async restoreDecalSnapshot(snapshot) {
    if (!snapshot) return null;
    this.removeDecalById(snapshot.id, { dispose: true });
    let image = snapshot.image;
    if (!image) image = await this.loadDecalImage(snapshot.imageSrc);
    const decal = new DecalObject({
      ...snapshot,
      image,
      imageSrc: snapshot.imageSrc || image.src,
    });
    decal.attachToViewer(this.viewer);
    decal.rebuild(
      this.state.modelData.geometry,
      this.decalFaceFilter(decal.partId),
    );
    this.state.decals.push(decal);
    this.state.selectedDecalId = decal.id;
    this.renderDecalObjects();
    this.updateStampUI();
    this.markDirty(true);
    return decal;
  }

  buildShapeCanvas(width = 512, height = 512) {
    const type = this.state.shape?.type || 'rect';
    const w = Math.max(8, Math.round(width));
    const h = Math.max(8, Math.round(height));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = this.state.brush.color || '#d7b98d';
    ctx.strokeStyle = this.state.brush.color || '#d7b98d';
    ctx.lineWidth = Math.max(2, Math.min(w, h) * 0.08);
    ctx.lineCap = 'round';
    const pad = Math.max(1, Math.min(w, h) * 0.04);
    if (type === 'rect') {
      ctx.fillRect(pad, pad, w - pad * 2, h - pad * 2);
    } else if (type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, w / 2 - pad, h / 2 - pad, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pad, h / 2);
      ctx.lineTo(w - pad, h / 2);
      ctx.stroke();
    }
    return {
      canvas,
      label: type === 'rect' ? '矩形' : type === 'ellipse' ? '椭圆' : '直线',
    };
  }

  setShapeType(type) {
    this.state.shape.type = ['rect', 'ellipse', 'line'].includes(type) ? type : 'rect';
    if (typeof document !== 'undefined') {
      $$('.shape-btn').forEach((item) =>
        item.classList.toggle('is-active', item.dataset.shapeType === this.state.shape.type),
      );
    }
    this.clearShapePreview();
    this.setTool('shape');
  }

  clearShapePreview() {
    this._shapePending = null;
    if (this._shapeDrag?.canvas?.parentNode) this._shapeDrag.canvas.remove();
    this._shapeDrag = null;
    if (this._shapePreviewEl?.parentNode) this._shapePreviewEl.remove();
    this._shapePreviewEl = null;
    if (this.el.shapeApplyBtn) this.el.shapeApplyBtn.disabled = true;
    if (this.el.shapeCancelBtn) this.el.shapeCancelBtn.disabled = true;
    if (this.el.shapeHint) this.el.shapeHint.textContent = '在模型上单击生成预览，确认后再贴到模型。';
  }

  handleShapePointerDown(event) {
    if (this.state.tool !== 'shape') return false;
    if (this.state.mode !== 'paint' || event.button !== 0) return false;
    event.preventDefault();
    event.stopPropagation();
    const hit = this.viewer?.getIntersection(event.clientX, event.clientY);
    if (!hit?.point) {
      this.toasts.error('没有命中模型表面，请单击可见部件');
      return true;
    }
    this.clearShapePreview();
    const rect = this.el.stage.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const preview = this.buildShapeCanvas(512, 512);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(preview.canvas, 0, 0, 512, 512);
    canvas.style.cssText = `position:absolute;left:${event.clientX - rect.left}px;top:${event.clientY - rect.top}px;width:0px;height:0px;pointer-events:none;opacity:.55;outline:1px dashed #ffd27a;transform:translate(0,0);z-index:30;`;
    this.el.stage.appendChild(canvas);
    this._shapeDrag = {
      startX: event.clientX,
      startY: event.clientY,
      startHit: hit,
      rect,
      canvas,
      label: preview.label,
    };
    return true;
  }

  updateShapeDrag(event) {
    const drag = this._shapeDrag;
    if (!drag) return;
    const left = Math.min(drag.startX, event.clientX) - drag.rect.left;
    const top = Math.min(drag.startY, event.clientY) - drag.rect.top;
    const width = Math.abs(event.clientX - drag.startX);
    const height = Math.abs(event.clientY - drag.startY);
    drag.canvas.style.left = `${left}px`;
    drag.canvas.style.top = `${top}px`;
    drag.canvas.style.width = `${width}px`;
    drag.canvas.style.height = `${height}px`;
    drag.width = width;
    drag.height = height;
  }

  finishShapeDrag() {
    const drag = this._shapeDrag;
    if (!drag) return;
    this._shapeDrag = null;
    const width = Math.max(16, Math.round(drag.width || 120));
    const height = Math.max(16, Math.round(drag.height || 120));
    drag.canvas.remove();
    const centerX = drag.startX + (drag.width || 120) / 2;
    const centerY = drag.startY + (drag.height || 120) / 2;
    const hit = this.viewer?.getIntersection(centerX, centerY) || drag.startHit;
    if (!hit?.point) {
      this.toasts.error('没有命中模型表面，请重新拖动');
      return;
    }
    const canvasW = 512;
    const canvasH = Math.max(16, Math.min(512, Math.round(512 * height / width)));
    const { canvas, label } = this.buildShapeCanvas(canvasW, canvasH);
    this._shapePending = {
      hit,
      image: canvas,
      label,
      screenSize: Math.max(width, height),
      clientX: centerX,
      clientY: centerY,
      width,
      height,
    };
    const img = document.createElement('img');
    img.src = canvas.toDataURL('image/png');
    const left = centerX - drag.rect.left;
    const top = centerY - drag.rect.top;
    img.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;transform:translate(-50%,-50%);pointer-events:none;opacity:.62;outline:2px dashed #ffd27a;outline-offset:2px;z-index:30;`;
    this.el.stage.appendChild(img);
    this._shapePreviewEl = img;
    if (this.el.shapeApplyBtn) this.el.shapeApplyBtn.disabled = false;
    if (this.el.shapeCancelBtn) this.el.shapeCancelBtn.disabled = false;
    if (this.el.shapeHint) {
      this.el.shapeHint.textContent = `已预览${label} ${width}×${height}px，点击“贴到模型”确认。`;
    }
  }

  async applyShape() {
    const pending = this._shapePending;
    if (!pending) return;
    this.clearShapePreview();
    try {
      await this.placeDecalLayer({
        asset: {
          id: `shape-${Date.now()}`,
          name: pending.label,
          src: pending.image.toDataURL('image/png'),
        },
        image: pending.image,
        hit: pending.hit,
        stamp: {
          rotation: 0,
          flipX: false,
          flipY: false,
          opacity: 100,
          blend: 'source-over',
          screenSize: pending.screenSize || this.state.brush.size,
        },
      });
      this.toasts.success(`${pending.label}已贴到模型`, 2200);
    } catch (error) {
      this.toasts.error(`图形放置失败：${error.message}`);
    }
  }

  async placeDecalLayer({ asset, image, hit, stamp }) {
    if (!this.state.modelData || !this.viewer?.mesh || this.state.decalPlacing) return;
    if (!hit?.point) {
      this.toasts.error('没有命中模型表面，请换一个位置');
      return;
    }
    const hitPartId = hit.object?.userData?.partId;
    if (
      hitPartId != null &&
      (this.state.hiddenPartIds?.has(hitPartId) ||
        this.state.filterHiddenPartIds?.has(hitPartId))
    ) {
      this.toasts.error('该部件已隐藏，贴花不会穿透到被隐藏表面');
      return;
    }
    this.state.decalPlacing = true;
    try {
      const mesh = this.viewer.mesh;
      const camera = this.viewer.camera;
      const localAnchor = mesh.worldToLocal(hit.point.clone());
      const inverseModel = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
      const worldRight = new THREE.Vector3()
        .setFromMatrixColumn(camera.matrixWorld, 0)
        .normalize();
      const worldUp = new THREE.Vector3()
        .setFromMatrixColumn(camera.matrixWorld, 1)
        .normalize();
      const worldNormal = new THREE.Vector3();
      camera.getWorldDirection(worldNormal);
      worldNormal.negate();
      const localRight = worldRight.transformDirection(inverseModel).normalize();
      const localUp = worldUp.transformDirection(inverseModel).normalize();
      const localNormal = worldNormal.transformDirection(inverseModel).normalize();
      const screenSize = clamp(
        Math.round(stamp?.screenSize || this.state.brush.size),
        1,
        2000,
      );
      if (!stamp?.screenSize) this.state.brush.size = screenSize;
      const worldWidth = this.viewer.getWorldWidthForPixels(hit.point, screenSize);
      const worldScale = mesh.getWorldScale(new THREE.Vector3()).x || 1;
      const localWidth = worldWidth / Math.max(0.0001, worldScale);
      const aspect =
        (image.naturalHeight || image.height) /
        Math.max(1, image.naturalWidth || image.width);
      const decal = new DecalObject({
        name: asset?.name || '贴花',
        assetId: asset?.id || null,
        image,
        imageSrc: asset?.src || image.src || '',
        anchor: localAnchor,
        normal: localNormal,
        right: localRight,
        up: localUp,
        projection: 'screen',
        width: localWidth,
        height: localWidth * aspect,
        screenSize,
        rotation: stamp.rotation,
        flipX: stamp.flipX,
        flipY: stamp.flipY,
        opacity: stamp.opacity,
        blend: stamp.blend,
        partId: hit?.object?.userData?.partId ?? this.state.activePartId,
      });
      if (!this.addDecalObject(decal)) {
        this.toasts.error('贴花没有落到可见表面，请调整位置或大小');
        return;
      }
      this.painter?.refreshCursor();
      if (this.el.decalAutoBake?.checked) {
        await this.bakeSelectedDecalToLayer();
      } else {
        this.toasts.success(
          `已投影贴花「${decal.name}」· 原图 ${decal.imageWidth}×${decal.imageHeight}`,
          3200,
        );
      }
    } catch (error) {
      console.error('[HANGAR] Decal failed:', error);
      this.toasts.error(`贴花添加失败：${error.message || error}`, 6000);
    } finally {
      this.state.decalPlacing = false;
      this._decalPreviewPosition = null;
      this.hideDecalPreview();
    }
  }

  async handleImageImport(files) {
    const images = files.filter((file) => isImageFile(file));
    if (!images.length) {
      this.toasts.error('没有找到支持的图片文件');
      return;
    }
    const loading = this.toasts.show(`正在导入 ${images.length} 张图片素材…`, 'info', 5000);
    const { assets, errors } = await this.assetLibrary.addFiles(images);
    loading?.remove();
    if (assets.length) {
      this.setPanel('assets');
      const latest = assets[assets.length - 1];
      this.selectAsset(latest.id, { toast: false });
      this.toasts.success(`已添加 ${assets.length} 张图片素材，已选择「${latest.name}」`);
    }
    if (errors.length) {
      this.toasts.error(errors[0], 5000);
      if (errors.length > 1) console.warn('[HANGAR] Asset import warnings:', errors);
    }
    if (!this.assetLibrary.persistent && assets.length) {
      this.toasts.show('本地素材持久化不可用，本次导入仅在当前会话有效。', 'info', 5000);
    }
  }

  // ---------------------------------------------------------------------
  // Layers UI
  // ---------------------------------------------------------------------

  scheduleLayerUI() {
    if (this._layerUiScheduled) return;
    this._layerUiScheduled = requestAnimationFrame(() => {
      this._layerUiScheduled = 0;
      this.renderLayersPanel();
    });
  }

  refreshLayersAfterPaint() {
    this.scheduleLayerUI();
    this.updateTexturePreview();
  }

  decalStackPosition(decal, count) {
    if (!decal?.stackPinned) return count;
    const value = Number(decal?.stackIndex);
    if (!Number.isFinite(value)) return count;
    return Math.max(0, Math.min(count, Math.round(value)));
  }

  decalRowHtml(decal, index) {
    return `
      <div class="layer-row decal-layer-row${decal.id === this.state.selectedDecalId ? ' is-selected' : ''}${decal.visible ? '' : ' is-layer-hidden'}" draggable="true" data-drag-type="decal" data-decal-id="${escapeHtml(decal.id)}">
        <span class="decal-layer-thumb"><img src="${escapeHtml(decal.imageSrc)}" alt="" /></span>
        <span class="layer-row-copy">
          <b>${escapeHtml(decal.name || '贴花')}</b>
          <small>贴花 ${index + 1} 层 · ${decal.blend === 'multiply' ? '正片叠底' : decal.blend === 'screen' ? '滤色' : '正常'} · ${decal.opacity}%</small>
        </span>
        <span class="layer-badges">
          <button class="layer-badge${decal.visible ? '' : ' is-off'}" data-decal-visibility="${escapeHtml(decal.id)}" title="${decal.visible ? '隐藏贴花' : '显示贴花'}">${icon(decal.visible ? 'eye' : 'eyeOff', 13)}</button>
        </span>
      </div>`;
  }

  layerStackItems(layers) {
    const count = layers.layers.length;
    const decals = this.state.decals || [];
    const items = [];
    for (let position = 0; position <= count; position += 1) {
      decals.forEach((decal, index) => {
        if (this.decalStackPosition(decal, count) === position) {
          items.push({ type: 'decal', decal, index });
        }
      });
      if (position < count) items.push({ type: 'layer', layer: layers.layers[position] });
    }
    return items.reverse();
  }

  renderLayersPanel() {
    const layers = this.state.layers;
    const list = this.el.layerList;
    if (!list) return;
    this.updatePanelHeader();
    if (!layers) {
      list.innerHTML = `<div class="layer-empty">载入模型后可创建涂装图层</div>`;
      this.el.layerSettings.style.opacity = '0.4';
      return;
    }
    this.el.layerSettings.style.opacity = '';
    const rows = [...layers.layers].reverse();
    list.innerHTML = this.layerStackItems(layers)
      .map((item) => {
        if (item.type === 'decal') return this.decalRowHtml(item.decal, item.index);
        const layer = item.layer;
        const isActive = layer.id === layers.activeId;
        return `
          <div class="layer-row${isActive ? ' is-selected' : ''}${layer.visible ? '' : ' is-layer-hidden'}" draggable="true" data-drag-type="layer" data-layer-id="${layer.id}">
            <span class="layer-mini-thumb"><canvas data-layer-thumb="${layer.id}" width="78" height="78"></canvas></span>
            <span class="layer-row-copy">
              <b data-layer-name>${escapeHtml(layer.name)}</b>
              <small>${BLEND_LABELS[layer.blend] || '正常'} · ${Math.round(layer.opacity * 100)}%${layer.locked ? ' · 已锁定' : ''}</small>
            </span>
            <span class="layer-badges">
              <button class="layer-badge${layer.visible ? '' : ' is-off'}" data-layer-action="visible" title="${layer.visible ? '隐藏图层' : '显示图层'}">${icon(layer.visible ? 'eye' : 'eyeOff', 13)}</button>
              <button class="layer-badge" data-layer-action="lock" title="${layer.locked ? '解锁图层' : '锁定图层'}">${icon(layer.locked ? 'lock' : 'lockOpen', 13)}</button>
            </span>
          </div>`;
      })
      .join('');
    rows.forEach((layer) => {
      const thumb = list.querySelector(`[data-layer-thumb="${CSS.escape(layer.id)}"]`);
      if (thumb) layers.drawLayerThumbnail(layer, thumb, 78);
    });
    const active = layers.active;
    this.el.layerSettings.style.opacity = active ? '' : '0.4';
    if (active) {
      this.el.layerBlend.value = active.blend || 'source-over';
      this.el.layerOpacity.value = String(Math.round(active.opacity * 100));
      this.el.layerOpacityOut.textContent = `${Math.round(active.opacity * 100)}%`;
      updateRangeFill(this.el.layerOpacity);
    }
    this.updateActiveLayerUI();
    this.updatePanelHeader();
  }



  updateActiveLayerUI() {
    const layers = this.state.layers;
    const active = layers?.active;
    if (this.el.activeLayerRow) this.el.activeLayerRow.disabled = !active;
    if (!active) {
      this.el.activeLayerName.textContent = '未选择图层';
      this.el.activeLayerMeta.textContent = '载入模型后可用';
      return;
    }
    this.state.layers.drawLayerThumbnail(active, this.el.activeLayerThumb, 84);
    this.el.activeLayerName.textContent = active.name;
    this.el.activeLayerMeta.textContent = `${BLEND_LABELS[active.blend] || '正常'} · ${Math.round(
      active.opacity * 100,
    )}%`;
    this.el.activeLayerState.innerHTML = icon(active.locked ? 'lock' : 'lockOpen', 13);
    this.el.activeLayerState.style.color = active.locked ? 'var(--accent-dim)' : '';
    if (this.el.layerLockBtn) {
      this.el.layerLockBtn.innerHTML = `${icon(active.locked ? 'lock' : 'lockOpen', 12)}<span>${
        active.locked ? '已锁定' : '未锁定'
      }</span>`;
      this.el.layerLockBtn.classList.toggle('accent', active.locked);
    }
    if (this.el.layerVisibleBtn) {
      this.el.layerVisibleBtn.innerHTML = `${icon(active.visible ? 'eye' : 'eyeOff', 12)}<span>${
        active.visible ? '可见' : '已隐藏'
      }</span>`;
      this.el.layerVisibleBtn.classList.toggle('accent', !active.visible);
    }
    this.el.deleteLayerBtn.disabled = (layers?.layers.length || 0) <= 1;
    this.el.mergeLayerBtn.disabled = (layers?.activeIndex || 0) <= 0;
    this.updateTexMetaLayers();
    if (this.el.layerList) {
      this.el.layerList.querySelectorAll('.layer-row').forEach((row) => {
        row.classList.toggle('is-selected', row.dataset.layerId === active.id);
      });
    }
  }

  updateLayerRowMeta(layer) {
    if (!layer) return;
    const row = this.el.layerList?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
    if (!row) return;
    const meta = row.querySelector('.layer-row-copy small');
    if (meta) {
      meta.textContent = `${BLEND_LABELS[layer.blend] || '正常'} · ${Math.round(layer.opacity * 100)}%${
        layer.locked ? ' · 已锁定' : ''
      }`;
    }
    row.classList.toggle('is-layer-hidden', !layer.visible);
  }

  updateTexMetaLayers() {
    if (!this.el.texMetaLayers) return;
    const layers = this.state.layers;
    if (!layers) {
      this.el.texMetaLayers.textContent = '—';
      return;
    }
    this.el.texMetaLayers.textContent = `${layers.layers.filter((layer) => layer.visible).length} / ${
      layers.layers.length
    }`;
  }

  beginLayerRename(id) {
    if (!this.state.layers) return;
    const layer = this.state.layers.getLayer(id);
    if (!layer) return;
    const row = this.el.layerList.querySelector(`[data-layer-id="${CSS.escape(id)}"]`);
    const nameEl = row?.querySelector('[data-layer-name]');
    if (!row || !nameEl) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-name-input';
    input.value = layer.name;
    input.maxLength = 48;
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const name = input.value.trim() || layer.name;
      this.state.layers.rename(id, name);
      this.renderLayersPanel();
    };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        committed = true;
        this.renderLayersPanel();
      }
    });
    input.addEventListener('blur', commit);
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('dblclick', (event) => event.stopPropagation());
  }

  beginProjectRename() {
    if (this._projectNameEditing) return;
    const span = this.el.projectName;
    this._projectNameEditing = true;
    this._projectNameOriginal = span.textContent;
    span.setAttribute('contenteditable', 'true');
    span.focus();
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);

    const finish = (save) => {
      if (!this._projectNameEditing) return;
      this._projectNameEditing = false;
      span.removeAttribute('contenteditable');
      span.removeEventListener('keydown', onKeyDown);
      span.removeEventListener('blur', onBlur);
      const value = span.textContent.trim().slice(0, 80);
      if (save && value) {
        this.state.projectName = value;
        span.textContent = value;
        document.title = `${value} — HANGAR 战雷涂装工坊`;
        if (!this.state.lastExportBase) this.el.exportFilename.value = this.suggestBaseName();
      } else {
        span.textContent = this.state.projectName || this._projectNameOriginal;
      }
    };
    const onBlur = () => finish(true);
    const onKeyDown = (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        span.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      }
    };
    span.addEventListener('keydown', onKeyDown);
    span.addEventListener('blur', onBlur);
  }

  // ---------------------------------------------------------------------
  // Texture preview & modal
  // ---------------------------------------------------------------------

  scheduleTexturePreview() {
    const now = performance.now();
    const elapsed = now - this._lastTexturePreviewAt;
    if (elapsed >= 70) {
      this.updateTexturePreview();
      return;
    }
    if (this._texturePreviewTimer) return;
    this._texturePreviewTimer = setTimeout(() => {
      this._texturePreviewTimer = 0;
      this.updateTexturePreview();
    }, Math.max(20, 70 - elapsed));
  }

  updateTexturePreview() {
    this._lastTexturePreviewAt = performance.now();
    if (this._texturePreviewTimer) {
      clearTimeout(this._texturePreviewTimer);
      this._texturePreviewTimer = 0;
    }
    const layers = this.state.layers;
    if (!layers || !this.el.textureThumb) return;
    const canvas = this.el.textureThumb;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#151a18';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(layers.compositeCanvas, 0, 0, canvas.width, canvas.height);
    if (this.el.textureDialog?.open) this.renderTextureDialog();
  }

  openTextureDialog() {
    if (!this.state.layers) {
      this.toasts.show('请先载入模型');
      return;
    }
    this.painter?.hideCursor();
    this.el.textureDialog.showModal?.();
    this.renderTextureDialog();
  }

  renderTextureDialog() {
    const layers = this.state.layers;
    if (!layers) return;
    const canvas = this.el.textureModalCanvas;
    const ctx = canvas.getContext('2d');
    const size = canvas.width;
    ctx.clearRect(0, 0, size, size);
    const isUv = this.state.textureView === 'uv';
    const isDecalView = this.state.textureView === 'decal';
    if (isDecalView) {
      ctx.fillStyle = '#101513';
      ctx.fillRect(0, 0, size, size);
      ctx.globalAlpha = 0.35;
      ctx.drawImage(layers.compositeCanvas, 0, 0, size, size);
      ctx.globalAlpha = 1;
      this.drawDecalMapOverlay(ctx, size, { emphasize: true });
      this.el.textureViewCaption.textContent = '贴花层 · 编号越大越靠上，彩色轮廓为贴花在贴图上的覆盖范围';
    } else if (isUv) {
      ctx.fillStyle = '#151a18';
      ctx.fillRect(0, 0, size, size);
      ctx.globalAlpha = 0.3;
      ctx.drawImage(layers.compositeCanvas, 0, 0, size, size);
      ctx.globalAlpha = 1;
      this.drawUvWireframe(ctx, size);
      const uvMode = this.state.modelData?.stats?.uvMode;
      this.el.textureViewCaption.textContent =
        uvMode === 'original'
          ? 'UV 图集 · 金色线条为模型原始 UV 的三角面边界'
          : uvMode === 'material-tiles'
            ? 'UV 图集 · 金色线条为各材质原始 UV 的三角面边界'
            : 'UV 图集 · 金色线条为自动展开的 UV 岛边界';
    } else {
      ctx.drawImage(layers.compositeCanvas, 0, 0, size, size);
      this.drawDecalMapOverlay(ctx, size, { emphasize: false });
      this.el.textureViewCaption.textContent = `${this.state.textureSize} × ${this.state.textureSize} · 合成为最终皮肤贴图 · 彩色轮廓为贴花覆盖范围`;
    }
    this.el.texMetaLayers.textContent = `${layers.layers.filter((layer) => layer.visible).length} / ${layers.layers.length}`;
    if (this.el.texMetaDecals) {
      this.el.texMetaDecals.textContent = String((this.state.decals || []).length);
    }
    this.renderDecalMapList();
    this.el.texMetaSource.textContent = this.state.modelData?.format || '—';
    $$('[data-tex-view]', this.el.textureViewTabs).forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.texView === this.state.textureView);
    });
  }

  drawUvWireframe(ctx, pixelSize) {
    const model = this.state.modelData;
    const geometry = model?.geometry;
    if (!geometry) return;
    const uv = geometry.getAttribute('uv');
    const index = geometry.getIndex();
    if (!uv) return;
    const triangles = index ? index.count / 3 : uv.count / 3;
    if (!triangles) return;
    const stride = Math.max(1, Math.floor(triangles / 60000));
    const vertices = [];
    const getUv = (attributeIndex) => [uv.getX(attributeIndex) * pixelSize, uv.getY(attributeIndex) * pixelSize];
    ctx.save();
    ctx.strokeStyle = 'rgba(224,169,78,.62)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (let tri = 0; tri < triangles; tri += stride) {
      const a = index ? index.getX(tri * 3) : tri * 3;
      const b = index ? index.getX(tri * 3 + 1) : tri * 3 + 1;
      const c = index ? index.getX(tri * 3 + 2) : tri * 3 + 2;
      const pa = getUv(a);
      const pb = getUv(b);
      const pc = getUv(c);
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.lineTo(pc[0], pc[1]);
      ctx.lineTo(pa[0], pa[1]);
    }
    ctx.stroke();
    ctx.restore();
  }

  decalFootprint(decal) {
    const model = this.state.modelData;
    const geometry = model?.geometry;
    const uv = geometry?.getAttribute?.('uv');
    if (!uv || !decal?.faceIndices) return null;
    const index = geometry.getIndex();
    const faces = Array.from(decal.faceIndices || []);
    if (!faces.length) return null;
    const stride = Math.max(1, Math.ceil(faces.length / 700));
    const triangles = [];
    let cx = 0;
    let cy = 0;
    let count = 0;
    for (let i = 0; i < faces.length; i += stride) {
      const face = faces[i];
      const points = [];
      let valid = true;
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = index ? index.getX(face * 3 + corner) : face * 3 + corner;
        const u = uv.getX(vertex);
        const v = uv.getY(vertex);
        if (!Number.isFinite(u) || !Number.isFinite(v)) {
          valid = false;
          break;
        }
        points.push([u, v]);
        cx += u;
        cy += v;
        count += 1;
      }
      if (valid && points.length === 3) triangles.push(points);
    }
    if (!triangles.length || !count) return null;
    return { triangles, center: [cx / count, cy / count] };
  }

  decalMapEntries() {
    return (this.state.decals || []).map((decal, index) => ({
      decal,
      index,
      footprint: this.decalFootprint(decal),
      color: `hsl(${(index * 47 + 12) % 360} 82% 58%)`,
    }));
  }

  drawDecalMapOverlay(ctx, size, { emphasize = false } = {}) {
    const entries = this.decalMapEntries();
    ctx.save();
    for (const entry of entries) {
      if (!entry.footprint) continue;
      const { decal, index, footprint, color } = entry;
      const selected = decal.id === this.state.selectedDecalId;
      const alpha = decal.visible ? 1 : 0.28;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.strokeStyle = selected ? '#ffffff' : color;
      ctx.lineWidth = selected ? Math.max(2.5, size / 280) : Math.max(1, size / 700);
      for (const tri of footprint.triangles) {
        ctx.beginPath();
        ctx.moveTo(tri[0][0] * size, (1 - tri[0][1]) * size);
        ctx.lineTo(tri[1][0] * size, (1 - tri[1][1]) * size);
        ctx.lineTo(tri[2][0] * size, (1 - tri[2][1]) * size);
        ctx.closePath();
        ctx.globalAlpha = alpha * (emphasize ? 0.22 : 0.12);
        ctx.fill();
        ctx.globalAlpha = alpha * (selected ? 1 : 0.72);
        ctx.stroke();
      }
      const x = footprint.center[0] * size;
      const y = (1 - footprint.center[1]) * size;
      const radius = selected ? size / 55 : size / 78;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = selected ? '#ffffff' : color;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0c0f0d';
      ctx.font = `600 ${Math.max(10, radius * 0.95)}px ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(index + 1), x, y + 0.5);
    }
    ctx.restore();
  }

  renderDecalMapList() {
    const list = this.el.decalMapList;
    if (!list) return;
    const entries = this.decalMapEntries();
    if (!entries.length) {
      list.innerHTML = '<p class="decal-map-empty">还没有贴花。刻蚀完成后会在这里按上下层顺序显示。</p>';
      return;
    }
    list.innerHTML = entries
      .map(
        ({ decal, index, color }) => `
          <button type="button" class="decal-map-row ${decal.id === this.state.selectedDecalId ? 'is-selected' : ''} ${decal.visible ? '' : 'is-hidden'}" data-decal-map-id="${decal.id}">
            <span class="decal-map-index" style="--decal-color:${color}">${index + 1}</span>
            <span class="decal-map-name">${decal.name || `贴花 ${index + 1}`}</span>
            <span class="decal-map-meta">${decal.blend === 'multiply' ? '正片叠底' : decal.blend === 'screen' ? '滤色' : '正常'} · ${decal.opacity}%</span>
          </button>
        `,
      )
      .join('');
  }

  // ---------------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------------

  async toggleFinalPreview() {
    if (!this.state.layers || !this.viewer) return;
    if (this.state.finalPreview) {
      this.state.finalPreview = false;
      this.viewer.attachTexture(this.state.layers.compositeCanvas);
      if (this.viewer.decalGroup) this.viewer.decalGroup.visible = true;
      if (this.el.textureFinalPreviewBtn) {
        this.el.textureFinalPreviewBtn.innerHTML = `${icon('eye', 13)}<span>最终烘焙预览</span>`;
        this.el.textureFinalPreviewBtn.classList.remove('accent');
      }
      this.toasts.show('已恢复实时预览', 'info', 1800);
      return;
    }
    const baked = await this.buildExportCanvas();
    this.state.finalPreview = true;
    this.viewer.attachTexture(baked);
    if (this.viewer.decalGroup) this.viewer.decalGroup.visible = false;
    if (this.el.textureFinalPreviewBtn) {
      this.el.textureFinalPreviewBtn.innerHTML = `${icon('eyeOff', 13)}<span>恢复实时预览</span>`;
      this.el.textureFinalPreviewBtn.classList.add('accent');
    }
    this.toasts.show('当前显示最终烘焙效果，与游戏内贴图一致', 'info', 3000);
  }

  async buildExportCanvas(onProgress = () => {}, sizeOverride = 0) {
    const size = Math.max(256, Math.min(8192, Number(sizeOverride) || this.state.textureSize));
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const decals = (this.state.decals || []).filter((decal) => decal.visible);
    const layerCount = this.state.layers?.layers?.length || 0;
    const decalRenderSize = Math.max(
      256,
      Math.min(8192, Number(this.state.decalResolution) || size),
    );
    const decalCanvases = new Map();
    const exportGeometry =
      this.viewer?.getVisibleCombinedGeometry?.() || this.state.modelData.geometry;
    clearTimeout(this._decalRebuildTimer);
    for (const decal of decals) {
      if (this.viewer?.partMeshes?.length) {
        decal.raycast = (origin, direction, filter, far) =>
          this.viewer.raycastVisiblePartsLocal(origin, direction, filter, far);
      }
      decal.rebuild(exportGeometry, null);
    }
    for (let i = 0; i < decals.length; i += 1) {
      const decal = decals[i];
      onProgress(
        decals.length ? 8 + (i / decals.length) * 40 : 48,
        `烘焙贴花 ${i + 1}/${decals.length} · ${decal.name}`,
      );
      const result = await renderDecalCanvas({
        geometry: exportGeometry,
        image: decal.image,
        anchor: decal.anchor,
        normal: decal.normal,
        width: decal.width,
        height: decal.height,
        rotation: decal.rotation,
        flipX: decal.flipX,
        flipY: decal.flipY,
        basisRight: decal.projection === 'screen' ? decal.right : null,
        basisUp: decal.projection === 'screen' ? decal.up : null,
        textureSize: decalRenderSize,
        faceAllowed: null,
      });
      if (result.written) decalCanvases.set(decal.id, result.canvas);
    }

    const drawDecal = (decal) => {
      const decalCanvas = decalCanvases.get(decal.id);
      if (!decalCanvas) return;
      ctx.save();
      ctx.globalAlpha = decal.opacity / 100;
      ctx.globalCompositeOperation = decal.blend || 'source-over';
      ctx.drawImage(decalCanvas, 0, 0, size, size);
      ctx.restore();
    };
    const drawLayer = (layer) => {
      if (!layer?.visible || !layer.canvas) return;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blend || 'source-over';
      ctx.drawImage(layer.canvas, 0, 0);
      ctx.restore();
    };

    ctx.clearRect(0, 0, size, size);
    for (let position = 0; position <= layerCount; position += 1) {
      for (const decal of decals) {
        if (this.decalStackPosition(decal, layerCount) === position) drawDecal(decal);
      }
      if (position < layerCount) drawLayer(this.state.layers.layers[position]);
    }
    onProgress(52, '贴花已按图层顺序烘焙到导出贴图');
    return canvas;
  }

  openExportDialog(format = this.state.exportFormat) {
    if (!this.state.layers || !this.state.modelData) {
      this.toasts.show('请先载入可导出的模型');
      return;
    }
    const stats = this.state.modelData.stats || {};
    const canVehiclePack =
      Boolean(stats.tankTextures?.length) && !stats.bodyOnly;
    if (canVehiclePack && format === 'wtpack') format = 'tankpack';
    if (!canVehiclePack && format === 'tankpack') {
      format = stats.bodyOnly ? 'wtpack' : 'glb';
    }
    if (['glb', 'obj', 'png', 'tga', 'wtpack', 'tankpack'].includes(format)) {
      this.state.exportFormat = format;
    }
    $$('.export-card', this.el.exportOptions).forEach((card) => {
      if (card.dataset.format === 'tankpack') card.hidden = !canVehiclePack;
      if (card.dataset.format === 'wtpack') card.hidden = !stats.bodyOnly;
    });
    this.painter?.hideCursor();
    this.resetExportDialog();
    this.el.exportFilename.value = this.state.lastExportBase || this.suggestBaseName();
    if (this.el.exportResolution) {
      this.el.exportResolution.value = String(this.state.exportResolution || 4096);
    }
    this.el.exportUvLabel.textContent = `${Math.round(
      (this.state.modelData.stats.utilization || 0) * 100,
    )}% · 4K`;
    this.updateExportCardSelection();
    this.updateTankTemplateUI();
    this.el.exportFormatLabel.textContent =
      {
        glb: 'GLB',
        obj: 'OBJ + MTL + PNG',
        png: 'PNG',
        tga: 'TGA',
        wtpack: 'WT SKIN',
        tankpack: 'WT VEHICLE',
      }[this.state.exportFormat] || 'GLB';
    if (this.el.exportTextureMeta) {
      const resolution = this.state.exportResolution || 4096;
      this.el.exportTextureMeta.textContent =
        this.state.exportFormat === 'tga'
          ? `TGA · ${resolution}²`
          : this.state.exportFormat === 'wtpack'
            ? `TGA + BLK · ${resolution}²`
            : this.state.exportFormat === 'tankpack'
              ? `TGA × N + BLK · ${resolution}²`
              : `PNG · ${resolution}²`;
    }
    openDialog(this.el.exportDialog);
  }

  resetExportDialog() {
    this.el.exportProgress.hidden = true;
    this.el.exportProgressBar.style.width = '0%';
    this.el.exportProgressText.textContent = '正在打包工程';
    this.el.confirmExportBtn.disabled = false;
    this.el.exportDialog.dataset.busy = 'false';
    $$('[data-close-dialog="exportDialog"]').forEach((button) => {
      button.disabled = false;
    });
    this.state.exporting = false;
  }

  updateExportCardSelection() {
    $$('.export-card', this.el.exportOptions).forEach((card) => {
      card.classList.toggle('is-selected', card.dataset.format === this.state.exportFormat);
    });
  }

  async confirmExport() {
    if (this.state.exporting || !this.state.layers || !this.viewer?.mesh) return;
    if (this.state.exportFormat === 'tankpack') {
      if (
        !this.state.modelData?.stats?.tankTextures?.length ||
        this.state.modelData?.stats?.bodyOnly
      ) {
        this.toasts.error(
          '载具涂装包需要完整多材质模型和原始材质分块；请用完整模型重新导入后再导出。',
          6500,
        );
        return;
      }
    }
    if (this.state.exportFormat === 'wtpack' && !this.state.modelData?.stats?.bodyOnly) {
      this.toasts.error(
        '飞机涂装包需要“机体贴图”导入模式；请重新以机体模式导入飞机。',
        6500,
      );
      return;
    }
    this.state.exporting = true;
    this.painter?.hideCursor();
    this.el.confirmExportBtn.disabled = true;
    this.el.exportDialog.dataset.busy = 'true';
    $$('[data-close-dialog="exportDialog"]').forEach((button) => {
      button.disabled = true;
    });
    this.el.exportProgress.hidden = false;
    this.el.exportProgressBar.style.width = '0%';
    this.el.exportProgressText.textContent = '准备导出…';
    const base = this.el.exportFilename.value.trim() || this.suggestBaseName();
    this.state.lastExportBase = base;
    try {
      const exportResolution = Math.max(
        1024,
        Math.min(
          8192,
          Math.max(
            Number(this.el.exportResolution?.value) || 4096,
            Number(this.state.decalResolution) || 4096,
          ),
        ),
      );
      this.state.exportResolution = exportResolution;
      const baked = await this.buildExportCanvas(
        (percent, text) => {
          this.el.exportProgressBar.style.width = `${clamp(percent, 0, 100)}%`;
          this.el.exportProgressText.textContent = text || '烘焙贴花…';
        },
        exportResolution,
      );
      const exportStack = { ...this.state.layers, compositeCanvas: baked };
      const result = await exportPaintBundle({
        format: this.state.exportFormat,
        viewer: this.viewer,
        layerStack: exportStack,
        baseNameHint: base,
        sourceTransform: this.state.modelData?.sourceTransform,
        skinInfo: {
          texturePrefix:
            this.state.modelData?.stats?.bodyOnlyInfo?.primaryTextureName ||
            this.state.modelData?.stats?.primaryTextureName ||
            '',
          tankTextures: this.state.modelData?.stats?.tankTextures || [],
          tankTemplateId: this.state.tankTemplateId || 'auto',
          tankTemplateProfile:
            this.state.tankTemplateId === 'custom'
              ? this.state.tankTemplateProfile
              : null,
        },
        onProgress: (percent, text) => {
          this.el.exportProgressBar.style.width = `${clamp(52 + percent * 0.48, 0, 100)}%`;
          this.el.exportProgressText.textContent = text || '正在打包工程';
        },
      });
      if (result?.canceled) {
        this.el.exportProgressText.textContent = '已取消保存工程';
        this.state.exporting = false;
        this.el.confirmExportBtn.disabled = false;
        this.el.exportDialog.dataset.busy = 'false';
        $$('[data-close-dialog="exportDialog"]').forEach((button) => {
          button.disabled = false;
        });
        return;
      }
      this.el.exportProgressBar.style.width = '100%';
      this.el.exportProgressText.textContent = '导出完成';
      this.markDirty(false);
      this.toasts.success(
        `已导出 ${result.filename || '涂装文件'}${result.path && !String(result.path).endsWith(result.filename) ? ` · ${result.path}` : ''}`,
        4200,
      );
      await wait(420);
      this.state.exporting = false;
      this.el.exportDialog.dataset.busy = 'false';
      $$('[data-close-dialog="exportDialog"]').forEach((button) => {
        button.disabled = false;
      });
      closeDialog(this.el.exportDialog);
    } catch (error) {
      console.error('[HANGAR] Export failed:', error);
      this.el.exportProgressText.textContent = `导出失败：${error.message}`;
      this.toasts.error(`导出失败：${error.message}`, 6000);
      this.el.confirmExportBtn.disabled = false;
      this.state.exporting = false;
      this.el.exportDialog.dataset.busy = 'false';
      $$('[data-close-dialog="exportDialog"]').forEach((button) => {
        button.disabled = false;
      });
    }
  }

  async captureScreenshot() {
    if (this._screenshotBusy || !this.viewer) return;
    this._screenshotBusy = true;
    try {
      const blob = await this.viewer.captureBlob();
      if (!blob) throw new Error('无法捕获视口画面');
      const result = await exportScreenshot(blob, this.state.projectName, 'hangar');
      if (!result?.canceled) this.toasts.success('机库视图已保存为 PNG');
    } catch (error) {
      console.error(error);
      this.toasts.error(`截图保存失败：${error.message}`);
    } finally {
      this._screenshotBusy = false;
    }
  }

  // ---------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------

  resetHistory() {
    this.state.history = [];
    this.state.historyIndex = -1;
    this.state.historyBytes = 0;
    this.updateHistoryButtons();
  }

  pushHistory(entry) {
    if (!entry || !this.state.layers) return;
    const discarded = this.state.history.splice(this.state.historyIndex + 1);
    discarded.forEach((item) => {
      this.state.historyBytes -= item.bytes || 0;
    });
    this.state.history.push(entry);
    this.state.historyBytes += entry.bytes || 0;
    this.state.historyIndex = this.state.history.length - 1;
    while (
      this.state.history.length > 1 &&
      (this.state.historyBytes > HISTORY_LIMIT_BYTES ||
        this.state.history.length > HISTORY_LIMIT_ENTRIES)
    ) {
      const removed = this.state.history.shift();
      this.state.historyBytes -= removed.bytes || 0;
      this.state.historyIndex -= 1;
    }
    this.markDirty(true);
    this.updateHistoryButtons();
    if (this.state.finalPreview) this.scheduleFinalPreviewRefresh();
  }

  scheduleFinalPreviewRefresh() {
    clearTimeout(this._finalPreviewTimer);
    this._finalPreviewTimer = setTimeout(async () => {
      if (!this.state.finalPreview || this.state.busy) return;
      try {
        const baked = await this.buildExportCanvas();
        if (this.state.finalPreview) this.viewer.attachTexture(baked);
      } catch (error) {
        console.warn('[HANGAR] Final preview refresh failed:', error);
      }
    }, 450);
  }

  updateHistoryButtons() {
    this.el.undoBtn.disabled =
      this.state.historyBusy || this.state.historyIndex < 0;
    this.el.redoBtn.disabled =
      this.state.historyBusy ||
      this.state.historyIndex >= this.state.history.length - 1;
  }

  async applyDecalHistoryEntry(entry, direction) {
    const target = direction === 'undo' ? entry.before : entry.after;
    const currentId = entry.after?.id || entry.before?.id;
    if (currentId) this.removeDecalById(currentId, { dispose: true });
    if (target) await this.restoreDecalSnapshot(target);
    this.renderDecalObjects();
    this.updateStampUI();
  }

  async undo() {
    if (this.state.busy || this.state.historyBusy || this.painter?.isDrawing) return;
    if (this.state.historyIndex < 0) return;
    const entry = this.state.history[this.state.historyIndex];
    if (entry.type === 'decal') {
      this.state.historyBusy = true;
      this.updateHistoryButtons();
      try {
        await this.applyDecalHistoryEntry(entry, 'undo');
        this.state.historyIndex -= 1;
        this.markDirty(true);
        this.toasts.show(`撤销：${entry.label || '贴花操作'}`, 'info', 1300);
      } catch (error) {
        this.toasts.error(`撤销贴花失败：${error.message || error}`);
      } finally {
        this.state.historyBusy = false;
        this.updateHistoryButtons();
      }
      return;
    }
    const layer = this.state.layers?.getLayer(entry.layerId);
    if (!layer) {
      this.toasts.error('无法撤销：目标图层已被删除');
      return;
    }
    const ctx = layer.canvas.getContext('2d');
    ctx.putImageData(entry.before, entry.x, entry.y);
    this.state.layers.setActive(entry.layerId);
    this.state.layers.commitDirectPaint();
    this.state.historyIndex -= 1;
    this.markDirty(true);
    this.updateHistoryButtons();
    this.updateActiveLayerUI();
    this.scheduleLayerUI();
    this.scheduleTexturePreview();
    this.toasts.show(`撤销：${entry.label || '绘制笔触'}`, 'info', 1300);
  }

  async redo() {
    if (this.state.busy || this.state.historyBusy || this.painter?.isDrawing) return;
    if (this.state.historyIndex >= this.state.history.length - 1) return;
    const nextEntry = this.state.history[this.state.historyIndex + 1];
    if (nextEntry?.type === 'decal') {
      this.state.historyBusy = true;
      this.state.historyIndex += 1;
      this.updateHistoryButtons();
      try {
        await this.applyDecalHistoryEntry(nextEntry, 'redo');
        this.markDirty(true);
        this.toasts.show(`重做：${nextEntry.label || '贴花操作'}`, 'info', 1300);
      } catch (error) {
        this.state.historyIndex -= 1;
        this.toasts.error(`重做贴花失败：${error.message || error}`);
      } finally {
        this.state.historyBusy = false;
        this.updateHistoryButtons();
      }
      return;
    }
    this.state.historyIndex += 1;
    const entry = this.state.history[this.state.historyIndex];
    const layer = this.state.layers?.getLayer(entry.layerId);
    if (!layer) {
      this.state.historyIndex -= 1;
      this.toasts.error('无法重做：目标图层已被删除');
      return;
    }
    const ctx = layer.canvas.getContext('2d');
    ctx.putImageData(entry.after, entry.x, entry.y);
    this.state.layers.setActive(entry.layerId);
    this.state.layers.commitDirectPaint();
    this.markDirty(true);
    this.updateHistoryButtons();
    this.updateActiveLayerUI();
    this.scheduleLayerUI();
    this.scheduleTexturePreview();
    this.toasts.show(`重做：${entry.label || '绘制笔触'}`, 'info', 1300);
  }

  // ---------------------------------------------------------------------
  // State helpers
  // ---------------------------------------------------------------------

  markDirty(value = true) {
    this.state.dirty = Boolean(value);
    this.updateSaveState();
  }

  updateSaveState() {
    if (!this.el.saveState) return;
    if (this.state.busy) {
      this.el.saveState.classList.remove('is-dirty');
      this.el.saveState.innerHTML = '<i></i>处理中';
      this.el.saveState.classList.add('is-idle');
      return;
    }
    this.el.saveState.classList.toggle('is-dirty', this.state.dirty);
    this.el.saveState.classList.toggle('is-idle', !this.state.dirty);
    this.el.saveState.innerHTML = this.state.dirty
      ? '<i></i>有未导出的修改'
      : this.state.modelData
        ? '<i></i>工作区就绪'
        : '<i></i>等待模型';
  }

  paintActivity() {
    if (this.state.autoRotate) {
      this.state.autoRotate = false;
      this.viewer?.setAutoRotate(false);
      this.el.autoRotateToggle.checked = false;
    }
  }

  cancelCurrentStrokeIfAny() {
    if (this.painter?.isDrawing) this.painter.cancelStroke();
  }

  isDialogOpen() {
    return Boolean(document.querySelector('dialog[open]'));
  }

  toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen?.();
      } else {
        this.el.stage.requestFullscreen?.();
      }
    } catch (error) {
      console.warn('[HANGAR] Fullscreen failed:', error);
    }
  }

  updateFullscreenIcon() {
    const isFull = document.fullscreenElement === this.el.stage;
    if (this.el.fullscreenBtn) {
      this.el.fullscreenBtn.innerHTML = icon(isFull ? 'minimize' : 'maximize', 14);
    }
    if (isFull) this.painter?.hideCursor();
    setTimeout(() => this.viewer?.resize(), 80);
  }

  toggleWireframe() {
    if (!this.viewer) return;
    this.state.wireframe = !this.state.wireframe;
    this.el.wireframeToggle.checked = this.state.wireframe;
    this.viewer.setWireframe(this.state.wireframe);
    this.el.stageWireBtn.classList.toggle('is-active', this.state.wireframe);
  }

  saveSettingsSoon() {
    if (this._settingsTimer) return;
    this._settingsTimer = setTimeout(() => {
      this._settingsTimer = 0;
      this.saveSettings();
    }, 260);
  }

  saveSettings() {
    try {
      localStorage.setItem(
        SETTINGS_KEY,
        JSON.stringify({
          brush: this.state.brush,
          stamp: {
            rotation: this.state.stamp.rotation,
            opacity: this.state.stamp.opacity,
            blend: this.state.stamp.blend,
            flipX: this.state.stamp.flipX,
            flipY: this.state.stamp.flipY,
            mode: this.state.stamp.mode,
            brushSize: this.state.stamp.brushSize,
          },
          fill: this.state.fill,
          importMode: this.state.importMode,
        }),
      );
    } catch (error) {
      console.warn('[HANGAR] Settings could not be saved:', error);
    }
  }

  // ---------------------------------------------------------------------
  // Drag & drop
  // ---------------------------------------------------------------------

  bindDragAndDrop() {
    window.addEventListener('dragenter', (event) => {
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      event.preventDefault();
      this._dragDepth += 1;
      this.el.dropOverlay.classList.add('is-visible');
    });
    window.addEventListener('dragover', (event) => {
      if (Array.from(event.dataTransfer?.types || []).includes('Files')) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }
    });
    window.addEventListener('dragleave', (event) => {
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      this._dragDepth = Math.max(0, this._dragDepth - 1);
      if (this._dragDepth === 0) this.el.dropOverlay.classList.remove('is-visible');
    });
    window.addEventListener('drop', async (event) => {
      const types = Array.from(event.dataTransfer?.types || []);
      if (!types.includes('Files')) return;
      event.preventDefault();
      this._dragDepth = 0;
      this.el.dropOverlay.classList.remove('is-visible');
      if (this.state.busy) return;
      const files = await collectDroppedFiles(event.dataTransfer);
      if (!files.length) return;
      const projectFile = files.find((file) => isProjectFile(file));
      if (projectFile) {
        await this.handleProjectOpen(projectFile);
        return;
      }
      const modelFiles = files.filter((file) => isModelFile(file));
      const zipFiles = files.filter((file) => isZipFile(file));
      if (modelFiles.length || zipFiles.length) {
        await this.handleModelImport(files);
      } else if (files.some(isImageFile)) {
        await this.handleImageImport(files);
      } else {
        this.toasts.error('不支持的文件类型。请拖入模型、ZIP 模型包、.hangar 工程或图片素材。');
      }
    });

    this.el.stage.addEventListener('dragover', (event) => {
      const types = Array.from(event.dataTransfer?.types || []);
      if (!types.includes('application/x-hangar-asset')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      this.el.stage.classList.add('is-asset-drag');
      this.showAssetDragGhost(this._draggedAssetId, event.clientX, event.clientY);
    });
    this.el.stage.addEventListener('dragleave', (event) => {
      if (event.target !== this.el.stage && this.el.stage.contains(event.relatedTarget)) return;
      this.el.stage.classList.remove('is-asset-drag');
      this.hideAssetDragGhost();
    });
    this.el.stage.addEventListener('drop', async (event) => {
      const id =
        event.dataTransfer?.getData('application/x-hangar-asset') ||
        event.dataTransfer?.getData('text/plain')?.replace(/^hangar-asset:/, '') ||
        this._draggedAssetId;
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      this.el.stage.classList.remove('is-asset-drag');
      this.hideAssetDragGhost();
      this._draggedAssetId = null;
      if (this.state.busy || !this.state.layers) return;
      this.selectAsset(id, { toast: false });
      this.setTool('stamp');
      await wait(30);
      this.painter?.stampAt(event.clientX, event.clientY);
    });
  }

  // ---------------------------------------------------------------------
  // Keyboard
  // ---------------------------------------------------------------------

  bindKeyboard() {
    this._onKeyDown = (event) => {
      const target = event.target;
      const editing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (event.key === 'Escape') {
        if (this._etchSession || this._etchPending) {
          this.cancelEtchSession();
          this.toasts.show('已取消笔触刻蚀');
          event.preventDefault();
          return;
        }
        if (this._etchStencil) {
          this.clearEtchStencil();
          this.toasts.show('已取消贴花定位');
          event.preventDefault();
          return;
        }
        if (this.state.partBoxSelecting) {
          this.setPartBoxSelect(false);
          this.toasts.show('已取消部件框选');
          event.preventDefault();
          return;
        }
        if (this.state.partPicking) {
          this.setPartPicking(false);
          this.toasts.show('已取消部件拾取');
          event.preventDefault();
          return;
        }
        if (this.painter?.isDrawing) {
          this.painter.cancelStroke('已取消当前笔触');
          event.preventDefault();
          return;
        }
        if (!editing && this.state.spaceHeld) this.releaseSpaceNav();
        return;
      }
      if (editing) return;
      if (this.isDialogOpen()) return;
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl) {
        if (event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (event.shiftKey) this.redo();
          else this.undo();
          return;
        }
        if (event.key.toLowerCase() === 'y') {
          event.preventDefault();
          this.redo();
          return;
        }
        if (event.key.toLowerCase() === 'e') {
          event.preventDefault();
          this.openExportDialog();
          return;
        }
        if (event.key.toLowerCase() === 's') {
          event.preventDefault();
          this.saveProject();
          return;
        }
        if (event.key.toLowerCase() === 'o') {
          event.preventDefault();
          if (!this.state.busy) this.el.projectFileInput?.click();
          return;
        }
        return;
      }
      if (this.state.busy || this.painter?.isDrawing) return;
      switch (event.key.toLowerCase()) {
        case 'b':
          this.setTool('brush');
          break;
        case 'e':
          this.setTool('eraser');
          break;
        case 'g':
          this.setTool('fill');
          break;
        case 'i':
          this.setTool('picker');
          break;
        case 't':
          this.setTool('stamp');
          break;
        case 'r':
          this.setShapeType('rect');
          break;
        case 'o':
          this.setShapeType('ellipse');
          break;
        case 'l':
          this.setShapeType('line');
          break;
        case 'v':
          this.setMode(this.state.mode === 'view' ? 'paint' : 'view');
          break;
        case 'f':
          this.viewer?.frameModel(undefined, { animate: true });
          break;
        case '[':
          this.adjustBrushSize(-Math.max(2, Math.round(this.state.brush.size * 0.12)));
          break;
        case ']':
          this.adjustBrushSize(Math.max(2, Math.round(this.state.brush.size * 0.12)));
          break;
        case ' ':
          if (!event.repeat) {
            event.preventDefault();
            this.beginSpaceNav();
          }
          break;
        default:
          break;
      }
    };
    this._onKeyUp = (event) => {
      if (event.key === ' ' && this.state.spaceHeld) {
        event.preventDefault();
        this.releaseSpaceNav();
      }
    };
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', () => {
      if (this.state.spaceHeld) this.releaseSpaceNav();
    });
  }

  beginSpaceNav() {
    if (this.state.mode === 'view' || this.state.spaceHeld || this.painter?.isDrawing) return;
    this.state.spaceHeld = true;
    this.applyInteractionMode();
    this.updateHints();
    this.painter?.hideCursor();
  }

  releaseSpaceNav() {
    if (!this.state.spaceHeld) return;
    this.state.spaceHeld = false;
    this.applyInteractionMode();
    this.updateHints();
    this.painter?.refreshCursor();
  }

  adjustBrushSize(delta) {
    const isStamp = this.state.tool === 'stamp';
    const max = isStamp ? 1000 : 320;
    const size = clamp(Math.round(this.state.brush.size + delta), 1, max);
    this.state.brush.size = size;
    this.el.brushSize.max = String(max);
    this.el.brushSize.value = String(size);
    this.el.brushSizeOut.textContent = `${size} px`;
    if (isStamp && this.el.decalSizeInput) this.el.decalSizeInput.value = String(size);
    if (isStamp && this.getSelectedDecal()) {
      this.resizeSelectedDecal(size);
    } else {
      updateRangeFill(this.el.brushSize);
    }
    this.updateBrushReadout();
    this.painter?.refreshCursor();
    this.saveSettingsSoon();
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const app = new WarpaintApp();
window.hangarApp = app;
app.init().catch((error) => {
  console.error('[HANGAR] Fatal init error:', error);
  const overlay = document.getElementById('loadingOverlay');
  const title = document.getElementById('loadingTitle');
  const detail = document.getElementById('loadingDetail');
  if (title) title.textContent = '工作台初始化失败';
  if (detail) detail.textContent = error?.message || String(error);
  overlay?.classList.add('is-visible');
});

window.addEventListener('beforeunload', (event) => {
  if (app?.state?.dirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});

