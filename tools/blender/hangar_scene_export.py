"""Export a HANGAR Blender scene with Blender's own exporters.

Usage: blender -b scene.blend --python hangar_scene_export.py -- out.glb
"""

import sys

import bpy


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    target = argv[0]
    lower = target.lower()
    bpy.ops.object.select_all(action="SELECT")
    if lower.endswith((".glb", ".gltf")):
        bpy.ops.export_scene.gltf(
            filepath=target,
            export_format="GLB" if lower.endswith(".glb") else "GLTF_SEPARATE",
            use_selection=False,
            export_apply=True,
        )
    elif lower.endswith(".obj"):
        bpy.ops.wm.obj_export(filepath=target, export_materials=True)
    elif lower.endswith(".fbx"):
        bpy.ops.export_scene.fbx(filepath=target)
    else:
        raise RuntimeError("Unsupported export format: " + target)
    print("HANGAR_EXPORT_OK=" + target)


if __name__ == "__main__":
    main()
