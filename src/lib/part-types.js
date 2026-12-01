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
  { id: 'mg', label: '机枪/近防', en: 'MG', color: '#c98f58' },
  { id: 'track', label: '履带', en: 'TRACK', color: '#7f8c74' },
  { id: 'wheel', label: '轮组', en: 'WHEEL', color: '#8b9a86' },
  { id: 'suspension', label: '悬挂', en: 'SUSPENSION', color: '#7b8578' },
  { id: 'armor', label: '装甲/裙甲', en: 'ARMOR', color: '#9b9274' },
  { id: 'era', label: '反应装甲', en: 'ERA', color: '#a58d6a' },
  { id: 'storage', label: '储物/箱体', en: 'STORAGE', color: '#8f8777' },
  { id: 'optic', label: '观瞄/雷达', en: 'OPTIC', color: '#7f9aa0' },
  { id: 'antenna', label: '天线', en: 'ANTENNA', color: '#7d8f99' },
  { id: 'wing', label: '翼面', en: 'WING', color: '#789aa3' },
  { id: 'tail', label: '尾翼', en: 'TAIL', color: '#6f8fa0' },
  { id: 'cockpit', label: '座舱', en: 'COCKPIT', color: '#8a9fb2' },
  { id: 'engine', label: '动力/排气', en: 'ENGINE', color: '#9a7f62' },
  { id: 'propeller', label: '螺旋桨/旋翼', en: 'ROTOR', color: '#8a9a92' },
  { id: 'gear', label: '起落架', en: 'GEAR', color: '#7f887f' },
  { id: 'weapon', label: '武器/挂架', en: 'WEAPON', color: '#b66f5b' },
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
    id: 'mg',
    words: ['machinegun', 'machine_gun', 'mg', 'coaxial', 'aa_gun', 'ciws', '机枪', '机炮', '近防'],
  },
  {
    id: 'gun',
    words: ['gun', 'cannon', 'barrel', 'mantlet', 'breech', 'muzzle', 'main_gun', '火炮', '主炮', '炮管', '防盾', '炮盾', '炮闩'],
  },
  {
    id: 'turret',
    words: ['turret', 'tower', 'cupola', 'basket', '炮塔', '炮台', '指挥塔', '吊篮'],
  },
  {
    id: 'era',
    words: ['era_', 'reactive', 'kontakt', 'relikt', '反应装甲', '爆炸反应'],
  },
  {
    id: 'suspension',
    words: ['suspension', 'torsion', 'spring', 'damper', 'shock', 'bogie', 'swing_arm', '悬挂', '扭杆', '减震', '平衡肘'],
  },
  {
    id: 'wheel',
    words: ['wheel', 'roadwheel', 'sprocket', 'idler', 'roller', 'tire', 'tyre', 'hub', '负重轮', '诱导轮', '主动轮', '橡胶轮', '车轮', '轮毂'],
  },
  {
    id: 'track',
    words: ['track', '履带', '履带板', '履带链'],
  },
  {
    id: 'propeller',
    words: ['propeller', 'prop_', 'rotor', 'blade', '螺旋桨', '旋翼', '桨叶', '桨毂'],
  },
  {
    id: 'gear',
    words: ['landing_gear', 'undercarriage', 'gear_strut', 'strut', 'oleo', '起落架', '减震柱'],
  },
  {
    id: 'wing',
    words: ['wing', 'aileron', 'flap', 'elevator', 'slat', 'spoiler', '机翼', '翼面', '副翼', '襟翼', '前缘', '扰流'],
  },
  {
    id: 'tail',
    words: ['tail', 'fin', 'rudder', 'stabilizer', '尾翼', '垂尾', '平尾', '方向舵', '水平尾翼'],
  },
  {
    id: 'engine',
    words: ['engine', 'nozzle', 'exhaust', 'intake', 'turbine', 'compressor', '发动机', '喷口', '尾喷', '进气道', '尾喷管', '涡轮'],
  },
  {
    id: 'optic',
    words: ['optic', 'sight', 'scope', 'thermal', 'camera', 'radar', 'rwr', 'laser', '观瞄', '瞄准', '热像', '雷达', '测距', '光电'],
  },
  {
    id: 'antenna',
    words: ['antenna', 'aerial', 'mast', 'whip', '天线', '桅杆'],
  },
  {
    id: 'storage',
    words: ['storage', 'box', 'crate', 'container', 'locker', 'basket', 'bag', 'stowage', '储物', '工具箱', '行李箱', '杂物'],
  },
  {
    id: 'weapon',
    words: ['missile', 'pylon', 'bomb', 'rocket', 'launcher', 'rail', 'missile_pod', '导弹', '挂架', '炸弹', '火箭', '发射架', '发射筒'],
  },
  {
    id: 'armor',
    words: ['armor', 'armour', 'skirt', 'fender', 'shield', 'spaced', 'armor_plate', '装甲', '裙甲', '挡泥板', '侧裙', '附加装甲'],
  },
  {
    id: 'utility',
    words: [
      'airbrake',
      'refuel',
      'hatch',
      'door',
      'light',
      'lamp',
      'tool',
      'hook',
      'cable',
      'decor',
      'detail',
      'glass',
      'mirror',
      'pipe',
      'wire',
      'handle',
      'step',
      'grill',
      'mesh',
      'vent',
      'plate',
      '附件',
      '舱门',
      '车灯',
      '加油',
      '减速板',
      '探照灯',
      '金属件',
      '挂钩',
      '缆绳',
      '玻璃',
      '装饰',
    ],
  },
  {
    id: 'other',
    words: ['暗部', '锈蚀', '编号', 'misc', 'other'],
  },
  {
    id: 'hull',
    words: ['hull', 'body', 'fuselage', 'chassis', 'frame', '@root', '车体', '机身', '船体', '底盘', 'fuse', 'корпус'],
  },
];

function matchWord(value, word) {
  if (/[^\x00-\x7f]/.test(word) || word.includes('_')) return value.includes(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(value);
}

function matchByName(name) {
  const value = String(name || '').toLowerCase().replace(/^bone_/, '');
  for (const rule of RULES) {
    if (rule.words.some((word) => matchWord(value, word))) return rule.id;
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
  // Do not guess hull/turret from size alone: attached decor, ERA blocks and
  // turret sub-objects often sit inside the hull bounds and would be
  // misclassified. Unknown geometry stays "其他".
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
    // Blender doesn't infer a semantic type from bounding-box size. Keep the
    // authored object name authoritative; unknown objects stay "其他".
    const categoryId = matchByName(part.name) || 'other';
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
