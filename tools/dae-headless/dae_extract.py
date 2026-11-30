import argparse
import difflib
import json
import os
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


def find_grp(res_root, vehicle):
    grps = [
        path
        for path in res_root.rglob("*.grp")
        if "cockpit" not in path.as_posix().lower()
        and not any(token in path.stem.lower() for token in EXCLUDE)
    ]
    exact = [
        path
        for path in grps
        if path.stem.lower() == vehicle.lower()
        or path.stem.lower() in {
            ("usa_" + vehicle[3:]).lower()
            if vehicle.lower().startswith("us_")
            else "",
            vehicle.split("_", 1)[-1].lower(),
        }
    ]
    if exact:
        return exact[0]
    best = max(grps, key=lambda path: name_affinity(vehicle, path.stem), default=None)
    if best is None:
        raise RuntimeError(f"找不到载具 GRP：{vehicle}（本机未安装该载具模型资源）")
    score = name_affinity(vehicle, best.stem)
    if score < 0.52:
        raise RuntimeError(f"找不到载具 GRP：{vehicle}（本机未安装该载具模型资源）")
    return best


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


def find_dxp(res_root, grp, vehicle, explicit):
    if explicit:
        path = Path(explicit)
        if not path.exists():
            raise RuntimeError(f"找不到 DXP：{path}")
        return [path]
    prefix = grp.stem.split("_", 1)[0].lower()
    candidates = []
    game_root = res_root.parents[2]
    category = grp.parent.name
    hq_dir = game_root / "content.hq" / "hq_tex" / "res" / f"hq_tex_{category}"
    hq_vehicle = hq_dir / f"{grp.stem}.dxp.bin"
    if hq_vehicle.exists():
        candidates.append(hq_vehicle)
    uhq_dir = game_root / "content.hq" / "uhq_vehicles" / "res" / f"uhq_vehicles_{category}"
    uhq_vehicle = uhq_dir / f"{grp.stem}.dxp.bin"
    if uhq_vehicle.exists():
        candidates.append(uhq_vehicle)
    uhq_air = game_root / "content.hq" / "uhq_aircraft" / "res" / f"uhq_aircraft_{grp.stem}.dxp.bin"
    if uhq_air.exists():
        candidates.append(uhq_air)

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


def fix_winding(out_dir):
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
        elif line.startswith("usemtl "):
            current = line.split(None, 1)[1].strip()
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


def strip_problem_materials(out_dir):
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
        if line.startswith("usemtl "):
            name = line.split(None, 1)[1].strip()
            skip_material = name.lower().startswith(banned)
            if skip_material:
                removed.append(name)
                continue
        if skip_material and line.startswith("f "):
            continue
        out_lines.append(line)
    obj_path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    for mtl in out_dir.glob("*.mtl"):
        lines = mtl.read_text(encoding="utf-8", errors="ignore").splitlines()
        out_mtl = []
        skipping = False
        for line in lines:
            if line.startswith("newmtl "):
                name = line.split(None, 1)[1].strip()
                skipping = name.lower().startswith(banned)
            if not skipping:
                out_mtl.append(line)
        mtl.write_text("\n".join(out_mtl) + "\n", encoding="utf-8")
    return sorted(set(removed))


def repair_mtl_textures(out_dir):
    texture_dir = out_dir / "textures"
    if not texture_dir.is_dir():
        return []
    available = {p.name for p in texture_dir.glob("*") if p.is_file()}
    changed = []
    for mtl in out_dir.glob("*.mtl"):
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


def convert_textures(out_dir):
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
    for mtl in out_dir.glob("*.mtl"):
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

    grp_path = find_grp(res_root, vehicle)
    grp = GameResourcePack(str(grp_path))
    model_name = pick_model_name(grp, vehicle)
    dxp_paths = [] if args.no_textures else find_dxp(res_root, grp_path, vehicle, args.dxp)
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
    model.exportObj(str(out_dir), exportTexture=not args.no_textures)
    stripped = strip_problem_materials(out_dir)
    flipped = fix_winding(out_dir)
    textures = [] if args.no_textures else convert_textures(out_dir)
    repaired = [] if args.no_textures else repair_mtl_textures(out_dir)

    obj_files = list(out_dir.glob("*.obj"))
    mtl_files = list(out_dir.glob("*.mtl"))
    print(
        json.dumps(
            {
                "ok": True,
                "vehicle": vehicle,
                "grp": str(grp_path),
                "dxp": [str(p) for p in dxp_paths],
                "model": model_name,
                "lod": max(0, int(args.lod)),
                "obj": str(obj_files[0]) if obj_files else "",
                "mtl": str(mtl_files[0]) if mtl_files else "",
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
