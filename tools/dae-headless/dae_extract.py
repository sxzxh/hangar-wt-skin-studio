import argparse
import json
import os
import sys
import traceback
from pathlib import Path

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
    raise SystemExit("找不到 content/base/res/riDesc.bin")


def find_grp(res_root, vehicle):
    exact = list(res_root.rglob(f"{vehicle}.grp"))
    if exact:
        return exact[0]
    aliases = [vehicle]
    if "_" in vehicle:
        aliases.append(vehicle.split("_", 1)[1])
    if vehicle.startswith("us_"):
        aliases.append("usa_" + vehicle[3:])
    for alias in aliases:
        matches = list(res_root.rglob(f"{alias}.grp"))
        if matches:
            return matches[0]
    suffix = vehicle.split("_", 1)[-1].lower()
    for grp in res_root.rglob("*.grp"):
        if grp.stem.lower().endswith(suffix):
            return grp
    raise SystemExit(f"找不到载具 GRP：{vehicle}")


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
    for name in names:
        if not any(token in name.lower() for token in EXCLUDE):
            return name
    raise SystemExit("GRP 中没有可用模型")


def find_dxp(res_root, grp, vehicle, explicit):
    if explicit:
        path = Path(explicit)
        if not path.exists():
            raise SystemExit(f"找不到 DXP：{path}")
        return [path]
    prefix = grp.stem.split("_", 1)[0].lower()
    candidates = []
    for child in res_root.rglob("*.dxp.bin"):
        name = child.name.lower()
        if name.startswith(prefix) and any(
            token in name for token in ("gm_bq", "_bq", "units", "air")
        ):
            candidates.append(child)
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
            if "gm_bq" in p.name.lower()
            else 1
            if "phys_tracks" in p.name.lower()
            else 2,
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
    model = resource.getModel(0)
    model.exportObj(str(out_dir), exportTexture=not args.no_textures)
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
                "obj": str(obj_files[0]) if obj_files else "",
                "mtl": str(mtl_files[0]) if mtl_files else "",
                "textures": textures,
                "windingFlipped": flipped,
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
