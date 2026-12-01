"""Apply HANGAR part state to the saved Blender scene.

Usage: blender -b scene.blend --python hangar_scene_ops.py -- payload.json
payload = {
  "hidden": ["Object A"],
  "selected": ["Object B"],
  "transform": {"location":[x,y,z], "rotation":[deg,deg,deg], "scale":[x,y,z]}
}
"""

import json
import math
import sys

import bpy


def ensure_root():
    root = bpy.data.objects.get("HANGAR_ROOT")
    if root is None:
        root = bpy.data.objects.new("HANGAR_ROOT", None)
        bpy.context.scene.collection.objects.link(root)
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.parent is None:
            world = obj.matrix_world.copy()
            obj.parent = root
            obj.matrix_world = world
    return root


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    with open(argv[0], "r", encoding="utf-8-sig") as handle:
        payload = json.load(handle)
    hidden = set(payload.get("hidden") or [])
    selected = set(payload.get("selected") or [])
    transform = payload.get("transform") or {}
    root = ensure_root()
    location = transform.get("location") or [0, 0, 0]
    rotation = transform.get("rotation") or [0, 0, 0]
    scale = transform.get("scale") or [1, 1, 1]
    root.location = location
    root.rotation_euler = [math.radians(value) for value in rotation]
    root.scale = scale
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        visible = obj.name not in hidden
        obj.hide_viewport = not visible
        obj.hide_render = not visible
        obj.hide_set(not visible)
        obj.select_set(obj.name in selected)
    bpy.context.view_layer.update()
    bpy.ops.wm.save_as_mainfile(filepath=bpy.data.filepath)
    print(
        "HANGAR_OPS_OK="
        + json.dumps(
            {"hidden": len(hidden), "selected": len(selected)},
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
