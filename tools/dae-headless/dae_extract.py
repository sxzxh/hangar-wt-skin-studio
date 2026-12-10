import argparse
import difflib
import json
import os
import struct
import sys
import traceback
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src" / "dae"
sys.path.insert(0, str(SRC))

from parse.gameres import GameResDesc, GameResourcePack  # noqa: E402
from parse.material import DDSxTexturePack2  # noqa: E402
from util.assetcacher import AssetCacher  # noqa: E402
from PIL import Image  # noqa: E402

EXCLUDE = (
    "_dmg",
    "_expl",
    "_xray",
    "_collision",
    "_skeleton",
    "_fastphys",
    "_anim",
    "_animtree",
    "_char",
)


def find_res_root(game):
    candidates = [
        game / "content" / "base" / "res",
        game / "content" / "res",
        game,
    ]
    for candidate in candidates:
        if (candidate / "riDesc.bin").exists():
            return candidate
    raise RuntimeError("找不到 content/base/res/riDesc.bin")


def normalize_vehicle_name(value):
    text = str(value or "").lower().replace("template_", "")
    tokens = [token for token in text.replace("-", "_").split("_") if token]
    if tokens and tokens[0] == "us":
        tokens[0] = "usa"
    generic = {"tank", "aircraft", "plane", "ship", "destroyer", "cruiser", "battleship"}
    return [token for token in tokens if token not in generic]


def name_affinity(left, right):
    a = normalize_vehicle_name(left)
    b = normalize_vehicle_name(right)
    if not a or not b:
        return 0.0
    suffix = 0
    for x, y in zip(reversed(a), reversed(b)):
        if x != y:
            break
        suffix += len(x)
    joined_a = "".join(a)
    joined_b = "".join(b)
    ratio = difflib.SequenceMatcher(None, joined_a, joined_b).ratio()
    if suffix >= 4:
        return 0.8 + min(0.19, suffix / max(len(joined_a), len(joined_b), 1) * 0.19)
    if min(len(joined_a), len(joined_b)) >= 4 and (
        joined_a in joined_b or joined_b in joined_a
    ):
        return 0.7 + ratio * 0.2
    return 0.0


def list_grps(res_root):
    grps = [
        path
        for path in res_root.rglob("*.grp")
        if "cockpit" not in path.as_posix().lower()
        and not any(token in path.stem.lower() for token in EXCLUDE)
    ]
    return sorted(grps, key=lambda path: str(path).lower())


def read_grp_names(grp_path):
    """只读取 GRP 的名字表，用于在不加载整包的情况下查找包内节点名。"""
    try:
        with open(grp_path, "rb") as handle:
            header = handle.read(0x40)
            if len(header) < 0x40:
                return []
            name_map_raw = struct.unpack_from("<I", header, 16)[0]
            count = struct.unpack_from("<I", header, 20)[0]
            name_map_ofs = name_map_raw - 0xC
            blob_len = name_map_ofs - 0x34
            if count > 500000 or blob_len <= 0 or blob_len > 256 * 1024 * 1024:
                return []
            handle.seek(0x40)
            blob = handle.read(blob_len)
            if len(blob) != blob_len:
                return []
            indices = struct.unpack("<%dI" % count, handle.read(count * 4))
            names = []
            for index, offset in enumerate(indices):
                start = offset - 0x40
                if start < 0 or start >= len(blob):
                    return []
                end = (
                    indices[index + 1] - 0x40
                    if index + 1 < len(indices)
                    else len(blob) - 1
                )
                names.append(blob[start:end].decode("utf-8", "replace").rstrip("\x00"))
            return names
    except (OSError, struct.error, ValueError):
        return []


def vehicle_aliases(vehicle):
    base = str(vehicle or "").strip().lower()
    if base.startswith("template_"):
        base = base[len("template_"):]
    candidates = [base]
    if base.startswith("us_"):
        candidates.append("usa_" + base[3:])
    elif base.startswith("usa_"):
        candidates.append("us_" + base[4:])
    aliases = []
    for alias in candidates:
        if alias and alias not in aliases:
            aliases.append(alias)
    return aliases


def resolve_vehicle(res_root, vehicle):
    """定位载具模型：先按 GRP 文件名，再按包内节点名（新版聚合包）。"""
    aliases = vehicle_aliases(vehicle)
    if not aliases:
        raise RuntimeError("载具名为空")
    grps = list_grps(res_root)

    for grp in grps:
        if grp.stem.lower() in aliases:
            return {"grp": grp, "model": None, "source": "文件名", "aliases": aliases}

    for grp in grps:
        stem = grp.stem.lower()
        if any(stem.endswith("_" + alias) for alias in aliases):
            return {"grp": grp, "model": None, "source": "文件名后缀", "aliases": aliases}

    prefix_hit = None
    scanned = 0
    for grp in grps:
        names = read_grp_names(grp)
        if not names:
            continue
        scanned += 1
        lookup = {}
        for name in names:
            lookup.setdefault(name.lower(), name)
        for alias in aliases:
            if alias in lookup:
                return {
                    "grp": grp,
                    "model": lookup[alias],
                    "source": "聚合包节点",
                    "aliases": aliases,
                }
        for name in names:
            low = name.lower()
            if any(token in low for token in EXCLUDE):
                continue
            if any(low.startswith(alias + "_") for alias in aliases):
                key = (len(name), str(grp).lower(), name)
                if prefix_hit is None or key < prefix_hit[0]:
                    prefix_hit = (key, grp, name)
    if prefix_hit is not None:
        return {
            "grp": prefix_hit[1],
            "model": prefix_hit[2],
            "source": "聚合包前缀",
            "aliases": aliases,
        }

    best = max(grps, key=lambda path: name_affinity(vehicle, path.stem), default=None)
    if best is not None and name_affinity(vehicle, best.stem) >= 0.52:
        return {"grp": best, "model": None, "source": "文件名近似", "aliases": aliases}

    raise RuntimeError(
        f"找不到载具 GRP：{vehicle}（已扫描 {len(grps)} 个 GRP、{scanned} 个名字表，"
        "文件与包内节点都没有匹配项；请确认本机已安装该载具模型资源）"
    )


def pick_model_name(grp, vehicle):
    names = [
        grp.getRealResEntry(i).getName()
        for i in range(grp.getRealResEntryCnt())
    ]
    aliases = [vehicle]
    if "_" in vehicle:
        aliases.append(vehicle.split("_", 1)[1])
    for alias in aliases:
        for name in names:
            if name == alias:
                return name
        for name in names:
            if name.startswith(alias + "_") and not any(
                token in name.lower() for token in EXCLUDE
            ):
                return name
    candidates = [
        name for name in names
        if not any(token in name.lower() for token in EXCLUDE)
    ]
    if candidates:
        return max(candidates, key=lambda name: name_affinity(vehicle, name))
    raise RuntimeError("GRP 中没有可用模型")


def find_dxp(res_root, grp, vehicle, explicit, model=None):
    if explicit:
        path = Path(explicit)
        if not path.exists():
            raise RuntimeError(f"找不到 DXP：{path}")
        return [path]
    prefix = grp.stem.split("_", 1)[0].lower()
    names = []
    for name in (model, vehicle, grp.stem):
        if name and name not in names:
            names.append(name)
    candidates = []
    game_root = res_root.parents[2]
    category = grp.parent.name
    hq_dir = game_root / "content.hq" / "hq_tex" / "res" / f"hq_tex_{category}"
    uhq_dir = game_root / "content.hq" / "uhq_vehicles" / "res" / f"uhq_vehicles_{category}"
    uhq_air_dir = game_root / "content.hq" / "uhq_aircraft" / "res"
    for name in names:
        for candidate in (
            hq_dir / f"{name}.dxp.bin",
            uhq_dir / f"{name}.dxp.bin",
            uhq_air_dir / f"uhq_aircraft_{name}.dxp.bin",
        ):
            if candidate.exists():
                candidates.append(candidate)

    if category == "tanks":
        candidates.extend(grp.parent.glob("*_gm_bq.dxp.bin"))
    else:
        local_packs = [
            child
            for child in grp.parent.glob("*.dxp.bin")
            if child.name.lower().startswith(prefix)
            and any(
                token in child.name.lower()
                for token in ("_bq", "units", "air", "ship")
            )
        ]
        candidates.extend(local_packs)
        if not local_packs:
            candidates.extend(grp.parent.glob("*.dxp.bin"))
    track = grp.parent / "phys_tracks.dxp.bin"
    if track.exists():
        candidates.append(track)
    if not candidates:
        candidates = [p for p in grp.parent.glob("*.dxp.bin")]
    unique = {str(p): p for p in candidates}
    ordered = sorted(
        unique.values(),
        key=lambda p: (
            0
            if "uhq_" in p.name.lower()
            else 1
            if "hq_tex_" in p.name.lower()
            else 2
            if "gm_bq" in p.name.lower()
            else 3
            if "phys_tracks" in p.name.lower()
            else 4,
            len(p.name),
        ),
    )
    return ordered


def fix_winding(out_dir, obj_path=None):
    if obj_path is None:
        obj_paths = list(out_dir.glob("*.obj"))
        if not obj_paths:
            return []
        obj_path = obj_paths[0]
    lines = obj_path.read_text(encoding="utf-8", errors="ignore").splitlines()
    vertices = []
    faces = []
    current = ""
    group_volumes = {}
    for line in lines:
        if line.startswith("v "):
            vertices.append(tuple(float(x) for x in line.split()[1:4]))
        elif line.startswith("usemtl"):
            parts = line.split(None, 1)
            current = parts[1].strip() if len(parts) > 1 else ""
        elif line.startswith("f "):
            tokens = line.split()[1:]
            faces.append([current, tokens])
            if len(tokens) >= 3:
                try:
                    ids = []
                    for token in tokens[:3]:
                        idx = int(token.split("/")[0])
                        ids.append(idx - 1 if idx > 0 else len(vertices) + idx)
                    a, b, c = (vertices[i] for i in ids)
                    volume = (
                        a[0] * (b[1] * c[2] - b[2] * c[1])
                        - a[1] * (b[0] * c[2] - b[2] * c[0])
                        + a[2] * (b[0] * c[1] - b[1] * c[0])
                    ) / 6.0
                    group_volumes[current] = group_volumes.get(current, 0.0) + volume
                except (ValueError, IndexError):
                    pass
    flipped = {name for name, volume in group_volumes.items() if volume < -0.8}
    if not flipped:
        return []
    face_map = {id(face): face for face in faces}
    output = []
    cursor = 0
    for line in lines:
        if not line.startswith("f "):
            output.append(line)
            continue
        face = faces[cursor]
        cursor += 1
        if face[0] in flipped:
            output.append("f " + " ".join(reversed(face[1])))
        else:
            output.append(line)
    obj_path.write_text("\n".join(output) + "\n", encoding="utf-8")
    return sorted(flipped)


def strip_problem_materials(out_dir, obj_path=None):
    if obj_path is None:
        obj_paths = list(out_dir.glob("*.obj"))
        if not obj_paths:
            return []
        obj_path = obj_paths[0]
    banned = (
        "net_f",
        "net_c",
        "net_l",
        "net_round",
        "camo_net",
        "netting",
        "impostor",
        "billboard",
        "shadow",
    )
    removed = []
    out_lines = []
    skip_material = False
    for line in obj_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.startswith("usemtl"):
            parts = line.split(None, 1)
            name = parts[1].strip() if len(parts) > 1 else ""
            skip_material = name.lower().startswith(banned)
            if skip_material:
                removed.append(name)
                continue
        if skip_material and line.startswith("f "):
            continue
        out_lines.append(line)
    obj_path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    mtl_files = (
        [obj_path.with_suffix(".mtl")]
        if obj_path.with_suffix(".mtl").exists()
        else list(out_dir.glob("*.mtl"))
    )
    for mtl in mtl_files:
        lines = mtl.read_text(encoding="utf-8", errors="ignore").splitlines()
        out_mtl = []
        skipping = False
        for line in lines:
            if line.startswith("newmtl"):
                parts = line.split(None, 1)
                name = parts[1].strip() if len(parts) > 1 else ""
                skipping = name.lower().startswith(banned)
            if not skipping:
                out_mtl.append(line)
        mtl.write_text("\n".join(out_mtl) + "\n", encoding="utf-8")
    return sorted(set(removed))


def repair_mtl_textures(out_dir, mtl_files=None):
    texture_dir = out_dir / "textures"
    if not texture_dir.is_dir():
        return []
    available = {p.name for p in texture_dir.glob("*") if p.is_file()}
    changed = []
    for mtl in (mtl_files or out_dir.glob("*.mtl")):
        text = mtl.read_text(encoding="utf-8", errors="ignore")
        lines = []
        for line in text.splitlines():
            stripped = line.strip()
            if not stripped.startswith("map_"):
                lines.append(line)
                continue
            parts = stripped.split(None, 1)
            if len(parts) != 2:
                lines.append(line)
                continue
            ref = parts[1].replace("\\", "/").split("/")[-1]
            if ref in available:
                lines.append(line)
                continue
            stem, ext = Path(ref).stem, Path(ref).suffix
            candidates = []
            for name in available:
                if Path(name).suffix.lower() != ext.lower():
                    continue
                other = Path(name).stem
                if stem.endswith("_track_c") and other.endswith("_track_c"):
                    candidates.append(name)
                elif stem.endswith("_track_n") and other.endswith("_track_n"):
                    candidates.append(name)
            if candidates:
                import difflib
                replacement = difflib.get_close_matches(
                    stem, [Path(name).stem for name in candidates], n=1
                )
                replacement = (
                    f"{replacement[0]}{ext}" if replacement else sorted(candidates)[0]
                )
                lines.append(line.replace(ref, replacement))
                changed.append(f"{ref} -> {replacement}")
            else:
                lines.append(line)
        mtl.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return changed


def convert_textures(out_dir, mtl_files=None):
    texture_dir = out_dir / "textures"
    converted = []
    if texture_dir.is_dir():
        for dds in texture_dir.glob("*.dds"):
            png = dds.with_suffix(".png")
            try:
                Image.open(dds).save(png)
                dds.unlink()
                converted.append(png.name)
            except Exception:
                pass
    for mtl in (mtl_files or out_dir.glob("*.mtl")):
        text = mtl.read_text(encoding="utf-8", errors="ignore")
        mtl.write_text(
            text.replace(".dds", ".png"),
            encoding="utf-8",
        )
    return converted


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--game", required=True)
    parser.add_argument("--vehicle", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--grp", default="")
    parser.add_argument("--dxp", default="")
    parser.add_argument("--no-textures", action="store_true")
    parser.add_argument("--lod", type=int, default=0)
    args = parser.parse_args()

    game = Path(args.game)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    res_root = find_res_root(game)
    vehicle = args.vehicle.strip()

    for desc_name in ("riDesc.bin", "dynModelDesc.bin"):
        desc_path = res_root / desc_name
        if desc_path.exists():
            desc = GameResDesc(str(desc_path))
            desc.loadDataBlock()
            AssetCacher.appendGameResDesc(desc)

    if args.grp:
        grp_path = Path(args.grp)
        if not grp_path.is_absolute():
            grp_path = res_root / grp_path
        if not grp_path.exists():
            raise RuntimeError(f"找不到 GRP：{grp_path}")
        resolved = {"model": None, "source": "显式指定"}
    else:
        resolved = resolve_vehicle(res_root, vehicle)
        grp_path = resolved["grp"]
    grp = GameResourcePack(str(grp_path))
    model_name = resolved.get("model") or pick_model_name(grp, vehicle)
    dxp_paths = (
        []
        if args.no_textures
        else find_dxp(res_root, grp_path, vehicle, args.dxp, model_name)
    )
    for dxp_path in dxp_paths:
        dxp = DDSxTexturePack2(str(dxp_path))
        for texture in dxp.getPackedFiles():
            AssetCacher.cacheAsset(texture)

    resource = grp.getResourceByName(model_name)
    resource.computeData()
    for skeleton_name in (f"{model_name}_skeleton", f"{vehicle}_skeleton"):
        try:
            skeleton = grp.getResourceByName(skeleton_name)
            if hasattr(resource, "setGeomNodeTree"):
                resource.setGeomNodeTree(skeleton)
                break
        except Exception:
            continue
    model = resource.getModel(max(0, int(args.lod)))
    before_objs = set(out_dir.glob("*.obj"))
    model.exportObj(str(out_dir), exportTexture=not args.no_textures)
    exported = sorted(set(out_dir.glob("*.obj")) - before_objs)
    if not exported:
        exported = sorted(out_dir.glob(f"*_{max(0, int(args.lod))}.obj"))
    if not exported:
        exported = sorted(out_dir.glob("*.obj"))
    if not exported:
        raise RuntimeError("模型导出失败：没有生成 OBJ")
    obj_path = exported[-1]
    mtl_path = obj_path.with_suffix(".mtl")
    mtl_files = [mtl_path] if mtl_path.exists() else list(out_dir.glob("*.mtl"))
    stripped = strip_problem_materials(out_dir, obj_path)
    flipped = fix_winding(out_dir, obj_path)
    textures = [] if args.no_textures else convert_textures(out_dir, mtl_files)
    repaired = [] if args.no_textures else repair_mtl_textures(out_dir, mtl_files)

    print(
        json.dumps(
            {
                "ok": True,
                "vehicle": vehicle,
                "grp": str(grp_path),
                "grpSource": resolved.get("source", ""),
                "dxp": [str(p) for p in dxp_paths],
                "model": model_name,
                "lod": max(0, int(args.lod)),
                "obj": str(obj_path),
                "mtl": str(mtl_path) if mtl_path.exists() else "",
                "textures": textures,
                "windingFlipped": flipped,
                "strippedMaterials": stripped,
                "textureAliases": repaired,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(
            json.dumps(
                {"ok": False, "error": str(error), "trace": traceback.format_exc()},
                ensure_ascii=False,
            )
        )
        sys.exit(1)
