# HANGAR · 战雷涂装工坊 v1.5.19

发布日期：2026-12-10

按反馈调整载具模型检索方式，并在导出时只保留机体（去掉火焰、武器等非机体部件）。

## 安装

- 安装版：`HANGAR 1.5.19.exe`（`HANGAR-WT-Skin-Studio-Setup-1.5.19.exe`）
- 免安装版：`HANGAR 1.5.19.zip`，解压后运行 `HANGAR.exe`
- 源码包：`HANGAR 1.5.19-source.zip`
- 默认按当前用户安装，无需管理员权限

## v1.5.19 更新

### 重新构建模型检索（以 f_15ex 的命中方式为主）

原来的检索先看 `.grp` 文件名，文件名对不上才会翻包内节点，且只处理 `us_`/`usa_` 两种前缀。
现在改为**以 GRP 包内节点名为主**：

- 载具 ID 统一分词归一化：`/`、`-`、空格、点都按 `_` 处理，`template_` 前缀自动去掉；
- 所有国家前缀（usa/us/ussr/germ/jp/uk/cn/fr/it/se/il…）在比较时双向剥离，
  `usa_f_4e` 能找到 `f_4e`，`cn_vt_4b` 能找到 `vt_4b`；
- 五档评分：完全相同 100 → 去国家前缀相同 98 → 前缀 94/90 → 后缀 89 → 去分隔符相同 96；
  另外支持 `hurricane_mk2` → `hurricane_mk2b`、`f/a_18a` → `fa_18a` 这类字符级前缀/分隔符差异；
- 仍保留文件名与文件名后缀作为兜底，但近似匹配（<0.9）需要包内确实存在相近节点才采用，避免误配到别的载具；
- 提取结果新增 `matchScore` / `matchWarning`，近似匹配会在界面提示。

实测：`f_4e`、`usa_f_4e`、`usa_f_14a_early`、`f/a_18a`、`mig_23ml`、`yak_3`、`la_7`、
`ju_87d_5`、`il_2m`、`cn_vt_4b` 等都能正确命中；此前 `usa_` 前缀的空中载具基本全部失败。

### 只导出机体

- 默认跳过火焰/尾焰/烟雾/曳光/灯光/精灵/碎片等特效部件（如 `jet_flame`、`flare1`…）。
- 空中载具额外跳过武器与外部挂载：`lau_*` 发射器、`aim_9`/`aim_7`/`aim_120`、`agm_*`、`gbu_*`、
  `r_60`/`r_73`/`r_27` 等导弹、`fuel_tank*`/`drop_tank*` 副油箱，以及挂架上的 `*_bomb_locks` / `*_rocket_locks`。
- 采用「名字前缀」匹配而不是关键词包含，避免把 `sparrow_scoop`（麻雀导弹进气口，属于机体）误删。
- 被删除部件对应的材质与贴图不再导出（MTL 只保留实际使用的材质）。
- 仍可用命令行参数保留：`--keep-effects`、`--keep-attachments`。

以 `f_15ex` LOD1 为例：233,503 面 → 186,725 面，OBJ 约 64 MB → 48.7 MB；
贴图 18 张 → 15 张（不再出现 `jet_flame_diamonds`）。

## 验证

```text
f_15ex     模型节点 air.grp 命中，跳过 25 个火焰/武器部件，面数 -20%
usa_f_4e   模型节点 f_4e（usa_f_4_phantom_2.grp），sparrow_scoop 保留
cn_cm_11   坦克：不受武器过滤影响，skippedParts 为空
f_16       文件名兜底 + 节点评分，模型 f_16a_block_10
不存在 ID  报错带 2427 个 GRP / 名字表扫描统计
```
