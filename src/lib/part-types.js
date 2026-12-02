/**
 * Lightweight part classification for imported models.
 *
 * War Thunder-style models usually keep meaningful object names ("turret",
 * "gun_barrel", "wing_l"), but exporters are inconsistent. We first use a
 * keyword dictionary and then fall back to coarse geometry heuristics.
 */

export const PART_CATEGORIES = [
  { id: 'track', label: '履带', en: 'TRACK', color: '#7f8c74' },
  { id: 'wheel', label: '车轮', en: 'WHEEL', color: '#8b9a86' },
  { id: 'glass', label: '玻璃与观察设备', en: 'GLASS', color: '#7f9aa8' },
  { id: 'armor', label: '附加装甲', en: 'ARMOR', color: '#9b9274' },
  { id: 'turret', label: '炮塔', en: 'TURRET', color: '#d6a34b' },
  { id: 'gun', label: '火炮与武器', en: 'GUN', color: '#c47d4b' },
  { id: 'wing', label: '机翼', en: 'WING', color: '#789aa3' },
  { id: 'fuselage', label: '机身', en: 'FUSELAGE', color: '#8a9fb2' },
  { id: 'hull', label: '车体', en: 'HULL', color: '#b9a06a' },
  { id: 'engine', label: '发动机与排气', en: 'ENGINE', color: '#9a7f62' },
  { id: 'other', label: '其他零件', en: 'OTHER', color: '#666f6a' },
];

const CATEGORY_MAP = new Map(PART_CATEGORIES.map((item) => [item.id, item]));

const RULES = [
  { id: 'track', re: /track|tread/i },
  { id: 'wheel', re: /wheel|tire|tyre/i },
  { id: 'glass', re: /glass|optic|lens/i },
  { id: 'armor', re: /add_body|armor|era|screen/i },
  { id: 'turret', re: /turret/i },
  { id: 'gun', re: /gun|barrel|cannon|mg_/i },
  { id: 'wing', re: /wing/i },
  { id: 'fuselage', re: /fuselage/i },
  { id: 'hull', re: /body|hull|chassis/i },
  { id: 'engine', re: /engine|exhaust/i },
];

function matchByName(name) {
  const value = String(name || '').toLowerCase();
  for (const rule of RULES) {
    if (rule.re.test(value)) return rule.id;
  }
  return null;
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
    const materialText = (part.materialIndices || [])
      .map((index) => {
        const material = model.materials?.[index];
        return `${material?.name || ''} ${material?.diffuseName || ''}`;
      })
      .join(' ');
    const categoryId = matchByName(`${materialText} ${part.name}`) || 'other';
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
