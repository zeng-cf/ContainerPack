# ContainerPack 开发契约（v1，硬性）

> 所有子任务严格按本契约实现，不得改动函数名 / 字段名 / 单位 / 坐标系 / 口径数字。
> 项目根 `F:\ContainerPack` ｜ Electron 33 + 原生 ESM 前端 + three.js（本地 `src/vendor/`）
> `package.json` 是 `"type": "module"`：`src/**/*.js` 与 `test/*.js` 一律 ESM；`electron/*.cjs` 是 CommonJS。

## 0. 单位与坐标系

- 长度 mm，重量 kg。
- 柜内坐标系：原点在**柜头（nose，封闭端）底面角**；`+x` = 柜长方向（指向柜门），`+y` = 柜宽方向，`+z` = 向上。
- 所有 `placements` = `{ x, y, z, l, w, h }` 最小角点 + 三向尺寸（mm，含货物本体，不含间隙）。

## 1. 柜型（钉死，全部可手改）

```js
Container = {
  id: '20GP' | '40GP' | '40HQ' | '45HC' | 'CUSTOM',
  name: '20 尺标准柜（20GP）',
  inner: { l, w, h },        // 内长×内宽×内高
  door:  { w, h },           // 门宽×门高
  maxGross, tare,            // 最大总重、箱自重
  payload,                   // 可载货重 = maxGross - tare（派生，可手改）
  note: ''                   // 45HC 必带提示
}
```

| id | inner l×w×h | door w×h | maxGross | tare | payload |
|---|---|---|---|---|---|
| 20GP | 5898×2352×2393 | 2340×2280 | 30480 | 2200 | 28280 |
| 40GP | 12032×2352×2393 | 2340×2280 | 30480 | 3800 | 26680 |
| 40HQ | 12032×2352×2698 | 2340×2585 | 30480 | 3900 | 26580 |
| 45HC | 13556×2352×2698 | 2340×2585 | 32500 | 4800 | 27700 |

45HC 的 `note` 固定为：`内陆拖车常需超限许可，部分航线不收；订舱前先确认。`

## 2. 口径（钉死）

```js
Settings = {
  gapPart: 0,        // 件间间隙
  gapWall: 0,        // 贴壁间隙（两侧各一次）
  gapLayer: 0,       // 层间间隙
  topReserve: 50,    // 顶部作业预留（从柜内高扣除）
  doorReserve: 30,   // 门口内侧预留（从柜长扣除，靠门端空出）
  strategy: 'auto' | 'layer' | 'block' | 'pallet' | 'fill',
  orientationMode: 'all' | 'fixed',
  fixedOrientation: 0,
  doorSide: 'right' | 'left',   // 柜门朝向，只影响标注与装载顺序编号，不影响几何
  usePayload: true,             // 是否按可载货重限制
  bearingRatio: 0.6,            // 承压面积比：上层底面与下层的接触面积 / 上层底面积 ≥ 该值
  maxContainers: 8              // 多柜拆分上限
}
```

派生可用尺寸（**引擎唯一口径**）：

```
L = inner.l - doorReserve - 2*gapWall    // 沿柜长可用
W = inner.w - 2*gapWall                  // 沿柜宽可用
H = inner.h - topReserve                 // 散货堆叠可用高
Hp = inner.h                             // 托盘双层判定用整高（不加顶部预留）
网格数 n = floor((可用 + gap) / (尺寸 + gap))
```

## 3. 托盘（钉死）

```js
PALLET_PRESETS = [
  { id: 'P1200', label: '1200×1000', l: 1200, w: 1000, h: 150, weight: 25 },
  { id: 'P1100', label: '1100×1100', l: 1100, w: 1100, h: 150, weight: 25 }
]
```
- 单托限重 1000kg（含托盘自重）；托盘允许双层，但必须 `2 × (托高 + 托上货高) ≤ Hp`，否则只允许单层。
- 每托件数 = 底面铺数 × 竖向层数，三者取最小约束：单托限重、SKU 可堆层数、双层高度。
- 托盘化 SKU 的 placement 是**整个托盘单元**（kind='pallet'），`pieces` = 该托上的件数，`level` = 1 或 2。
- **托盘上不允许放非托盘化散箱**（硬约束）。

## 4. 货物 SKU

```js
SKU = {
  code: 'A-1001',        // 料号，颜色哈希的键，必填且唯一
  name: '纸箱 A',
  spec: '600×400×400',
  size: { l, w, h },     // 单件外接尺寸
  weight,                // kg/件
  qty,
  maxStack,              // 可堆层数（1 = 不可叠）
  mustBottom,            // 必须置底
  palletized,            // 是否托盘化
  pallet: { l, w, h, weight, label } | null,
  perPallet              // 派生：每托件数
}
```

## 5. 四策略（全部实现，都出候选）

| key | 中文 | 定义 |
|---|---|---|
| `layer` | 层铺 | 每个 SKU 沿柜长占一段「带」，带内 nx×ny 网格逐层铺满，层数受 H / maxStack 限制；SKU 之间沿长度顺序排带 |
| `block` | 块堆 | 每个 SKU 组成 k×k 的方块柱（柱高 = maxStack 层），块与块沿长度/宽度拼接，优先竖向堆高 |
| `pallet` | 托盘优先 | 托盘化 SKU 先按托盘网格占地面，双层能叠就叠；散箱 SKU 用剩余地面区，可压在非托盘区上 |
| `fill` | 缝隙填充 | 先按 best 的主策略铺主货，再用「剩余空间清单」把各 SKU 余量塞进缝隙（含托盘上方的空区，仅限同 SKU 托盘货） |

- `auto` = 四策略 × 去重姿态全跑，按 `totalPieces` 降序择优，候选取前 20 条。
- 候选必须覆盖不同策略与不同姿态，`candidates.length ≥ 6`（单 SKU）/ `≥ 4`（多 SKU）。

## 6. 四约束（硬生效，违反即不可作为 best）

1. **重货置底**：`mustBottom` 的 SKU 只能落在第 1 层；任一 placement 下方支撑件的单件重必须 ≥ 其自身单件重（同级嵌入同层不适用）。
2. **可堆层数**：同一 SKU 的竖向连续列高 ≤ `maxStack`；托盘单元双层另受第 3 节限制。
3. **承压面积比**：上层底面与下层顶面的接触面积 / 上层底面积 ≥ `bearingRatio`（默认 0.6），且不允许悬空、不允许超出下层边界超过 20%。
4. **过门校验**：每个被装载的 placement 必须能过门——`w ≤ door.w && h ≤ door.h`（按实际摆放姿态）。不通过则该候选 `blocked=true` 且不得为 best；同时把 `doorIssues` 返回给界面/报告。

`doorIssues` 条目：
```js
{ skuCode, skuName, size: {l,w,h}, door: {w,h}, reason: '高度超门' | '宽度超门',
  advice: ['翻倒：改用 XXX 姿态可通过（建议尺寸 …）', '拆分：单件长边拆到 ≤ ' + door.h + 'mm 的分件', '换柜型：改用 40HQ / 45HC 或开顶柜'] }
```
建议里三句都要给（翻倒 / 拆分 / 换柜型），并按实际情况把可行的那句排第一。

## 7. 引擎 API

文件：`src/core/containers.js`、`src/core/cargo.js`、`src/core/settings.js`、`src/core/colors.js`、`src/core/loader.js`

```js
// containers.js
export const CONTAINER_PRESETS
export function normalizeContainer(c) -> Container     // 补齐 payload = maxGross - tare
export function payloadOf(c) -> number

// settings.js
export const DEFAULT_SETTINGS
export function resolveSettings(s) -> Settings

// cargo.js
export const SKU_FIELDS                       // 12 个字段的中英双行表头定义（见第 9 节）
export const PALLET_PRESETS
export function normalizeSku(sku, index) -> SKU
export function normalizeSkus(list) -> SKU[]

// colors.js
export const SKU_PALETTE                     // 12 个高对比 hex
export function skuColor(code) -> '#RRGGBB'   // 纯函数，同 code 永远同色
export function skuColorRamp(code, i) -> hex  // 超出 12 色时同色相明度派生
export function colorMap(skus) -> { [code]: hex }

**颜色唯一性铁律**：`colorMap` 的结果只能依赖 `code`，禁止按数组下标/清单顺序赋色；撞色时用
`skuColorRamp(code, i)` 派生，保证任意清单、任意调用次数下同一 `code` 恒同色。
界面、报告图例、Excel 填充色三处必须消费同一套结果（io 侧不得自行另算）。

// loader.js
export function solve({ container, skus, settings }) -> {
  candidates: Candidate[],
  best: Candidate | null,
  doorIssues: DoorIssue[],
  notes: string[]              // 中文口径短句
}
export function validateLoad({ candidate, container, skus, settings }) -> { ok, errors: string[] }
export function plan({ container, skus, settings, maxContainers }) -> {
  containers: [{ index, container, best, candidates, pieces, weight, utilization, skuCounts }],
  remaining: { [code]: qty },
  totalContainers, totalPieces, totalGrossWeight, notes
}
```

```js
Candidate = {
  id, strategy, strategyLabel,
  orientationIndex, orientationLabel,
  placements: [{
    skuCode, kind: 'box' | 'pallet',
    x, y, z, l, w, h,
    layer,            // 0 基层号
    orderNo,          // 装载顺序编号：柜头 → 柜门递增（从 1 开始）
    palletId,         // 托盘单元 id 或 null
    level,            // 托盘层：1 / 2 / null
    pieces            // 该 placement 代表的件数（散箱 1，托盘 = perPallet）
  }],
  layers: [{ index, z, count }],
  totalPieces, cargoWeight, grossWeight,     // grossWeight = cargoWeight + container.tare
  skuCounts: { [code]: pieces },
  stackHeight, remainHeight,
  floorUse,        // 地面占用率 = 底层(z=0，含托盘单元)投影面积和 / (L*W)，必须 ≤100%（多层不重复计面积）
  volumeUse,       // 体积利用率 = 所有 placement 体积和 / (L*W*H)
  palletUnits,     // 托盘单元数
  limitReason: 'weight' | 'height' | 'stack' | 'door' | null,
  blocked: bool, blockReason: '',
  warnings: []
}
```

## 8. 装载顺序与柜门（钉死）

- 物理几何始终按「柜门在 +x 端」计算，切换 `doorSide` **不改几何**。
- `orderNo` 从**柜头**往**柜门**递增：`doorSide='right'` 时按 `x` 升序编号；`doorSide='left'` 时按 `x` 降序编号（编号整体镜像，`x/y/z/l/w/h` 完全不变）。
- 托盘单元按单元的 `x` 编号，托内件不单独编号。
- 界面与 3D：`+x` 端画双线门框 + 「柜门」字样，`-x` 端（x=0）画「柜头」；切换 `doorSide` 时门框与字样在屏幕上换到另一端，同时装柜顺序箭头反向。

## 9. Excel 表头（钉死，中英双行）

第 1 行英文、第 2 行中文、第 3 行起数据（第 3 行模板里放一行示例，导入时跳过前两行）：

| # | EN | 中文 | 说明 |
|---|---|---|---|
| 1 | SKUCode | 料号 | 必填、唯一、颜色键 |
| 2 | Name | 品名 | |
| 3 | Spec | 规格 | 自由文本，如 600×400×400 |
| 4 | Length_mm | 长(mm) | |
| 5 | Width_mm | 宽(mm) | |
| 6 | Height_mm | 高(mm) | |
| 7 | UnitWeight_kg | 单件重(kg) | |
| 8 | Qty | 数量 | |
| 9 | MaxStack | 可堆层数 | 1 = 不可叠 |
| 10 | MustBottom | 必须置底 | 是/否、Y/N、TRUE/FALSE |
| 11 | Palletized | 是否托盘化 | 是/否 |
| 12 | PalletSpec | 托盘规格 | 1200×1000 / 1100×1100 / 空 |

导入错误必须**带 Excel 行号 + 字段名 + 原因**，例如：`第 7 行「单件重(kg)」= abc，不是数字`。

## 10. 渲染 API

```js
// src/render/scene3d.js —— 工厂收「宿主容器元素」，容器模型在每次 render 时传入
export function createScene3D(hostElement) -> {
  render({ container, candidate, skus, doorSide }),
  setSelectedSku(code | null),     // 选中 SKU：其余变灰
  fit(),                           // 按「柜体+货物」整体包围盒适配相机（含余量），初始与双击复位都走它
  reset(), resize(), snapshotDataURL(), dispose()
}
// src/render/views2d.js
export function createViews2D({ canvasTop, canvasSide }) -> {
  render({ container, candidate, skus, doorSide }), setSelectedSku(code|null),
  resize(), snapshot(name) -> dataURL, dispose()
}
```
- 3D：柜体半透明线框 + 柜门双线门框 + 「柜门」/「柜头」标注；货物按 SKU 上色；placements > 500 用 InstancedMesh。
- 俯视：柜长×柜宽平面、门口预留带、每个 placement 的 SKU 色块 + 装载顺序号（>60 个时省略号）；侧视：柜内高、堆叠高、顶部预留带、层号。

## 11. IO API

```js
// src/io/report.js
export function buildReportHTML({ container, skus, settings, best, candidates, plan, images, doorIssues, meta }) -> string
// 单文件、0 外链、内联 CSS + base64 图；含：结论卡片（总件数/柜数/总重/利用率/受限原因）、
// 图例（SKU 色块 + 色号 + 件数）、三视图、方案对比表、口径声明、校验结论、柜门方向说明

// src/io/excel.js —— 只做「读」与「行数据组装」，写盘走主进程（见 §11.1）
export const TEMPLATE_ROWS      // 模板表头两行 + 一行示例（由核心 SKU_FIELDS 派生）
export function parseSkusXLSX(arrayBuffer) -> { ok, skus, errors: [{ row, field, message }] }
export function buildLoadListModel({ container, skus, candidate, settings }) -> {
  sheetName, columns: [{ key, header, width }], headerRows: [[EN...], [中文...]],
  rows: [ { __fills: { skuCode: '#RRGGBB' }, ...values } ]   // 颜色一律取 core/colors.js
}
export function buildTemplateModel() -> { sheetName, columns, headerRows, rows }
```

### 11.1 Excel 写盘（主控负责，`electron/excel-write.cjs` + IPC）

SheetJS 社区版**写不出单元格填充色**（读回 `patternType:'none'`），已实测。因此：
- **读**：渲染进程用 `xlsx`（SheetJS）解析，纯前端、无 IPC。
- **写**：主进程用 `exceljs`，经 IPC `cp:export-excel` 落盘，payload：
  ```js
  { sheetName, headerRows: [[...]], columns: [{ key, width }], rows: [{ ...values, __fills: { key: '#RRGGBB' } }], defaultName }
  ```
  `__fills` 的 `#RRGGBB` 写成 `FFRRGGBB` 的 solid 填充。主进程返回保存后的绝对路径。
- 模板下载与装柜清单导出都走这条链路。

`#RRGGBB` → exceljs `argb = 'FF' + hex.slice(1)`（A7 第 4 处颜色即由此落地）。

## 12. 文件归属（严禁越界）

| 归属 | 文件 |
|---|---|
| 主控 | `package.json`、`electron/*`（含 `excel-write.cjs`）、`src/vendor/*`、`build/*`、`docs/*`、`test/acceptance.cjs`、`README.md`、`src/ui/helpdoc.js`、打包脚本 |
| A 引擎 | `src/core/*.js`、`test/run.js` |
| B 界面 | `src/index.html`、`src/styles.css`、`src/app.js`、`src/render/*.js` |
| C 报告/Excel | `src/io/*.js`、`test/io.test.js` |

界面通过 `window.cp`（preload 暴露）调用主进程能力：

```js
window.cp = {
  pickModel(),          // 选 STL/OBJ/STEP → { name, ext, bytes }
  pickExcel(),          // 选 xlsx → { name, bytes }
  saveReport({ defaultName, html }) -> path|null,
  exportExcel(payload) -> path|null,   // §11.1
  showItem(path), appInfo()
}
```

## 13. 验收标尺（引擎必须逐条过，`node test/run.js` 全 PASS）

| # | 算例 | 期望 |
|---|---|---|
| A1 | 20GP + 600×400×400，qty 300，重 12kg | 9×5×5 = **225 件**，stackHeight **2000**，柜高 2393 |
| A2 | 40HQ + 托盘化 1200×1000×1199 置于 P1200（托 150） | 单层 **20 托**（10×2）、双层 **40 托**，双层判定 2×1349=2698 |
| A3 | 20GP + 托盘化 1200×1000×1100 置于 P1200 | **8 托**（4×2，单层；2×(150+1100)=2500 > 2393 故不叠） |
| A4 | 20GP + 600×400×400 单件 130kg，qty 300 | **≤217 件**（4 层满 180 + 顶层 37），货重 ≤28280，`limitReason='weight'`，顶不满层 |
| A5 | 40HQ + 1200×800×2600，qty 30 | 直立 20 件被**过门校验**拦下（h 2600 > 门高 2585），`doorIssues≥1` 且三选一建议齐全，best 取可过门姿态（12 件） |
| A6 | 40HQ 托盘 ×＋重货散箱 × 混装 | `validateLoad().ok === true`、0 重叠 0 越界、重货全在第 1 层、托盘上无散箱 |
| A9 | 20GP + 600×400×400 qty 500 | **3 柜**（225 / 225 / 50），remaining 0 |

## 14. 视觉

底 `#f7f7f8`、卡片 `#fff`、1px `#e5e7eb`、圆角 10px、主按钮 `#0a0a0a` 黑底白字、正文 13~14px、数字 tabular-nums、无渐变无紫色。
3D 背景 `#fafafa`；柜体线框 `#64748b`；柜门双线 `#0a0a0a`。

## 16. 测试钩子（验收台 `test/acceptance.cjs` 依赖）

```js
window.__containerpack = {
  version: 1,
  runWith({ container, skus, settings }),   // 与「开始装柜」同一代码路径；跑完必须把左栏表单回填成这次入参
  planWith({ container, skus, settings, maxContainers }),
  state(),          // totalPieces/candidateCount/strategy/limitReason/allowed/grossWeight/payload/
                    // stackHeight/containerCount/remaining/doorSide/doorIssues/validationOk
  snapshot(),       // { top, side, three, threeD, '3d', perspective } —— 三张 dataURL 都要非空，与当前 tab 无关
  setDoorSide('left'|'right'),
  colors(),         // = core/colors.js 的 colorMap 结果
  placements(),     // 当前候选 placements 深拷贝
  reportHTML(),     // async，单文件 HTML 字符串
  loadListModel()   // async，装柜清单模型（含 __fills）
}
```

## 17. 已有实现与契约的差异（登记在案，不算违约）

| 项 | 契约 | 实际 | 说明 |
|---|---|---|---|
| A5 best 件数 | 12 件 | **16 件** | 直立被门拦；另一条翻倒姿态 2600×800×1200 可在高向叠 2 层得 16，口径未禁止高件叠两层，取 16 |
| `reportHTML` / `loadListModel` | 同步 | **async** | 需先渲染三视图再出报告，UI 用 await 对接 |
| `createScene3D` | `(container)` | `(hostElement)` | 容器模型改为 `render()` 入参 |

## 15. 环境

- 依赖已装好（three 0.170、xlsx 0.18.5、electron 33.2、electron-builder 25.1.8）。
- **禁止**再跑 `npm install`、禁止跑 `electron .` / `electron-builder`（主控统一做）。
- `src/vendor/three.module.js` 与 `OrbitControls.js` 由主控复制；`index.html` 用 importmap 引 `three`。
- 禁止 CDN / 外网请求。

## 18. 本轮增量契约（v1.1：去料号 / 箱数托数 / 筛选态 / 8 色盘）

> 柜型、载重、间隙、策略、四约束口径**一个数字都不许改**。以下为新增/替换项，覆盖前文冲突处。

### 18.1 身份标识：uid / 序号 / 内部键（禁止再出现「料号」）

```js
Sku = {
  uid: 1,              // 隐藏自增整数，不复用、不落盘给人看、不显示
  code: 'u1',          // 内部键（派生自 uid，仅用于 placements.skuCode 关联，不显示）
  name, spec, size:{l,w,h}, weight, qty,
  maxStack, mustBottom, palletized, pallet
}
```

- `uid` 由 `core/cargo.js` 的 `normalizeSku` 保证存在：有则原样保留；无则按 `max(已有 uid)+1` 顺序补齐（同一份输入列表结果确定）。
- `code` 一律等于 `'u' + uid`（`normalizeSku` 内强制重写，忽略外部传入的 code）。
- 序号（显示用）= 当前列表中的行序 `index + 1`，**不是** uid，删行后会自然重排。
- 显示标签统一：`序号 + 品名`，品名为空时用规格兜底（如 `310×210×2600`），两者都空用 `未命名`。禁止出现空标签。

### 18.2 颜色（`core/colors.js`，唯一色源）

- 8 色盘，按序：`#2563eb` `#f97316` `#16a34a` `#dc2626` `#0891b2` `#a855f7` `#eab308` `#db2777`。**删除** `#b45309`、`#64748b`。
- `colorForUid(uid)`：`p = palette[(uid-1) % 8]`，越界档 `step = floor((uid-1)/8)`，按 `step` 沿同色相调明度（HSL L 依次 `-0.12 * step`，最低 0.22；超过 3 档回到 step=1）。**禁止**哈希取色、禁止按层派生明暗。
- `colorMap(skus)` 返回 `{ [code]: hex }`（key 仍是 code，value 只由 uid 决定）。
- 导出常量 `PALETTE`（8 色数组）、`colorForUid`、`colorMap`、`skuColor(code)` 保留但内部改为「按当前 code 反查不到时回退 `colorForUid(1)`」——**仅作文档兼容，任何调用点不得再靠它定色**。
- 删掉 `skuColorRamp` 的多档明暗用法；`layerColor` 在 3D/2D 中**彻底删除**（同一规格只允许一个颜色）。

### 18.3 箱数 / 托数

- 字段 `qty` 中文标签：默认「箱数」；该行 `palletized = true` 时显示「托数」。
- 汇总指标（**按当前方案 placements 实数，不推算**）：
  - `总箱数 totalCartons = placements 中 kind !== 'pallet' 的件数`
  - `总托数 totalPallets  = placements 中 kind === 'pallet' 的件数`
  - 二者之和恰等于 `state.totalPieces`（校验式：`totalCartons + totalPallets === totalPieces`）。
  - 全散箱时显示 `总箱数 N / 总托数 0`；全托盘时 `0 / N`。
- 多柜拆分：分列 `箱数` / `托数`。
- Excel：表头双行，英文行 `Cartons` / `Pallets`，中文行 `箱数` / `托数`。
- 方案对比表：「需求件数」→「需求箱数」；报告文案「总件数」保留但括注「（箱）」→ 统一改为「总箱数」。

### 18.4 货物清单字段（12 列，删料号）

`序号 / 品名 / 规格 / 长 / 宽 / 高 / 单件重 / 箱数 / 可堆层数 / 必须置底 / 托盘化 / 托盘规格`

- 导入时「序号」「料号」列**静默忽略**（存在不报错、不参与校验）；旧表「料号」列不再要求必填/唯一。
- 卡片行 1 只显示 `品名 / 规格`（品名空则只显示规格），带序号前缀；料号字段彻底不存在。

### 18.5 筛选态（界面唯一状态机）

状态：`filterKey: string|null`（= sku.code）、`onlyThis: boolean`（默认 false）。

- 默认：`filterKey = null`，全彩、opacity 1，**永不自动进入灰度**。
- 点卡片/色块/图例项 → 若该 sku 在当前柜内 `pieces === 0`：**不进筛选态**，`toast('该规格柜内 0 件，未参与本柜')`。
- 有效点击 → `filterKey = sku.code`；命中件：原色 + 描边（`#0a0a0a`）、opacity 1；其余件：**保留本色调淡**（`opacity 0.55`，颜色不变，禁止灰 `#d1d5db`）。
- `onlyThis = true` 时其余件**隐藏**（不渲染），而非变灰。
- 复位：工具条常驻「显示全部」芯片（`filterKey != null` 时高亮可用）+ 点画布空白 + 再点同一张卡 + 双击 3D。
- 卡片选中样式：实心 `2px solid #0a0a0a` 描边 + 右上「已筛选」小标签（`onlyThis` 时文案「只看此规格」）。

### 18.6 渲染层 API（统一签名）

`scene3d.setFilter({ key, only })`、`views2d.setFilter({ key, only })`（`key=null` 复位）。旧 `setSelectedSku` 删除，不留兼容壳。

- 3D 货物材质改 `MeshBasicMaterial`（不受 Lambert 打光影响，保证像素色 ≈ 色盘 hex，A16 判定 ≤20/255）；描边层 `LineSegments` 保留，层间用细线分隔。
- 3D 面板上方常驻图例条：`色块 + 品名 + 箱数`，点图例项等同点卡片。

### 18.7 文件归属（本并行轮，互不越界）

- **核心与 IO**：`src/core/colors.js`、`src/core/cargo.js`、`src/io/excel.js`、`src/io/report.js`
- **界面与渲染**：`src/app.js`、`src/index.html`、`src/styles.css`、`src/render/scene3d.js`、`src/render/views2d.js`
- 主控独占：`test/**`、`docs/**`、`src/ui/helpdoc.js`、`electron/**`、`dist/**`、打包与验收。
- 任何人不得改 `F:\packsim`；验收脚本禁止 `cmd /k`。
