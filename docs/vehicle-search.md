# 载具模型检索与机体过滤（1.5.19）

## 检索顺序

1. **包内节点名（主路径）**
   扫描所有 GRP 的名字表（只读头部，不加载整包；全量约 1.3 s），对每个节点名打分：

   | 条件 | 分数 |
   | --- | --- |
   | 分词后完全相同 | 100 |
   | 去掉国家前缀后相同 | 98 |
   | 节点名 = 去前缀的载具 ID / 反之 | 97 |
   | 去掉分隔符后相同（`f/a_18a` → `fa_18a`） | 96 |
   | 节点名以载具 ID 开头 | 94 − 多余长度 |
   | 载具 ID 以节点名开头 | 90 − 多余长度 |
   | 节点名以载具 ID 结尾 | 89 − 多余长度 |
   | 字符级前缀（`hurricane_mk2` → `hurricane_mk2b`） | 92 / 88 − 多余长度 |

   取分数最高者，同分优先短名字、再优先 `aircrafts/tanks/ships` 目录；低于 84 分不用。
2. **文件名精确**：`<id>.grp` 或去掉国家前缀后相同。
3. **文件名后缀**：`usa_f_16.grp` 匹配 `f_16`。
4. **文件名近似**：相似度 ≥ 0.9 且包内确实存在相近节点时才采用，避免误配。

国家前缀双向剥离，包含：
`usa/us/ussr/su/ru/germany/germ/de/jp/japan/ja/uk/britain/gb/cn/china/fr/france/it/italy/se/sweden/il/israel`。
载具 ID 统一小写，`template_` 前缀去掉，`/ - 空格 点` 都当分隔符。

输出 JSON 中新增：

- `grpSource`：`模型节点` / `模型节点前缀` / `文件名` / `文件名后缀` / `文件名近似`
- `matchScore`：节点匹配分数
- `matchWarning`：近似匹配时给出 `近似匹配：<id> → <model>`，界面会提示

## 机体过滤

导出前按对象名删除非机体部件：

- **特效**（所有载具）：火焰/尾焰/烟雾/曳光/灯光/精灵/碎片/螺旋桨模糊等。
  用分词 + 前缀判断，`firefly` 这类机型名不会被误删。
- **武器与外部挂载**（仅 `aircrafts`）：`lau_*`、`us_lau_*`、`aim_9/7/120`、`agm_*`、`gbu_*`、
  `r_60/r_73/r_27/r_77`、`s5k/s8k/s24`、`fab_/ofab_/betab_`、`m117`、`mk_8`、`fuel_tank*`、
  `drop_tank*`，以及挂架上的 `*_bomb_locks` / `*_rocket_locks`。
  用前缀匹配而不是关键词包含，`sparrow_scoop`（属于机体）等不会被删。

删除后调用 `pruneMaterials()`，只导出仍被使用的材质与贴图。
需要保留时可用 `--keep-effects`、`--keep-attachments`。

## 实测

```text
f_15ex      air.grp 节点命中，跳过 26 个部件，233,503 → 186,725 面，OBJ 64 → 48.7 MB，贴图 18 → 15
usa_f_4e    f_4e（usa_f_4_phantom_2.grp），sparrow_scoop 保留
cn_cm_11    坦克，skippedParts 为空
f_16        usa_f_16.grp，模型 f_16a_block_10
无此载具    2427 个 GRP / 名字表扫描统计
```
