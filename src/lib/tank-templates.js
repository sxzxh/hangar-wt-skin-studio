const TGA_EXT = /\.tga$/i;

function basename(path) {
  return String(path || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop();
}

function textField(block, name) {
  const match = block.match(
    new RegExp(`${name}\\s*:\\s*t\\s*=\\s*"([^"]+)"`, 'i'),
  );
  return match ? match[1].trim() : '';
}

function parseBlocks(text, type) {
  const blocks = [];
  const pattern = new RegExp(`${type}\\s*\\{([^}]*)\\}`, 'gi');
  let match;
  while ((match = pattern.exec(text))) {
    blocks.push({ index: match.index, body: match[1] });
  }
  return blocks;
}

function tgaSize(buffer) {
  if (!buffer || buffer.byteLength < 18) return null;
  const view = new DataView(buffer);
  const width = view.getUint16(12, true);
  const height = view.getUint16(14, true);
  if (!width || !height || width > 8192 || height > 8192) return null;
  return { width, height };
}

/**
 * Read a War Thunder `template_<vehicle>` folder selected by the user.
 * The .blk is the source of truth for output names / from patterns; TGA
 * headers provide the expected texture dimensions and the shared camouflage
 * texture is copied through unchanged.
 */
export async function parseTankTemplateFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) throw new Error('没有选择模板文件');
  const blkFile = files.find((file) => /\.blk$/i.test(file.name));
  if (!blkFile) throw new Error('模板文件夹里没有 .blk 文件');
  const blkText = await blkFile.text();
  const tgaFiles = new Map();
  for (const file of files) {
    if (!TGA_EXT.test(file.name)) continue;
    tgaFiles.set(basename(file.name).toLowerCase(), file);
  }
  const setBlocks = parseBlocks(blkText, 'set_tex');
  const replaceBlocks = parseBlocks(blkText, 'replace_tex');
  const materials = [];
  const used = new Set();
  for (const block of setBlocks) {
    const from = textField(block.body, 'from');
    const to = basename(textField(block.body, 'to'));
    if (!from || !to) continue;
    const output = to.replace(TGA_EXT, '');
    if (!output || used.has(output.toLowerCase())) continue;
    used.add(output.toLowerCase());
    const file = tgaFiles.get(to.toLowerCase());
    const size = file ? tgaSize(await file.arrayBuffer()) : null;
    const prefix = from.split('*')[0].toLowerCase();
    materials.push({
      from,
      output,
      width: size?.width,
      height: size?.height,
      match: (base) => String(base || '').toLowerCase().startsWith(prefix),
    });
  }
  let shared = null;
  for (const block of replaceBlocks) {
    const from = textField(block.body, 'from');
    const to = basename(textField(block.body, 'to'));
    if (!from || !to) continue;
    const file = tgaFiles.get(to.toLowerCase());
    let bytes = null;
    if (file) bytes = new Uint8Array(await file.arrayBuffer());
    shared = {
      name: to.replace(TGA_EXT, ''),
      from,
      bytes,
      size: bytes ? tgaSize(bytes.buffer)?.width : undefined,
    };
    break;
  }
  // Some official templates only carry replace_tex (camo swap) and no
  // set_tex. Derive usable material outputs from the TGA files themselves so
  // the folder can still identify the vehicle and drive a pack export.
  const sharedOutput = shared?.name?.toLowerCase() || '';
  for (const [name, file] of tgaFiles) {
    const output = name.replace(TGA_EXT, '');
    if (!output || used.has(output) || output === sharedOutput) continue;
    used.add(output);
    const size = tgaSize(await file.arrayBuffer());
    const prefix = output.toLowerCase();
    materials.push({
      from: `${output}_c*`,
      output,
      width: size?.width,
      height: size?.height,
      match: (base) => String(base || '').toLowerCase().startsWith(prefix),
    });
  }
  const firstSet = setBlocks[0]?.index ?? 0;
  const lastSet = setBlocks[setBlocks.length - 1]?.index ?? 0;
  const replaceIndex = replaceBlocks[0]?.index ?? -1;
  const blkName = basename(blkFile.name);
  const folder = blkName
    .replace(/\.blk$/i, '')
    .replace(/^template_/i, '')
    .replace(/[\\/:*?"<>|\s]+/g, '_');
  return {
    custom: true,
    id: 'custom',
    label: `官方范本 · ${folder}`,
    folder,
    blkName,
    shared,
    sharedLast: replaceIndex > lastSet,
    materials,
    sourceName: blkName,
    setCount: materials.length,
  };
}
