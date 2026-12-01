import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import JSZip from 'jszip';
import { baseName, saveFile } from './ui.js';

function canvasToBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法生成 PNG 数据'));
    }, type);
  });
}

export function canvasToTgaBlob(canvas) {
  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const headerSize = 18;
  const bytes = new Uint8Array(headerSize + width * height * 4);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 0); // ID length
  view.setUint8(1, 0); // no color map
  view.setUint8(2, 2); // uncompressed true-color
  view.setUint16(3, 0, true);
  view.setUint16(5, 0, true);
  view.setUint8(7, 0);
  view.setUint16(8, 0, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, width, true);
  view.setUint16(14, height, true);
  view.setUint8(16, 32); // BGRA
  view.setUint8(17, 0x08); // 8-bit alpha, bottom-left origin (classic TGA)
  let hasAlpha = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 0) {
      hasAlpha = true;
      break;
    }
  }
  // A fully transparent alpha channel makes an otherwise valid diffuse skin
  // invisible in War Thunder. Treat "all alpha = 0" as an opaque texture.
  let offset = headerSize;
  // The paint canvas uses the OpenGL texture convention while War Thunder's
  // body template uses the authored image orientation. Write canvas rows
  // top-down into the bottom-left TGA so the decoded skin matches the WT
  // template (otherwise the aircraft samples transparent gaps at UV seams).
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (y * width + x) * 4;
      bytes[offset] = pixels[source + 2];
      bytes[offset + 1] = pixels[source + 1];
      bytes[offset + 2] = pixels[source];
      bytes[offset + 3] = hasAlpha ? pixels[source + 3] : 255;
      offset += 4;
    }
  }
  return new Blob([bytes], { type: 'image/x-tga' });
}

export async function exportTga(layerStack, baseNameHint) {
  const base = normalizeBase(baseNameHint);
  const blob = canvasToTgaBlob(layerStack.compositeCanvas);
  const filename = `${base}_skin.tga`;
  const result = await saveFile({
    filename,
    blob,
    mime: 'image/x-tga',
    filters: [{ name: 'Targa Image', extensions: ['tga'] }],
  });
  return { ...result, filename };
}

export async function exportWtSkinPack({
  layerStack,
  baseNameHint,
  texturePrefix = '',
  onProgress = () => {},
}) {
  const base = normalizeBase(baseNameHint);
  const rawPrefix = String(texturePrefix || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop();
  const prefix = rawPrefix.replace(/\.[^.]+$/, '');
  const stem = (prefix || base).replace(/_c$/i, '');
  const textureName = `${stem}.tga`;
  const blkName = `${stem}.blk`;
  const fromPattern = prefix ? `${prefix}*` : `${base}_c*`;
  const blk = [
    'name:t="user"',
    '',
    'replace_tex{',
    `  from:t="${fromPattern}"`,
    `  to:t="${textureName}"`,
    '}',
    '',
  ].join('\n');
  const readme = [
    'HANGAR WT SKIN PACK',
    '',
    `1. 解压整个「${base}」文件夹到 War Thunder/UserSkins/。`,
    '2. 进入机库 → 涂装 → 自定义，选择该涂装。',
    '3. 本包只替换漫反射贴图；原有机体法线贴图保持不变。',
    '4. 如果游戏内未刷新，退出并重新进入机库。',
    '',
    `Diffuse: ${textureName}`,
    `Replace: ${fromPattern}`,
    '',
  ].join('\n');

  onProgress(8, '编码 32 位 TGA…');
  const tgaBlob = canvasToTgaBlob(layerStack.compositeCanvas);
  const zip = new JSZip();
  zip.file(`${base}/${textureName}`, tgaBlob);
  zip.file(`${base}/${blkName}`, blk);
  zip.file(`${base}/README.txt`, readme);
  onProgress(55, '打包 UserSkins 涂装包…');
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE',
    streamFiles: false,
  });
  onProgress(90, '保存 ZIP…');
  const filename = `${base}_wt_skin.zip`;
  const result = await saveFile({
    filename,
    blob,
    mime: 'application/zip',
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
  });
  return { ...result, filename };
}

function tankTextureBase(entry) {
  const material = String(entry.materialName || '').trim();
  const raw = String(entry.textureName || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/\.[^.]+$/, '');
  let stem = raw || material || 'texture';
  if (material && raw.toLowerCase().startsWith(material.toLowerCase())) {
    stem = material;
  } else {
    const duplicate = stem.match(/^(.+?)_c_(.+)$/i);
    if (
      duplicate &&
      (duplicate[2] === duplicate[1] ||
        duplicate[2].startsWith(`${duplicate[1]}_c`))
    ) {
      stem = duplicate[1];
    } else {
      stem = stem
        .replace(/_c_(?:us_)?camo.*$/i, '')
        .replace(/_c_us_camo.*$/i, '')
        .replace(/_c$/i, '');
    }
  }
  return stem.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^[_ .-]+|[_ .-]+$/g, '') || 'texture';
}

const TANK_TEMPLATE_PROFILES = [
  {
    id: 'cn_al_khalid_1',
    match: /al_khalid/i,
    label: '哈立德 I',
    folder: 'cn_al_khalid_1',
    blkName: 'cn_al_khalid_1.blk',
    shared: {
      name: 'pak_desert_bicolor',
      from: 'ussr_camo_green*',
      color: [85, 86, 69],
      size: 1024,
    },
    materials: [
      {
        match: /^mbt_2000_body_c/i,
        output: 'mbt_2000_body',
        from: 'mbt_2000_body_c*',
      },
      {
        match: /^al_khalid_1_body_c/i,
        output: 'al_khalid_1_body',
        from: 'al_khalid_1_body_c*',
      },
      {
        match: /^al_khalid_1_turret_c/i,
        output: 'al_khalid_1_turret',
        from: 'al_khalid_1_turret_c*',
      },
      {
        match: /^al_khalid_1_gun_c/i,
        output: 'al_khalid_1_gun',
        from: 'al_khalid_1_gun_c*',
      },
      {
        match: /^mg_qjc88_c/i,
        output: 'mg_qjc88',
        from: 'mg_qjc88_c*',
      },
      {
        match: /^mbt_2000_mount_c/i,
        output: 'mbt_2000_mount',
        from: 'mbt_2000_mount_c*',
        width: 128,
        height: 128,
      },
    ],
  },
  {
    id: 'cn_oplot_t',
    match: /oplot_t/i,
    label: 'Oplot-T',
    folder: 'cn_oplot_t',
    blkName: 'cn_oplot_t.blk',
    sharedLast: true,
    shared: {
      name: 'ussr_camo_green',
      from: 'ussr_camo_green*',
      color: [73, 76, 47],
      size: 512,
    },
    materials: [
      {
        match: /^oplot_t_add_c/i,
        output: 'oplot_t_skin_p_add',
        from: 'oplot_t_add_c*',
      },
      {
        match: /^oplot_t_body_c/i,
        output: 'oplot_t_skin_p_body',
        from: 'oplot_t_body_c*',
      },
      {
        match: /^oplot_t_gun_c/i,
        output: 'oplot_t_skin_p_gun',
        from: 'oplot_t_gun_c*',
      },
      {
        match: /^oplot_t_turret_c/i,
        output: 'oplot_t_skin_p_turret',
        from: 'oplot_t_turret_c*',
      },
    ],
  },
  {
    id: 'cn_m1a2t',
    match: /m1a2t/i,
    label: 'M1A2T',
    folder: 'cn_m1a2t',
    blkName: 'cn_m1a2t.blk',
    shared: {
      name: 'us_camo_modern_green',
      from: 'us_camo_olive*',
      color: [49, 56, 44],
      size: 512,
    },
    materials: [
      {
        source: 'm1a1_abrams_body',
        output: 'm1a1_abrams_body',
        from: 'm1a1_abrams_body_c*',
      },
      {
        source: 'm1a2t',
        output: 'm1a2t',
        from: 'm1a2t_c*',
      },
      {
        source: 'm1a1_abrams_body_add',
        output: 'm1a1_abrams_body_add',
        from: 'm1a1_abrams_body_add_c*',
      },
      {
        source: 'm1a2_abrams_body_add',
        output: 'm1a2_abrams_body_add',
        from: 'm1a2_abrams_body_add_c*',
      },
      {
        source: 'm1a2_abrams_turret',
        output: 'm1a2_abrams_turret',
        from: 'm1a2_abrams_turret_c*',
      },
      {
        source: 'm1a1_abrams_ammo_box',
        output: 'm1a1_abrams_ammo_box',
        from: 'm1a1_abrams_ammo_box_c*',
      },
      {
        source: 'm1a2_abrams_gun',
        output: 'm1a2_abrams_gun',
        from: 'm1a2_abrams_gun_c*',
      },
      {
        source: 'water_barrel_a',
        output: 'water_barrel_a',
        from: 'water_barrel_a_c*',
      },
      {
        source: 'bag_roll_b',
        output: 'bag_roll_b',
        from: 'bag_roll_b_c*',
      },
      {
        source: 'us_m1a1_hc_abrams_phys_track',
        output: 'us_m1a1_hc_abrams_phys_track',
        from: 'us_m1a1_hc_abrams_phys_track_c*',
      },
    ],
  },
  {
    id: 'cn_ztz_99a',
    match: /ztz_99a/i,
    label: 'ZTZ99A',
    folder: 'cn_ztz_99a',
    blkName: 'cn_ztz_99a.blk',
    shared: {
      name: 'ussr_camo_green',
      from: 'ussr_camo_green*',
      color: [73, 76, 47],
      size: 512,
    },
    materials: [
      {
        match: /^ztz_99a_body_c/i,
        output: 'ztz_99a_body',
        from: 'ztz_99a_body_c*',
      },
      {
        match: /^ztz_99a_gun_c/i,
        output: 'ztz_99a_gun',
        from: 'ztz_99a_gun_c*',
      },
      {
        match: /^ztz_99a_turret_c/i,
        output: 'ztz_99a_turret',
        from: 'ztz_99a_turret_c*',
      },
      {
        match: /^mg_qjc88_c/i,
        output: 'mg_qjc88',
        from: 'mg_qjc88_c*',
      },
      {
        match: /^ztz_99a_mg_c/i,
        output: 'ztz_99a_mg',
        from: 'ztz_99a_mg_c*',
      },
    ],
  },
];

function splitTankCamoStem(entry) {
  const raw = String(entry?.textureName || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/\.[^.]+$/, '');
  const match = raw.match(/^(.*)_c_([a-z0-9][a-z0-9_]*)$/i);
  if (!match) return null;
  return { raw, prefix: match[1], camo: match[2] };
}

function buildAutoTankTemplateProfile(tankTextures) {
  const counts = new Map();
  const entries = [];
  for (const entry of tankTextures) {
    if (!entry || !entry.w || !entry.h || !entry.spanU || !entry.spanV) continue;
    const stem = splitTankCamoStem(entry);
    if (!stem) continue;
    counts.set(stem.camo, (counts.get(stem.camo) || 0) + 1);
    entries.push({ entry, stem });
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const camo = ranked[0]?.[0];
  const camoCount = ranked[0]?.[1] || 0;
  if (!camo || camoCount < 2) return null;
  const byOutput = new Map();
  for (const { entry, stem } of entries) {
    if (stem.camo !== camo) continue;
    if (!byOutput.has(stem.prefix)) byOutput.set(stem.prefix, []);
    byOutput.get(stem.prefix).push(entry);
  }
  if (byOutput.size < 2) return null;
  const outputs = [...byOutput.keys()];
  const bodyCandidates = outputs.filter((name) => name.endsWith('_body'));
  let vehicleId = '';
  let bestScore = -1;
  for (const body of bodyCandidates) {
    const prefix = body.replace(/_body$/, '');
    const score = outputs.filter((name) => name.startsWith(`${prefix}_`)).length;
    if (score > bestScore || (score === bestScore && prefix.length < vehicleId.length)) {
      vehicleId = prefix;
      bestScore = score;
    }
  }
  if (!vehicleId) {
    vehicleId = outputs[0]
      .replace(/_(body|turret|gun|mount|mg|track|hull)$/i, '')
      .replace(/_+$/g, '');
  }
  const folder = vehicleId.startsWith('cn_') ? vehicleId : `cn_${vehicleId}`;
  const desert = /desert|sand|tan|pak/i.test(camo);
  return {
    id: folder,
    folder,
    blkName: `${folder}.blk`,
    auto: true,
    shared: {
      name: camo,
      from: /^us_camo_/i.test(camo) ? 'us_camo_olive*' : 'ussr_camo_green*',
      color: desert ? [112, 102, 79] : [73, 76, 47],
      size: 512,
    },
    materials: outputs.map((output) => ({
      source: `${output}_c_${camo}`,
      output,
      from: `${output}_c*`,
      entries: byOutput.get(output),
    })),
  };
}

function findTankTemplateProfile(tankTextures) {
  const text = tankTextures
    .map((entry) => String(entry?.textureName || ''))
    .join(' ');
  const known = TANK_TEMPLATE_PROFILES.find((profile) => profile.match.test(text));
  if (known) return known;
  return buildAutoTankTemplateProfile(tankTextures);
}

export function listTankTemplates() {
  return TANK_TEMPLATE_PROFILES.map((profile) => ({
    id: profile.id,
    label: profile.label || profile.folder,
    folder: profile.folder,
    blkName: profile.blkName,
  }));
}

export function resolveTankTemplateProfile(templateId, tankTextures) {
  if (!templateId || templateId === 'auto') {
    return findTankTemplateProfile(tankTextures);
  }
  return (
    TANK_TEMPLATE_PROFILES.find((profile) => profile.id === templateId) || null
  );
}

function buildSharedCamoTexture(profile) {
  const shared = profile.shared;
  const size = Math.max(16, shared.size || 512);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const [r, g, b] = shared.color || [73, 76, 47];
  const image = ctx.createImageData(size, size);
  const data = image.data;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      const noise = ((x * 17 + y * 31 + ((x * y) % 13)) % 9) - 4;
      const edge =
        1 -
        0.08 *
          Math.pow(
            Math.max(Math.abs(x / size - 0.5), Math.abs(y / size - 0.5)) * 2,
            2,
          );
      data[i] = Math.max(0, Math.min(255, Math.round((r + noise) * edge)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round((g + noise) * edge)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round((b + noise) * edge)));
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export async function exportTankSkinPack({
  layerStack,
  baseNameHint,
  tankTextures = [],
  templateProfile = null,
  templateId = 'auto',
  onProgress = () => {},
}) {
  if (!tankTextures.length) {
    throw new Error('当前载具没有可用的原始材质分块，请使用完整模型重新导入');
  }
  const atlas = layerStack?.compositeCanvas;
  if (!atlas) throw new Error('缺少合成贴图');
  const base = normalizeBase(baseNameHint);
  let profile =
    templateProfile ||
    resolveTankTemplateProfile(templateId, tankTextures) ||
    findTankTemplateProfile(tankTextures);
  const explicitProfile = Boolean(
    templateProfile || (templateId && templateId !== 'auto'),
  );
  const plan = new Map();
  if (profile) {
    const looseMatch = (entry, material) => {
      if (typeof material.match === 'function' && material.match(tankTextureBase(entry))) {
        return true;
      }
      const prefix = String(material.from || '')
        .split('*')[0]
        .toLowerCase();
      if (!prefix) return false;
      const names = [
        tankTextureBase(entry),
        String(entry.materialName || '').toLowerCase(),
        String(entry.textureName || '').toLowerCase(),
      ];
      return names.some((name) => {
        if (!name) return false;
        const stem = name.replace(/\.[^.]+$/, '');
        return (
          stem.startsWith(prefix) ||
          prefix.startsWith(stem) ||
          stem.includes(prefix) ||
          prefix.includes(stem)
        );
      });
    };
    for (const material of profile.materials) {
      const entries = tankTextures.filter((entry) => {
        if (
          !entry ||
          !entry.w ||
          !entry.h ||
          !entry.spanU ||
          !entry.spanV ||
          !entry.textureName
        ) {
          return false;
        }
        const base = tankTextureBase(entry);
        return typeof material.match === 'function'
          ? material.match(base) || looseMatch(entry, material)
          : material.match
            ? material.match.test(base) || looseMatch(entry, material)
            : base === material.source || looseMatch(entry, material);
      });
      if (entries.length || explicitProfile) {
        plan.set(material.output, {
          output: material.output,
          from: material.from,
          width: material.width,
          height: material.height,
          entries,
        });
      }
    }
    if (!plan.size) {
      profile = null;
    }
  }
  if (!profile && !plan.size) {
    for (const entry of tankTextures) {
      if (!entry || !entry.w || !entry.h || !entry.spanU || !entry.spanV) continue;
      if (!entry.textureName) continue;
      const name = tankTextureBase(entry);
      if (!name) continue;
      if (!plan.has(name)) {
        plan.set(name, {
          output: name,
          from: `${name}_c*`,
          entries: [],
        });
      }
      plan.get(name).entries.push(entry);
    }
  }
  if (!plan.size) {
    throw new Error('没有找到可导出的载具漫反射材质');
  }
  const folder = profile?.folder || base;
  const blkName = profile?.blkName || `${base}.blk`;
  const textureCount = plan.size + (profile?.shared ? 1 : 0);
  onProgress(4, `整理 ${textureCount} 个载具材质…`);
  const zip = new JSZip();
  const blkEntries = [];
  const sharedEntry = profile?.shared
    ? `replace_tex{\n  from:t="${profile.shared.from}"\n  to:t="${profile.shared.name}.tga"\n}`
    : '';
  if (profile?.shared) {
    if (profile.shared.bytes) {
      zip.file(`${folder}/${profile.shared.name}.tga`, profile.shared.bytes);
    } else {
      const sharedCanvas = buildSharedCamoTexture(profile);
      zip.file(`${folder}/${profile.shared.name}.tga`, canvasToTgaBlob(sharedCanvas));
    }
    if (!profile.sharedLast) blkEntries.push(sharedEntry);
  }
  let index = 0;
  for (const [name, item] of plan) {
    index += 1;
    const entries = item.entries;
    const outputName = item.output;
    const fallbackSize = entries.length
      ? Math.max(...entries.map((entry) => entry.sourceWidth || 2048))
      : 512;
    const fallbackHeight = entries.length
      ? Math.max(...entries.map((entry) => entry.sourceHeight || 2048))
      : 512;
    const atlasSize = Number(layerStack?.compositeCanvas?.width) || 0;
    const width = Math.max(
      1,
      Math.min(8192, Math.round(Math.max(item.width || 0, fallbackSize, atlasSize))),
    );
    const height = Math.max(
      1,
      Math.min(8192, Math.round(Math.max(item.height || 0, fallbackHeight, atlasSize))),
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const color = entries[0]?.color || '808080';
    ctx.fillStyle = `#${String(color).replace(/^#/, '')}`;
    ctx.fillRect(0, 0, width, height);
    for (const entry of entries) {
      const inset = 1;
      const tileX = entry.x + inset;
      const tileY = entry.y + inset;
      const tileW = Math.max(1, entry.w - inset * 2);
      const tileH = Math.max(1, entry.h - inset * 2);
      let minU = entry.minU;
      let minV = entry.minV;
      let spanU = Math.max(1e-6, entry.spanU);
      let spanV = Math.max(1e-6, entry.spanV);
      // Tank UVs are often authored with a -1 V offset (texture flipY) or more
      // than one texture period. Normalise one/an entire period back into the
      // 0..1 texel rectangle before restoring it from the material tile.
      if (spanU >= 0.999) {
        minU = 0;
        spanU = 1;
      } else {
        minU -= Math.floor(minU);
        if (minU + spanU > 1.0001) {
          spanU = Math.max(0.0001, 1 - minU);
        }
      }
      if (spanV >= 0.999) {
        minV = 0;
        spanV = 1;
      } else {
        minV -= Math.floor(minV);
        if (minV + spanV > 1.0001) {
          spanV = Math.max(0.0001, 1 - minV);
        }
      }
      const maxU = minU + spanU;
      const maxV = minV + spanV;
      const destX = minU * width;
      const destW = Math.max(1, (maxU - minU) * width);
      const destY = (1 - maxV) * height;
      const destH = Math.max(1, (maxV - minV) * height);
      // `canvasToTgaBlob` writes the canvas top-down for War Thunder's TGA
      // convention, which is itself vertically inverted when decoded. Draw the
      // tile unflipped so the two inversions cancel and the authored source
      // texture stays upright.
      ctx.drawImage(atlas, tileX, tileY, tileW, tileH, destX, destY, destW, destH);
    }
    zip.file(`${folder}/${outputName}.tga`, canvasToTgaBlob(canvas));
    blkEntries.push(
      `set_tex{\n  from:t="${item.from}"\n  to:t="${outputName}.tga"\n  param:t="camo_skin_tex"\n}`,
    );
    onProgress(
      8 + (index / plan.size) * 60,
      `编码载具贴图 ${index}/${plan.size}：${outputName}.tga`,
    );
  }
  if (profile?.shared && profile.sharedLast) blkEntries.push(sharedEntry);
  const blk = ['name:t="user"', '', blkEntries.join('\n\n'), ''].join('\n');
  const readme = [
    'HANGAR VEHICLE SKIN PACK',
    '',
    `1. 将整个「${folder}」文件夹解压到 War Thunder/UserSkins/。`,
    '2. 进入机库 → 涂装 → 自定义，选择该载具涂装。',
    '3. 本包按原材质拆分多张 32 位 TGA，并附带同名 .blk。',
    '4. 如果游戏内未刷新，退出并重新进入机库。',
    '',
    `Textures: ${textureCount}`,
    `BLK: ${blkName}`,
    '',
  ].join('\n');
  zip.file(`${folder}/${blkName}`, blk);
  if (!profile) zip.file(`${folder}/README.txt`, readme);
  onProgress(78, '打包载具 UserSkins 涂装包…');
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE',
    streamFiles: false,
  });
  onProgress(92, '保存 ZIP…');
  const filename = `${profile ? folder : base}_tank_skin.zip`;
  const result = await saveFile({
    filename,
    blob,
    mime: 'application/zip',
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
  });
  return { ...result, filename };
}

function normalizeBase(name) {
  const safe = String(name || 'warpaint')
    .replace(/_skin$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/^[_ .-]+|[_ .-]+$/g, '')
    .slice(0, 96);
  return safe || 'warpaint';
}

export async function exportTexture(layerStack, baseNameHint) {
  const base = normalizeBase(baseNameHint);
  const blob = await canvasToBlob(layerStack.compositeCanvas);
  const filename = `${base}_skin.png`;
  const result = await saveFile({
    filename,
    blob,
    mime: 'image/png',
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  });
  return { ...result, filename };
}

export async function exportScreenshot(blob, baseNameHint, suffix = 'hangar') {
  const base = normalizeBase(baseNameHint);
  const filename = `${base}_${suffix}.png`;
  const result = await saveFile({
    filename,
    blob,
    mime: 'image/png',
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  });
  return { ...result, filename };
}

function restoreSourceScale(geometry, sourceTransform) {
  if (!sourceTransform?.scale || !Number.isFinite(sourceTransform.scale)) return;
  const inverseScale = 1 / sourceTransform.scale;
  const matrix = new THREE.Matrix4()
    .makeScale(inverseScale, inverseScale, inverseScale);
  const [ox, oy, oz] = sourceTransform.center || [0, 0, 0];
  matrix.setPosition(ox, oy, oz);
  geometry.applyMatrix4(matrix);
}

export async function exportGlb({
  viewer,
  layerStack,
  baseNameHint,
  sourceTransform = null,
  onProgress = () => {},
}) {
  const base = normalizeBase(baseNameHint);
  const filename = `${base}_skin.glb`;
  if (!viewer?.mesh) throw new Error('没有可导出的模型');
  onProgress(12, '准备几何体与 UV…');
  const geometry = viewer.mesh.geometry.clone();
  geometry.userData = {};
  delete geometry.boundsTree;
  restoreSourceScale(geometry, sourceTransform);
  const texture = new THREE.CanvasTexture(layerStack.compositeCanvas);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.name = 'SkinAtlas';
  texture.needsUpdate = true;
  const material = new THREE.MeshStandardMaterial({
    name: 'HangarPaintedSkin',
    map: texture,
    color: 0xffffff,
    roughness: viewer.material.roughness,
    metalness: viewer.material.metalness,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = base;
  const scene = new THREE.Scene();
  scene.name = `${base}_hangar_export`;
  scene.add(mesh);
  const exporter = new GLTFExporter();
  try {
    onProgress(42, '编码 GLB 与嵌入贴图…');
    const result = await exporter.parseAsync(scene, {
      binary: true,
      embedImages: true,
      maxTextureSize: 4096,
      onlyVisible: true,
    });
    onProgress(78, '写入文件…');
    const data = result instanceof ArrayBuffer ? result : new TextEncoder().encode(JSON.stringify(result));
    const saved = await saveFile({
      filename,
      data,
      mime: 'model/gltf-binary',
      filters: [{ name: 'glTF Binary', extensions: ['glb'] }],
    });
    return { ...saved, filename };
  } finally {
    texture.dispose();
    material.dispose();
    geometry.dispose();
  }
}

export async function exportObjZip({
  viewer,
  layerStack,
  baseNameHint,
  sourceTransform = null,
  onProgress = () => {},
}) {
  const base = normalizeBase(baseNameHint);
  const filename = `${base}_textured.zip`;
  if (!viewer?.mesh) throw new Error('没有可导出的模型');
  onProgress(10, '转换 OBJ 坐标…');
  const geometry = viewer.mesh.geometry.clone();
  delete geometry.boundsTree;
  restoreSourceScale(geometry, sourceTransform);
  const uvAttr = geometry.getAttribute('uv');
  if (uvAttr) {
    // Wavefront OBJ convention with MTL maps interprets V upward. Our atlas
    // uses canvas coordinates (V downward), so invert V for the exported OBJ.
    for (let i = 0; i < uvAttr.count; i += 1) {
      uvAttr.setY(i, 1 - uvAttr.getY(i));
    }
    uvAttr.needsUpdate = true;
  }
  const material = new THREE.MeshStandardMaterial({
    name: 'HangarPaintedSkin',
    color: 0xffffff,
    roughness: viewer.material.roughness,
    metalness: viewer.material.metalness,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = base;
  geometry.name = base;
  onProgress(28, '生成 OBJ 几何体…');
  let objText = new OBJExporter().parse(mesh);
  const textureName = `${base}_skin.png`;
  const mtlName = `${base}.mtl`;
  objText = `# HANGAR / WT SKIN STUDIO\n# Generated ${new Date().toISOString()}\nmtllib ${mtlName}\n${objText}`;
  const mtlText = [
    '# HANGAR / WT SKIN STUDIO',
    `newmtl HangarPaintedSkin`,
    'Ka 1.000 1.000 1.000',
    'Kd 1.000 1.000 1.000',
    'Ks 0.080 0.080 0.080',
    'Ns 20.000',
    'd 1.000',
    'illum 2',
    `map_Kd ${textureName}`,
    '',
  ].join('\n');
  onProgress(50, '打包贴图与材质…');
  const textureBlob = await canvasToBlob(layerStack.compositeCanvas);
  const zip = new JSZip();
  zip.file(`${base}.obj`, objText);
  zip.file(mtlName, mtlText);
  zip.file(textureName, textureBlob);
  const zipBlob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    },
    (metadata) => {
      onProgress(55 + metadata.percent * 0.35, '压缩资源包…');
    },
  );
  onProgress(94, '写入文件…');
  const saved = await saveFile({
    filename,
    blob: zipBlob,
    mime: 'application/zip',
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
  });
  geometry.dispose();
  material.dispose();
  return { ...saved, filename };
}

export async function exportPaintBundle({
  format,
  viewer,
  layerStack,
  baseNameHint,
  sourceTransform,
  skinInfo = null,
  onProgress,
}) {
  if (format === 'tankpack') {
    return exportTankSkinPack({
      layerStack,
      baseNameHint,
      tankTextures: skinInfo?.tankTextures || [],
      templateProfile: skinInfo?.tankTemplateProfile || null,
      templateId: skinInfo?.tankTemplateId || 'auto',
      onProgress,
    });
  }
  if (format === 'wtpack') {
    return exportWtSkinPack({
      layerStack,
      baseNameHint,
      texturePrefix: skinInfo?.texturePrefix || '',
      onProgress,
    });
  }
  if (format === 'png') {
    onProgress?.(35, '合成皮肤贴图…');
    const result = await exportTexture(layerStack, baseNameHint);
    onProgress?.(100, '已保存');
    return result;
  }
  if (format === 'tga') {
    onProgress?.(35, '编码 32 位 TGA…');
    const result = await exportTga(layerStack, baseNameHint);
    onProgress?.(100, '已保存');
    return result;
  }
  if (format === 'obj') {
    return exportObjZip({ viewer, layerStack, baseNameHint, sourceTransform, onProgress });
  }
  return exportGlb({ viewer, layerStack, baseNameHint, sourceTransform, onProgress });
}

export function buildSuggestedFilename(name) {
  return normalizeBase(name);
}
