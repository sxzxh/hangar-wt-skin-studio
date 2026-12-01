"""Run Blender-native mesh operations on a HANGAR scene.

Usage: blender -b scene.blend --python hangar_scene_model.py -- payload.json
payload: {"op": "triangulate" | "shade_smooth" | "shade_flat" |
          "apply_transform" | "recalc_normals" | "merge_distance" |
          "subdivide", "selectedOnly": false}
"""

import json
import sys

import bpy
import bmesh


OPS = {}


def meshes(selected_only):
    if selected_only:
        return [obj for obj in bpy.context.selected_objects if obj.type == "MESH"]
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]


def op_triangulate(obj, payload):
    modifier = obj.modifiers.new("HANGAR_TRIANGULATE", "TRIANGULATE")
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def op_subdivide(obj, payload):
    modifier = obj.modifiers.new("HANGAR_SUBDIV", "SUBSURF")
    modifier.levels = int(payload.get("levels", 1))
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def op_shade_smooth(obj, payload):
    for polygon in obj.data.polygons:
        polygon.use_smooth = True


def op_shade_flat(obj, payload):
    for polygon in obj.data.polygons:
        polygon.use_smooth = False


def op_recalc_normals(obj, payload):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def op_merge_distance(obj, payload):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(
        bm, verts=bm.verts, dist=float(payload.get("distance", 0.0001))
    )
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def apply_modifier(obj, modifier):
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def op_bevel(obj, payload):
    modifier = obj.modifiers.new("HANGAR_BEVEL", "BEVEL")
    modifier.width = float(payload.get("width", 0.01))
    modifier.segments = int(payload.get("segments", 1))
    apply_modifier(obj, modifier)


def op_solidify(obj, payload):
    modifier = obj.modifiers.new("HANGAR_SOLIDIFY", "SOLIDIFY")
    modifier.thickness = float(payload.get("thickness", 0.01))
    apply_modifier(obj, modifier)


def op_mirror(obj, payload):
    modifier = obj.modifiers.new("HANGAR_MIRROR", "MIRROR")
    modifier.use_axis[0] = True
    apply_modifier(obj, modifier)


def op_decimate(obj, payload):
    modifier = obj.modifiers.new("HANGAR_DECIMATE", "DECIMATE")
    modifier.ratio = float(payload.get("ratio", 0.5))
    apply_modifier(obj, modifier)


def op_apply_transform(obj, payload):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(
        location=True, rotation=True, scale=True, properties=False
    )


OPS.update(
    {
        "triangulate": op_triangulate,
        "subdivide": op_subdivide,
        "shade_smooth": op_shade_smooth,
        "shade_flat": op_shade_flat,
        "recalc_normals": op_recalc_normals,
        "merge_distance": op_merge_distance,
        "apply_transform": op_apply_transform,
        "bevel": op_bevel,
        "solidify": op_solidify,
        "mirror": op_mirror,
        "decimate": op_decimate,
    }
)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    with open(argv[0], "r", encoding="utf-8-sig") as handle:
        payload = json.load(handle)
    name = payload.get("op", "")
    operation = OPS.get(name)
    if operation is None:
        raise RuntimeError("Unknown modeling operation: " + name)
    targets = meshes(bool(payload.get("selectedOnly")))
    for obj in targets:
        bpy.ops.object.select_all(action="DESELECT")
        operation(obj, payload)
    bpy.ops.wm.save_as_mainfile(filepath=bpy.data.filepath)
    print("HANGAR_MODEL_OK=" + json.dumps({"op": name, "objects": len(targets)}))


if __name__ == "__main__":
    main()
