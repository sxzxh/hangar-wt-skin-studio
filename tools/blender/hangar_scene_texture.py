"""Bind HANGAR's painted texture into every material of a saved Blender scene.

Usage: blender -b scene.blend --python hangar_scene_texture.py -- image.png
"""

import sys

import bpy


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    image_path = argv[0]
    image = bpy.data.images.load(image_path, check_existing=False)
    image.pack()
    for material in bpy.data.materials:
        if not material.use_nodes:
            material.use_nodes = True
        nodes = material.node_tree.nodes
        links = material.node_tree.links
        principled = next(
            (node for node in nodes if node.type == "BSDF_PRINCIPLED"), None
        )
        if principled is None:
            continue
        tex = nodes.get("HANGAR_TEXTURE")
        if tex is None:
            tex = nodes.new("ShaderNodeTexImage")
            tex.name = "HANGAR_TEXTURE"
            tex.label = "HANGAR 涂装"
            tex.location = (principled.location.x - 420, principled.location.y)
        tex.image = image
        for link in list(links):
            if link.to_node == principled and link.to_socket.name == "Base Color":
                links.remove(link)
        links.new(tex.outputs["Color"], principled.inputs["Base Color"])
    bpy.ops.wm.save_as_mainfile(filepath=bpy.data.filepath)
    print("HANGAR_TEXTURE_OK=" + image_path)


if __name__ == "__main__":
    main()
