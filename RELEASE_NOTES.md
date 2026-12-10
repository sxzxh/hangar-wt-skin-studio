# HANGAR · 战雷涂装工坊 v1.5.18

发布日期：2026-12-10

修复 [#1](https://github.com/sxzxh/hangar-wt-skin-studio/issues/1)：新版资源把载具模型合并进聚合 GRP 后，自动提取报「找不到载具 GRP」。

## 安装

- 安装版：`HANGAR 1.5.18.exe`（`HANGAR-WT-Skin-Studio-Setup-1.5.18.exe`）
- 免安装版：`HANGAR 1.5.18.zip`，解压后运行 `HANGAR.exe`
- 源码包：`HANGAR 1.5.18-source.zip`
- 默认按当前用户安装，无需管理员权限

## v1.5.18 更新

### 修复：聚合包载具无法提取（#1）

- 内置 `DagorHeadless.exe` 不再只按 `.grp` 文件名找模型，会读取包内节点名：
  `f_15ex` 这类被合并进 `content/base/res/aircrafts/air.grp` 的载具现在可以正常提取。
- 新增五级定位：文件名精确 → 文件名后缀（裸 ID）→ 聚合包节点精确 → 聚合包节点前缀 → 文件名近似。
- 新增 `--grp <path>`，可显式指定 GRP（相对路径按 `content/base/res` 解析）。
- 贴图包改为按载具名查找 `hq_tex_*` / `uhq_vehicles_*` / `uhq_aircraft_*`，聚合包载具也能命中 UHQ 贴图。
- 修复 `fix_winding` / `strip_problem_materials` / `repair_mtl_textures` 遇到空 `usemtl` / `newmtl`
  行时 `IndexError` 崩溃（有独立 GRP 的 `usa_f_16` 之前也会在导出后失败）。
- 修复 `--lod N` 时结果 JSON 仍指向目录里第一个 OBJ 的问题，现在按本次导出的文件返回。
- 修复超大模型导入时窗口被关闭：`f_15ex` LOD0 整包 253 MB，一次性经 IPC 传给渲染进程会超限。
  现在先统计包大小，超过 120 MB 自动改用高一级 LOD 重新提取（最多 LOD2）并在界面提示。
- 找不到载具时，报错包含扫描统计，便于区分「本机未安装」与「名字不匹配」。

### 验证（War Thunder 实机资源）

```text
f_15ex        聚合包节点 air.grp       成功，模型 f_15ex
f_15ex + 贴图 同上                     成功，UHQ/HQ 贴图，18 张 PNG
f_15ex LOD0   253 MB 整包              超限，自动改 LOD1（96.8 MB），导入 299 个部件
f_16          文件名后缀 usa_f_16.grp  成功，模型 f_16a_block_10
usa_f_16      文件名精确               成功，无 fix_winding 崩溃
cn_cm_11      文件名精确（坦克）       成功，8 张贴图
zzz_not_a_vehicle                      报错并给出 2427 个 GRP 扫描统计
```

问题记录：[docs/issues/001-aggregate-grp.md](docs/issues/001-aggregate-grp.md)
