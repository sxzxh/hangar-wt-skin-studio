# 导入测试样例

这些文件只用于验证导入流程，可直接拖入 HANGAR：

| 文件 | 用途 |
| --- | --- |
| `testcube.obj` + `testcube.mtl` + `texture-test.svg` | OBJ + MTL + SVG 外部贴图，单材质，原生 UV 快速路径 |
| `pyramid.stl` | ASCII STL，无 UV，自动 xatlas 展开 |
| `gltf-external/external-cube.gltf` + `.bin` + `.png` | 带外部 BIN 与 PNG 贴图的 GLTF（需同时选中三个文件） |
| `tga-cube.mtl` + `tga-test.tga` | TGA 外部纹理测试；与 `testcube.obj` 一起导入 |
| `歼-16/` | 完整多材质模型：530,273 三角面、20 材质、53 MB OBJ + 45 张贴图。**把整个文件夹拖进窗口**，或将其打成 ZIP 后直接拖入；程序会递归读取。用于验证原生材质分块快速导入。 |

除 `歼-16/` 为用户提供的测试模型外，其余样例均为本仓库自建测试用几何与纹理。`歼-16` 仅用于本地测试，版权归原权利人所有，不会打包进便携版。
