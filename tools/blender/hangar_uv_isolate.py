import bpy, os, re, sys
from pathlib import Path

args = sys.argv[sys.argv.index('--') + 1:]
scene_path, out_glb = args[0], args[1]
bpy.ops.wm.open_mainfile(filepath=scene_path)

left_re = re.compile(r'(^|[#_])l([_#\d]|$)', re.IGNORECASE)
cache = {}
def clone_material(old):
    if old.name in cache:
        return cache[old.name]
    new = old.copy()
    new.name = f"{old.name}_LEFT"
    for node in new.node_tree.nodes:
        if node.type == 'TEX_IMAGE' and node.image:
            img = node.image.copy()
            img.name = f"{node.image.name}_LEFT"
            img.pack()
            node.image = img
    cache[old.name] = new
    return new

changed = 0
for obj in bpy.data.objects:
    if obj.type != 'MESH' or not left_re.search(obj.name):
        continue
    for slot in obj.material_slots:
        if slot.material:
            slot.material = clone_material(slot.material)
            changed += 1

bpy.ops.wm.save_as_mainfile(filepath=scene_path)
bpy.ops.export_scene.gltf(filepath=out_glb, export_format='GLB', use_selection=False, export_apply=True)
print('HANGAR_ISOLATE_OK=' + str(changed))
