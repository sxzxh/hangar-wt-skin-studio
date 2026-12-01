"""Read Blender scene state back into HANGAR.

Usage: blender -b scene.blend --python hangar_scene_pull.py
Prints HANGAR_PULL_JSON with objects, visibility, selection and root transform.
"""

import json
import math

import bpy

root = bpy.data.objects.get("HANGAR_ROOT")
objects = []
for obj in bpy.context.scene.objects:
    if obj.type != "MESH":
        continue
    objects.append(
        {
            "name": obj.name,
            "collection": obj.users_collection[0].name
            if obj.users_collection
            else "Collection",
            "parent": obj.parent.name if obj.parent else None,
            "vertices": len(obj.data.vertices),
            "polygons": len(obj.data.polygons),
            "hidden": bool(obj.hide_viewport or obj.hide_get()),
            "selected": bool(obj.select_get()),
        }
    )

payload = {
    "objects": objects,
    "root": {
        "location": list(root.location) if root else [0, 0, 0],
        "rotation": [math.degrees(value) for value in root.rotation_euler]
        if root
        else [0, 0, 0],
        "scale": list(root.scale) if root else [1, 1, 1],
    },
}
print("HANGAR_PULL_JSON=" + json.dumps(payload, ensure_ascii=False))
