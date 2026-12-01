"""HANGAR Blender scene kernel.

Usage: blender -b --factory-startup --python hangar_scene.py -- input output.glb
Imports a model with Blender's native importers, then exports a GLB that keeps
Blender's object names and hierarchy for HANGAR.
"""

import json
import os
import sys

import bpy


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for datablocks in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.images,
        bpy.data.collections,
    ):
        for block in list(datablocks):
            if block.users == 0:
                datablocks.remove(block)


def import_model(path):
    lower = path.lower()
    if lower.endswith(".obj"):
        bpy.ops.wm.obj_import(
            filepath=path,
            use_split_objects=True,
            use_split_groups=True,
        )
    elif lower.endswith((".glb", ".gltf")):
        bpy.ops.import_scene.gltf(filepath=path)
    elif lower.endswith(".stl"):
        bpy.ops.wm.stl_import(filepath=path)
    elif lower.endswith(".fbx"):
        bpy.ops.import_scene.fbx(filepath=path)
    else:
        raise RuntimeError("Unsupported model format: " + path)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    source, target = argv[0], argv[1]
    blend_target = argv[2] if len(argv) > 2 else ""
    clear_scene()
    import_model(source)
    objects = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        objects.append(
            {
                "name": obj.name,
                "parent": obj.parent.name if obj.parent else None,
                "collection": obj.users_collection[0].name
                if obj.users_collection
                else "",
                "vertices": len(obj.data.vertices),
                "polygons": len(obj.data.polygons),
                "materials": [slot.material.name for slot in obj.material_slots if slot.material],
            }
        )
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=target,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
    )
    if blend_target:
        bpy.ops.wm.save_as_mainfile(filepath=blend_target)
    print("HANGAR_SCENE_JSON=" + json.dumps({"objects": objects}, ensure_ascii=False))


if __name__ == "__main__":
    main()
