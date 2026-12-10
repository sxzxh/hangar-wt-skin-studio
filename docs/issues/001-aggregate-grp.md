# #1 自动提取失败：Dagor 提取器退出码 1，找不到载具 GRP：f_15ex

- 报告人：[@Tiankeng12279](https://github.com/Tiankeng12279)
- 提交日期：2026-11-30
- 涉及版本：1.5.17 及更早（内置 `DagorHeadless.exe`）
- 状态：已修复，1.5.18 发布

## 现象

自动提取载具皮肤时，`DagorHeadless.exe` 退出码 1：

```json
{"ok": false, "error": "找不到载具 GRP：f_15ex"}
```

报告人进一步复现后确认：

- `content/base/res/aircrafts/air.grp`（约 243 MB）中确实存在 `f_15ex` 节点；
- 本机没有 `f_15ex.grp`；
- 用有独立 GRP 的 `usa_f_16` 提取时，写出 OBJ 后又在 `fix_winding` 抛出 `IndexError: list index out of range`。

## 根因

### 1. 新版资源把多个载具合并进聚合包，`find_grp` 只比较文件名

旧逻辑依次用「文件名精确」「去国家前缀」「文件名后缀」三级匹配，全部只看 `.grp` 文件名，
不会读取包内节点名。因此模型一旦被合并进 `aircrafts/air.grp`，任何写法都无法命中。

### 2. `fix_winding` / `strip_problem_materials` 对空材质行取值越界

部分模型导出的 OBJ 中存在空材质行 `usemtl `：

```python
current = line.split(None, 1)[1].strip()  # "usemtl ".split(None, 1) == ["usemtl"] → IndexError
```

同样写法也存在于 `strip_problem_materials` 与 `repair_mtl_textures` 的 `newmtl` 分支。

### 3. 裸载具 ID 无法补全国家前缀

`find_grp` 只在 `us_` 开头时补 `usa_`，`f_16`、`p_51b` 这类裸 ID 一律失败。

### 4. 贴图按 GRP 文件名查找

`find_dxp` 用 `grp.stem` 拼 HQ/UHQ 路径；聚合包场景下 `grp.stem` 是 `air`，
而贴图实际位于 `content.hq/hq_tex/res/hq_tex_aircrafts/<vehicle>.dxp.bin`
与 `content.hq/uhq_aircraft/res/uhq_aircraft_<vehicle>.dxp.bin`。

## 修复

文件：`tools/dae-headless/dae_extract.py`

1. 新增 `read_grp_names()`：只读取 GRP 头部与名字表（不加载整包）。
   实测与 `GameResourcePack` 解析结果逐项一致（`air.grp` 1035 个名字全部相同），
   全量扫描 2443 个 GRP 约 1.3 秒。
2. 新增 `resolve_vehicle()`，按五级顺序定位：
   文件名精确 → 文件名后缀（支持裸 ID）→ 聚合包节点精确 → 聚合包节点前缀 → 文件名近似。
   返回 GRP 路径与实际模型节点名。
3. 新增 `--grp <path>` 参数，允许显式指定 GRP（相对路径按 `content/base/res` 解析）。
4. `find_dxp()` 依次用「模型节点名 / 载具 ID / GRP 文件名」查找
   `hq_tex_*`、`uhq_vehicles_*`、`uhq_aircraft_*` 贴图包。
5. `fix_winding`、`strip_problem_materials`、`repair_mtl_textures` 对空 `usemtl` / `newmtl`
   行做防御，改为 `parts[1] if len(parts) > 1 else ""`。
6. 找不到载具时的报错带有扫描统计，区分「未安装」与「名字不匹配」。
7. 修复 `--lod N` 时 JSON 仍指回目录里第一个 OBJ 的问题（按本次新生成的文件定位）。
8. 修复超大模型导入崩溃：`f_15ex` LOD0 的 OBJ 有 227 MB，整包 253 MB，
   一次性经 IPC 传给渲染进程会导致窗口被关闭。现在应用先只统计大小，
   超过 120 MB 时自动改用高一级 LOD 重新提取（最多到 LOD2），并在界面提示。
   实测 `f_15ex` LOD0 253 MB → 自动改 LOD1 96.8 MB，可正常导入（299 个部件）。

## 验证（War Thunder 实机资源，Steam build 2026-11）

| 载具 | 定位方式 | 结果 |
| --- | --- | --- |
| `f_15ex` | 聚合包节点 `aircrafts/air.grp` | 成功，模型 `f_15ex`，219 MB OBJ |
| `f_15ex` + 贴图 | 同上 | 成功，命中 UHQ/HQ 贴图，导出 18 张 PNG |
| `f_15ex` LOD0 经应用导入 | 253 MB 整包 | 超限，自动改用 LOD1（96.8 MB）后导入成功，299 个部件 |
| `f_16` | 文件名后缀 → `usa_f_16.grp` | 成功，模型 `f_16a_block_10` |
| `usa_f_16` | 文件名精确 | 成功，不再触发 `fix_winding` 崩溃 |
| `cn_cm_11` | 文件名精确（坦克） | 成功，贴图 8 张 |
| `zzz_not_a_vehicle` | 全量扫描无匹配 | 报错并给出 2427 个 GRP 的扫描统计 |

命令行：

```powershell
DagorHeadless.exe --game "I:\WarThunder1" --vehicle f_15ex --out .\out
DagorHeadless.exe --game "I:\WarThunder1" --vehicle f_15ex --grp "aircrafts\air.grp" --out .\out
```
