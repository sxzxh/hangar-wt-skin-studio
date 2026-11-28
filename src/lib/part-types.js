/**
 * Lightweight part classification for imported models.
 *
 * War Thunder-style models usually keep meaningful object names ("turret",
 * "gun_barrel", "wing_l"), but exporters are inconsistent. We first use a
 * keyword dictionary and then fall back to coarse geometry heuristics.
 */

export const PART_CATEGORIES = [
  { id: 'hull', label: '车体/机身', en: 'HULL', color: '#b9a06a' },
  { id: 'turret', label: '炮塔', en: 'TURRET', color: '#d6a34b' },
  { id: 'gun', label: '火炮', en: 'GUN', color: '#c47d4b' },
  { id: 'track', label: '履带', en: 'TRACK', color: '#7f8c74' },
  { id: 'wheel', label: '轮组', en: 'WHEEL', color: '#8b9a86' },
  { id: 'wing', label: '翼面', en: 'WING', color: '#789aa3' },
  { id: 'tail', label: '尾翼', en: 'TAIL', color: '#6f8fa0' },
  { id: 'cockpit', label: '座舱', en: 'COCKPIT', color: '#8a9fb2' },
  { id: 'engine', label: '动力', en: 'ENGINE', color: '#9a7f62' },
  { id: 'weapon', label: '武器/挂架', en: 'WEAPON', color: '#b66f5b' },
  { id: 'armor', label: '装甲/附件', en: 'ARMOR', color: '#9b9274' },
  { id: 'utility', label: '附件', en: 'UTILITY', color: '#7d827d' },
  { id: 'other', label: '其他', en: 'OTHER', color: '#666f6a' },
];

const CATEGORY_MAP = new Map(PART_CATEGORIES.map((item) => [item.id, item]));

const RULES = [
  {
    id: 'cockpit',
    words: ['cockpit', 'canopy', '座舱', '驾驶舱', '风挡', '座仓'],
  },
  {
    id: 'gun',
    words: ['gun', 'cannon', 'barrel', 'mantlet', 'main_gun', '火炮', '主炮', '炮管', '防盾', '炮盾'],
  },
  {
    id: 'turret',
    words: ['turret', 'tower', 'cupola', '炮塔', '炮台', '指挥塔'],
  },
  {
    id: 'wheel',
    words: ['wheel', 'roadwheel', 'sprocket', 'idler', 'roller', 'tire', 'tyre', '负重轮', '诱导轮', '主动轮', '橡胶轮', '车轮'],
  },
  {
    id: 'track',
    words: ['track', '履带', '履带板', '履带链'],
  },
  {
    id: 'wing',
    words: ['wing', 'aileron', 'flap', 'elevator', 'slat', '机翼', '翼面', '副翼', '襟翼', '前缘'],
  },
  {
    id: 'tail',
    words: ['tail', 'fin', 'rudder', 'stabilizer', '尾翼', '垂尾', '平尾', '方向舵', '水平尾翼'],
  },
  {
    id: 'engine',
    words: ['engine', 'nozzle', 'exhaust', 'intake', 'turbine', '发动机', '喷口', '尾喷', '进气道', '尾喷管'],
  },
  {
    id: 'weapon',
    words: ['missile', 'pylon', 'bomb', 'rocket', 'pod', 'launcher', '导弹', '挂架', '炸弹', '火箭', '发射架'],
  },
  {
    id: 'armor',
    words: ['armor', 'armour', 'skirt', 'fender', 'shield', '装甲', '裙甲', '挡泥板', '侧裙'],
  },
  {
    id: 'utility',
    words: ['airbrake', 'refuel', 'hatch', 'door', 'antenna', 'light', 'lamp', '附件', '舱门', '天线', '车灯', '加油', '减速板', '探照灯', '金属件'],
  },
  {
    id: 'other',
    words: ['暗部', '锈蚀', '编号', 'misc', 'other'],
  },
  {
    id: 'hull',
    words: ['hull', 'body', 'fuselage', 'chassis', 'frame', '车体', '机身', '船体', '底盘', 'fuse'],
  },
];

function matchByName(name) {
  const value = String(name || '').toLowerCase();
  for (const rule of RULES) {
    if (rule.words.some((word) => value.includes(word))) return rule.id;
  }
  return null;
}

function geometryGuess(part, modelBox) {
  const size = part.bounds.size;
  const center = part.bounds.center;
  const modelSize = modelBox.size;
  const maxDim = Math.max(modelSize.x, modelSize.y, modelSize.z) || 1;
  const largest = Math.max(size.x, size.y, size.z);
  const smallest = Math.min(size.x, size.y, size.z) || 0.0001;
  const low = center.y < modelBox.min.y + modelSize.y * 0.28;
  const high = center.y > modelBox.min.y + modelSize.y * 0.55;
  const longZ = size.z > Math.max(size.x, size.y) * 2.4;
  const flatWide = size.x > size.y * 2.5 && size.z > size.y * 2.5;

  if (low && smallest < maxDim * 0.09 && largest < maxDim * 0.22) return 'wheel';
  if (low && flatWide && size.y < modelSize.y * 0.35) return 'track';
  if (high && longZ && size.y < maxDim * 0.14) return 'gun';
  if (high && largest < maxDim * 0.35) return 'turret';
  if (largest > maxDim * 0.45 && center.y < modelBox.min.y + modelSize.y * 0.55) return 'hull';
  return 'other';
}

function computePartBounds(model) {
  const { geometry, parts, faceParts } = model;
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!position || !faceParts || !parts?.length) return null;
  const mins = new Float32Array(parts.length * 3).fill(Infinity);
  const maxs = new Float32Array(parts.length * 3).fill(-Infinity);
  const faceCount = Math.min(
    faceParts.length,
    index ? index.count / 3 : position.count / 3,
  );
  for (let face = 0; face < faceCount; face += 1) {
    const partId = faceParts[face];
    if (partId >= parts.length) continue;
    const base = partId * 3;
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = index ? index.getX(face * 3 + corner) : face * 3 + corner;
      const x = position.getX(vertex);
      const y = position.getY(vertex);
      const z = position.getZ(vertex);
      if (x < mins[base]) mins[base] = x;
      if (y < mins[base + 1]) mins[base + 1] = y;
      if (z < mins[base + 2]) mins[base + 2] = z;
      if (x > maxs[base]) maxs[base] = x;
      if (y > maxs[base + 1]) maxs[base + 1] = y;
      if (z > maxs[base + 2]) maxs[base + 2] = z;
    }
  }

  const modelBox = {
    min: { x: Infinity, y: Infinity, z: Infinity },
    max: { x: -Infinity, y: -Infinity, z: -Infinity },
    size: { x: 0, y: 0, z: 0 },
  };
  for (const part of parts) {
    const base = part.id * 3;
    if (!Number.isFinite(mins[base])) {
      part.bounds = null;
      continue;
    }
    const min = { x: mins[base], y: mins[base + 1], z: mins[base + 2] };
    const max = { x: maxs[base], y: maxs[base + 1], z: maxs[base + 2] };
    const size = { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z };
    part.bounds = {
      min,
      max,
      size,
      center: {
        x: (min.x + max.x) / 2,
        y: (min.y + max.y) / 2,
        z: (min.z + max.z) / 2,
      },
    };
    modelBox.min.x = Math.min(modelBox.min.x, min.x);
    modelBox.min.y = Math.min(modelBox.min.y, min.y);
    modelBox.min.z = Math.min(modelBox.min.z, min.z);
    modelBox.max.x = Math.max(modelBox.max.x, max.x);
    modelBox.max.y = Math.max(modelBox.max.y, max.y);
    modelBox.max.z = Math.max(modelBox.max.z, max.z);
  }
  modelBox.size = {
    x: modelBox.max.x - modelBox.min.x,
    y: modelBox.max.y - modelBox.min.y,
    z: modelBox.max.z - modelBox.min.z,
  };
  return modelBox;
}

export function classifyParts(model) {
  if (!model?.parts?.length) return model;
  if (model.parts[0]?.category && model.parts[0]?.categoryLabel) return model;
  const modelBox = computePartBounds(model);
  if (!modelBox) return model;
  for (const part of model.parts) {
    const categoryId = matchByName(part.name) || (part.bounds ? geometryGuess(part, modelBox) : 'other');
    const category = CATEGORY_MAP.get(categoryId) || CATEGORY_MAP.get('other');
    part.category = category.id;
    part.categoryLabel = category.label;
    part.categoryEn = category.en;
    part.categoryColor = category.color;
  }
  return model;
}

export function categoryInfo(id) {
  return CATEGORY_MAP.get(id) || CATEGORY_MAP.get('other');
}
