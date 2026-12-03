import bpy, sys
from pathlib import Path
args=sys.argv[sys.argv.index('--')+1:]
scene_path,out_glb=args[0],args[1]
bpy.ops.wm.open_mainfile(filepath=scene_path)
count=0
for obj in list(bpy.data.objects):
    if obj.type!='MESH': continue
    bpy.context.view_layer.objects.active=obj
    obj.select_set(True)
    if not obj.data.uv_layers:
        obj.data.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.02)
    bpy.ops.object.mode_set(mode='OBJECT')
    for slot in obj.material_slots:
        old=slot.material
        if not old: continue
        new=old.copy(); new.name=f"ISO_{obj.name}"[:60]
        for node in new.node_tree.nodes:
            if node.type=='TEX_IMAGE' and node.image:
                img=node.image.copy(); img.name=f"{node.image.name}_{count}"; img.pack(); node.image=img
        slot.material=new; count+=1
    obj.select_set(False)
bpy.ops.wm.save_as_mainfile(filepath=scene_path)
bpy.ops.export_scene.gltf(filepath=out_glb,export_format='GLB',use_selection=False,export_apply=True)
print('HANGAR_UVREBUILD_OK='+str(count))
