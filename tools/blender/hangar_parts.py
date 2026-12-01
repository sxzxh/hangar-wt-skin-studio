bl_info = {
    "name": "HANGAR Part Outliner",
    "author": "HANGAR",
    "version": (1, 0, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar > HANGAR",
    "description": "Blender-native part list with type filter, selection and visibility",
    "category": "Object",
}

import bpy

CATEGORIES = [
    ("all", "全部类型"),
    ("hull", "车体/机身"),
    ("turret", "炮塔"),
    ("gun", "火炮"),
    ("mg", "机枪/近防"),
    ("track", "履带"),
    ("wheel", "轮组"),
    ("suspension", "悬挂"),
    ("armor", "装甲/裙甲"),
    ("era", "反应装甲"),
    ("storage", "储物/箱体"),
    ("optic", "观瞄/雷达"),
    ("antenna", "天线"),
    ("wing", "翼面"),
    ("tail", "尾翼"),
    ("cockpit", "座舱"),
    ("engine", "动力/排气"),
    ("propeller", "螺旋桨/旋翼"),
    ("gear", "起落架"),
    ("weapon", "武器/挂架"),
    ("utility", "附件"),
    ("other", "其他"),
]

RULES = [
    ("cockpit", ("cockpit", "canopy", "座舱")),
    ("mg", ("machinegun", "machine_gun", "mg", "coaxial", "ciws", "机枪")),
    ("gun", ("gun", "cannon", "barrel", "mantlet", "breech", "muzzle", "炮管", "火炮")),
    ("turret", ("turret", "cupola", "basket", "炮塔")),
    ("era", ("era_", "reactive", "kontakt", "relikt", "反应装甲")),
    ("suspension", ("suspension", "torsion", "spring", "damper", "shock", "bogie", "悬挂")),
    ("wheel", ("wheel", "roadwheel", "sprocket", "idler", "roller", "tire", "tyre", "轮组")),
    ("track", ("track", "履带")),
    ("propeller", ("propeller", "rotor", "blade", "螺旋桨", "旋翼")),
    ("gear", ("landing_gear", "undercarriage", "gear_strut", "起落架")),
    ("wing", ("wing", "aileron", "flap", "elevator", "slat", "spoiler", "机翼")),
    ("tail", ("tail", "fin", "rudder", "stabilizer", "尾翼")),
    ("engine", ("engine", "nozzle", "exhaust", "intake", "turbine", "发动机", "排气")),
    ("optic", ("optic", "sight", "scope", "thermal", "camera", "radar", "rwr", "laser", "观瞄", "雷达")),
    ("antenna", ("antenna", "aerial", "mast", "whip", "天线")),
    ("storage", ("storage", "box", "crate", "container", "locker", "basket", "bag", "储物")),
    ("weapon", ("missile", "pylon", "bomb", "rocket", "launcher", "导弹", "挂架", "火箭")),
    ("armor", ("armor", "armour", "skirt", "fender", "shield", "spaced", "装甲", "裙甲")),
    ("utility", ("decor", "detail", "glass", "mirror", "hatch", "door", "light", "lamp", "antenna", "附件", "装饰")),
    ("hull", ("hull", "body", "fuselage", "chassis", "frame", "@root", "车体", "机身")),
]


def classify(name):
    value = name.lower().replace("bone_", "")
    for category, words in RULES:
        for word in words:
            if word in value:
                return category
    return "other"


def category_label(category):
    for key, label in CATEGORIES:
        if key == category:
            return label
    return "其他"


def mesh_objects(context):
    return [
        obj
        for obj in context.scene.objects
        if obj.type == "MESH" and not obj.hide_viewport
    ]


def visible_objects(context):
    category = context.scene.hangar_part_category
    search = context.scene.hangar_part_search.strip().lower()
    result = []
    for obj in mesh_objects(context):
        name = obj.name.lower()
        if search and search not in name:
            continue
        if category != "all" and classify(obj.name) != category:
            continue
        result.append(obj)
    return result


class HANGAR_OT_select_part(bpy.types.Operator):
    bl_idname = "hangar.select_part"
    bl_label = "选择部件"
    bl_options = {"REGISTER", "UNDO"}

    name: bpy.props.StringProperty()

    def execute(self, context):
        obj = context.scene.objects.get(self.name)
        if not obj:
            return {"CANCELLED"}
        if not obj.select_get():
            obj.select_set(True)
            context.view_layer.objects.active = obj
        else:
            obj.select_set(False)
        return {"FINISHED"}


class HANGAR_OT_toggle_part(bpy.types.Operator):
    bl_idname = "hangar.toggle_part"
    bl_label = "显示/隐藏部件"
    bl_options = {"REGISTER", "UNDO"}

    name: bpy.props.StringProperty()

    def execute(self, context):
        obj = context.scene.objects.get(self.name)
        if not obj:
            return {"CANCELLED"}
        obj.hide_set(not obj.hide_get())
        return {"FINISHED"}


class HANGAR_OT_isolate_part(bpy.types.Operator):
    bl_idname = "hangar.isolate_part"
    bl_label = "仅显示选中部件"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        selected = [obj for obj in context.selected_objects if obj.type == "MESH"]
        if not selected:
            self.report({"INFO"}, "先选择部件")
            return {"CANCELLED"}
        for obj in mesh_objects(context):
            obj.hide_set(obj not in selected)
        return {"FINISHED"}


class HANGAR_OT_show_all(bpy.types.Operator):
    bl_idname = "hangar.show_all"
    bl_label = "显示全部"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        for obj in context.scene.objects:
            if obj.type == "MESH":
                obj.hide_set(False)
        return {"FINISHED"}


class HANGAR_OT_select_group(bpy.types.Operator):
    bl_idname = "hangar.select_group"
    bl_label = "选择整组"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        for obj in visible_objects(context):
            obj.select_set(True)
        return {"FINISHED"}


class VIEW3D_PT_hangar_parts(bpy.types.Panel):
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "HANGAR"
    bl_label = "HANGAR 部件筛选"

    def draw(self, context):
        layout = self.layout
        row = layout.row(align=True)
        row.prop(context.scene, "hangar_part_search", text="", icon="VIEWZOOM")
        row.prop(context.scene, "hangar_part_category", text="")
        objects = visible_objects(context)
        layout.label(text=f"{len(objects)} 个对象")
        row = layout.row(align=True)
        row.operator("hangar.select_group", text="选择整组")
        row.operator("hangar.isolate_part", text="仅显示所选")
        row.operator("hangar.show_all", text="显示全部")
        box = layout.box()
        for obj in objects[:200]:
            row = box.row(align=True)
            select = row.operator(
                "hangar.select_part",
                text=obj.name,
                emboss=False,
                icon="CHECKBOX_HLT" if obj.select_get() else "CHECKBOX_DEHLT",
            )
            select.name = obj.name
            toggle = row.operator(
                "hangar.toggle_part",
                text="",
                icon="HIDE_OFF" if not obj.hide_get() else "HIDE_ON",
            )
            toggle.name = obj.name


classes = (
    HANGAR_OT_select_part,
    HANGAR_OT_toggle_part,
    HANGAR_OT_isolate_part,
    HANGAR_OT_show_all,
    HANGAR_OT_select_group,
    VIEW3D_PT_hangar_parts,
)


def register():
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.types.Scene.hangar_part_search = bpy.props.StringProperty(name="搜索部件")
    bpy.types.Scene.hangar_part_category = bpy.props.EnumProperty(
        name="部件类型", items=[(key, label, "") for key, label in CATEGORIES], default="all"
    )


def unregister():
    for cls in reversed(classes):
        bpy.utils.unregister_class(cls)
    del bpy.types.Scene.hangar_part_category
    del bpy.types.Scene.hangar_part_search


if __name__ == "__main__":
    register()
