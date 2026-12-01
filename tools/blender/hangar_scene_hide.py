"""Apply HANGAR part visibility to a saved Blender scene.

Usage: blender -b scene.blend --python hangar_scene_hide.py -- payload.json
payload: {"hidden": ["Object A", ...]}
"""

import json
import sys

import bpy


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    with open(argv[0], "r", encoding="utf-8-sig") as handle:
        payload = json.load(handle)
    hidden = set(payload.get("hidden") or [])
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        visible = obj.name not in hidden
        obj.hide_viewport = not visible
        obj.hide_render = not visible
        obj.hide_set(not visible)
    bpy.ops.wm.save_as_mainfile(filepath=bpy.data.filepath)
    print("HANGAR_HIDE_OK=" + str(len(hidden)))


if __name__ == "__main__":
    main()
