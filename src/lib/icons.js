import {
  Archive,
  ArrowDown,
  ArrowUp,
  Box,
  Brush,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Copy,
  Crop,
  Crosshair,
  Download,
  Droplets,
  Eraser,
  Eye,
  EyeOff,
  FileBox,
  FileImage,
  FlipHorizontal2,
  FlipVertical2,
  Focus,
  FolderOpen,
  Gauge,
  Grid,
  Hand,
  ImagePlus,
  Images,
  Info,
  Layers,
  Layers2,
  Lock,
  LockOpen,
  Maximize,
  Merge,
  Minimize,
  MousePointer2,
  Move3D,
  Orbit,
  PaintBucket,
  Palette,
  Pencil,
  Pipette,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scan,
  Settings2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Stamp,
  Sun,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide';

const ICONS = {
  archive: Archive,
  arrowDown: ArrowDown,
  arrowUp: ArrowUp,
  box: Box,
  brush: Brush,
  camera: Camera,
  check: Check,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
  circleHelp: CircleHelp,
  copy: Copy,
  crop: Crop,
  crosshair: Crosshair,
  download: Download,
  droplets: Droplets,
  eraser: Eraser,
  eye: Eye,
  eyeOff: EyeOff,
  fileBox: FileBox,
  fileImage: FileImage,
  flipHorizontal2: FlipHorizontal2,
  flipVertical2: FlipVertical2,
  focus: Focus,
  folderOpen: FolderOpen,
  gauge: Gauge,
  grid: Grid,
  hand: Hand,
  imagePlus: ImagePlus,
  images: Images,
  info: Info,
  layers: Layers,
  layers2: Layers2,
  lock: Lock,
  lockOpen: LockOpen,
  maximize: Maximize,
  merge: Merge,
  minimize: Minimize,
  mousePointer2: MousePointer2,
  move3d: Move3D,
  orbit: Orbit,
  paintBucket: PaintBucket,
  palette: Palette,
  pencil: Pencil,
  pipette: Pipette,
  plus: Plus,
  redo2: Redo2,
  rotateCcw: RotateCcw,
  rotateCw: RotateCw,
  save: Save,
  scan: Scan,
  settings2: Settings2,
  shield: Shield,
  sliders: SlidersHorizontal,
  sparkles: Sparkles,
  stamp: Stamp,
  sun: Sun,
  trash2: Trash2,
  undo2: Undo2,
  upload: Upload,
  x: X,
};

function attrsToString(attrs = {}) {
  return Object.entries(attrs)
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}="${value}"`)
    .join(' ');
}

function nodeToString(node) {
  if (!Array.isArray(node)) return '';
  const [tag, attrs, children] = node;
  const childString = Array.isArray(children) ? children.map(nodeToString).join('') : '';
  return `<${tag} ${attrsToString(attrs)}>${childString}</${tag}>`;
}

/**
 * Returns an inline SVG string for a named interface icon.
 * @param {keyof typeof ICONS|string} name
 * @param {number} size
 * @param {number} strokeWidth
 */
export function icon(name, size = 18, strokeWidth = 1.8) {
  const node = ICONS[name] || CircleHelp;
  const children = Array.isArray(node?.[0])
    ? node.map(nodeToString).join('')
    : Array.isArray(node?.[2])
      ? node[2].map(nodeToString).join('')
      : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${children}</svg>`;
}

/**
 * Replace every [data-icon] placeholder under root with its inline SVG.
 */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    const name = el.dataset.icon;
    if (!name) return;
    el.innerHTML = icon(name, Number(el.dataset.iconSize) || 18);
  });
}

export function setIcon(el, name, size = 18) {
  if (!el) return;
  el.innerHTML = icon(name, size);
  el.dataset.icon = name;
}
