# ContainerPack · 集装箱 3D 装柜仿真桌面工具

[![CI](https://github.com/zeng-cf/ContainerPack/actions/workflows/ci.yml/badge.svg)](https://github.com/zeng-cf/ContainerPack/actions/workflows/ci.yml)

> **Offline 3D Container Loading & Palletizing Simulator** — Free, open-source, zero-install Windows desktop app built with Electron + Three.js + pure JS packing engine.

把一份多规格货物清单快速算成可落地的 3D 装柜方案：自动计算**箱数最多**与**体积利用率最高**两套最优方案、支持**真实纸箱打托与一键托盘化**、严格校验**载重（VGM）/ 过门 / 堆叠 / 重货铺底**，支持**外贸装箱单智能导入 Agent**（本地交叉验算 + 可选大模型 API 兜底），并可导出**带底色的装柜清单 Excel** 与**单文件离线 HTML 报告**。

![ContainerPack 30 秒全流程演示：智能导入外贸装箱单到 3D 装柜与一键托盘化](docs/preview/demo.gif)

> **30 秒演示流程**：外贸 29 规格装箱单导入（本地 Agent 交叉验算 `CTNS` 与 `cm→mm`）→ 40HQ 自动 3D 装柜（1,694 箱 · **88.5%** 利用率）→ 3D 旋转与 2D 俯/侧视图 → CTU 重心/轴荷校验 → 一键全部托盘化。

<details>
<summary>更多静态截图预览（单品纸箱 / 托盘 3D 方向标注）</summary>

![3D 装柜预览](docs/preview/carton-3d.png)
![托盘与 3D 方向标注](docs/preview/pallet-3d.png)

</details>

---

## 核心功能 / Key Features

- **多规格自动 3D 装柜求解器（整块切分 + 16 轮多起点极点法）**：支持数十种不同尺寸规格混装，结合空间切分整块装载与 **16 轮确定性多起点极点法（Multi-Start Extreme-Point 3D Bin Packing）** 填满异尺寸 L 形残余空腔；同时给出**「装箱数最多」**与**「体积利用率最高」**双标准最优方案，一键切换对比，支持多柜自动拆分。
- **纸箱抗压载荷（BCT）与 CTU Code 重心/轴荷校验**：
  - 支持填写单箱顶面安全抗压上限（`抗压 kg`），自顶向下按接触面积传递累积静载荷，防止底层纸箱被压垮。
  - 实时计算 3D 质心 `(X, Y, Z)`、前后/左右半柜载重比与集卡前/后轴荷估算，按国际海运 **CTU Code** 自动给出合规/偏载提醒，并写入离线报告。
- **`.cpkg` 工程文件与自动草稿恢复**：支持保存/打开 `.cpkg` 装柜工程（`Ctrl+S` / `Ctrl+O`），关闭重开自动恢复上次现场。
- **真实纸箱打托 + 一键托盘化**：
  - 托盘尺寸（长/宽/高/自重）与托上层数均可自由填写，按纸箱真实尺寸自动排布每托箱数（3D 逐箱渲染，不拉伸变形）。
  - 支持**一键全部托盘化**（可按每托箱数自动换算托数，取消托盘时自动还原原始箱数）。
  - 支持托盘叠放、**托盘与散箱混装开关**，并生成完整的**托盘位置明细表**（层数、X/Y/Z 坐标、摆放方向、单托重）。
- **仓库实操约束**：
  - **重物优先放下面**开关（底层优先铺重货 + 严格禁止重压轻 + 低重心择优）。
  - **设置货物「最后放」**（自动安排在靠柜门位置，最后装柜、最先卸货）。
  - **严格承重与过门校验**：总重实时对标柜型 `Payload / VGM`，超高/超宽件自动给出翻倒、拆分或换柜建议。
- **清晰的 3D / 2D 方向文字标注**：箱面与托盘直接标明 **`纵放` / `横放` / `侧放` / `竖放`**，按面真实宽高比生成清晰贴图，避免视觉误差；支持点击规格高亮或「只看此规格」隔离查看。
- **智能表格导入 Agent（支持任意外贸装箱单）**：
  - **本地交叉验算 Agent（完全离线、零配置）**：自动跳过「示例/说明」表与公司抬头，扫描表头行；用 `T.G.W ÷ G.W.` 验算锁定真正的箱数列（区分 `CTNS` 与总个数 `QTY`）；用 `CBM` 与箱体尺度交叉验算单位（自动将 `cm / m / inch` 换算为 `mm`）；导入前弹出可视化的列映射与前 6 行实时预览确认窗。
  - **可选大模型 AI Agent**：内置 OpenAI 兼容接口设置（支持 DeepSeek、通义千问、智谱 GLM、OpenAI、本地 Ollama），仅发送前 16 行表头样本返回结构化列映射，本地代码精准解析全部数字。
- **离线交付**：导出带规格色块的装柜清单 `.xlsx` 与单文件离线 HTML 装柜报告（0 外链，发给客户/货代双击即看）。

---

## 3 份贴近真实场景的混合基准算例 / Mixed-Load Benchmarks

**[失败案例复盘：344 件全装，为什么仍然偏载？](docs/case-study.md)** 清单 2 的前后半柜载重由 76.9%:23.1% 改善到 **48.9%:51.1%**，仍装入 344/344 件，利用率保持 56.7%。同机复跑两个历史版本，重排和校验带来的代价是历史脚本总耗时中位数从 34.3 增至 75.3 ms。

运行 `node test/benchmark.js`。以下三份自建算例在两种设置下均为一柜全装，`solve` 和 `plan` 返回的首柜均通过 `validateLoad`。脚本逐次核对装入件数和利用率，基线不符或计时异常时以非零状态退出。

| 算例 | 柜型 | 规格数 | 装入 / 需求 | 已装体积 | 体积利用率 | 货重 / VGM | 前后半柜载重（CTU 均合规） |
|---|---|---:|---|---:|---:|---|---|
| 1 · 外贸电气配件 | 40HQ | 29 | 1,694 / 1,694 箱 | 67.58 m³ | **88.5%** | 13,615 / 17,515 kg | 56.7%:43.3% |
| 2 · 机电托盘 + 重型机座 + BCT 抗压 + 最后放急件 | 40HQ | 12 | 330 箱 + 14 托 / 344 件 | 43.27 m³ | **56.7%** | 11,981 / 15,881 kg | **48.9%:51.1%** |
| 3 · 跨境电商异尺寸纸箱 | 20GP | 20 | 477 / 477 箱 | 21.74 m³ | **65.5%** | 3,644 / 5,844 kg | 47.2%:52.8% |

| 算例 | 模式 | 求解 `solve` 单次中位数 ms | 方案生成 `plan` 单次中位数 ms | 合计 ms |
|---|---|---:|---:|---:|
| 1 · 外贸电气 | 默认 | 68.0 | 65.5 | 133.4 |
| 1 · 外贸电气 | 极限 | 63.0 | 63.0 | 126.0 |
| 2 · 机电托盘 | 默认 | 13.1 | 14.2 | 27.3 |
| 2 · 机电托盘 | 极限 | 10.8 | 11.8 | 22.6 |
| 3 · 跨境电商 | 默认 | 14.1 | 13.4 | 27.4 |
| 3 · 跨境电商 | 极限 | 13.8 | 14.3 | 28.1 |

> 实测环境（2026-12-16）：Node v24.24.0，AMD Ryzen 7 5800H with Radeon Graphics，体积优先，极点法固定种子 `20261216`。每份清单在默认（`epExtreme: false`）、极限（`true`）设置下各预热 1 次，再分别跑 5 次取中位数。`plan` **包含内部调用的 `solve`**；合计为两个未舍入中位数之和，再保留一位小数。只生成方案时看 `plan` 列。
>
> 默认和极限的极点法预算分别为 16 轮 / 140 ms 和 64 轮 / 500 ms。三份清单均超过 [220 件上限](src/core/loader.js#L576-L578)，实际均跳过极点搜索，耗时波动不能解释为增加搜索轮数带来的改善。

---

## 内置标准柜型 / Standard Containers

| 柜型 | 内尺寸 L×W×H (mm) | 门尺寸 W×H (mm) | 最大总重 (kg) | 箱自重 (kg) | 可载货重 Payload (kg) |
|---|---|---|---|---|---|
| 20GP | 5898 × 2352 × 2393 | 2340 × 2280 | 30,480 | 2,200 | 28,280 |
| 40GP | 12032 × 2352 × 2393 | 2340 × 2280 | 30,480 | 3,800 | 26,680 |
| 40HQ | 12032 × 2352 × 2698 | 2340 × 2585 | 30,480 | 3,900 | 26,580 |
| 45HC | 13556 × 2352 × 2698 | 2340 × 2585 | 32,500 | 4,800 | 27,700 |

支持「自定义」任意尺寸与载重。

---

## 快速开始 / Quick Start

### 直接使用（Windows 免安装）
前往 [Releases](../../releases) 下载便携版压缩包，解压后双击 `ContainerPack-集装箱装柜仿真-1.0.0.exe` 即可使用，无需安装任何运行环境。

### 本地开发与测试

需要 Node.js 20+。

```bash
# 安装依赖
npm install

# 启动开发版
npm start

# 运行引擎核心与物理校验测试（21 项）
node test/run.js

# 运行 3 份混装基准算例（默认与极限设置，同口径计时并自检）
node test/benchmark.js

# 运行 Excel 智能导入 Agent、.cpkg 工程文件与报告测试
node test/io.test.js

# 运行 Electron 无头端到端验收（15 项含 3D 像素校验）
npx electron test/acceptance.cjs

# 打包 Windows 免安装便携版 exe
npm run dist
```

---

## 目录结构 / Project Structure

```text
electron/
  main.cjs            Electron 主进程窗口与生命周期
  preload.cjs         安全预加载桥（contextIsolation）
  ipc.cjs             文件选择、Excel/报告落盘、AI 表格识别 IPC
  excel-write.cjs     基于 exceljs 的带底色 Excel 写入
  process-guard.cjs   EPIPE / 异常日志保护
src/
  index.html          主界面与智能导入 / 一键托盘化 / AI 设置弹窗
  styles.css          浅色中性风界面样式
  app.js              前端交互主控
  core/
    loader.js         3D 空间切分 + 16 轮多起点极点法 3D 求解器、多柜拆分、校验
    physics.js        纸箱抗压载荷传递（BCT）与 3D 质心 / CTU 轴荷计算
    cargo.js          SKU 归一化、真实纸箱打托排布算法
    containers.js     标准柜型库与 VGM / Payload 口径
    settings.js       装载规则与默认口径
    colors.js         基于 uid 的稳定固定色盘
  io/
    excel.js          多格式表格解析、模板与装柜清单数据模型
    import-agent.js   本地数学交叉验算 Agent + 大模型 AI Agent
    project.js        .cpkg 装柜工程文件序列化与解析
    report.js         单文件离线 HTML 报告生成器（含 CTU 重心/轴荷区块）
  render/
    scene3d.js        Three.js 3D 渲染（含真实打托逐箱渲染与箱面方向文字）
    views2d.js        俯视 / 侧视 2D 工程图渲染
test/
  run.js              引擎标尺与多规格/打托/最后放/重货铺底测试
  io.test.js          Excel 导入容错、外贸装箱单 Agent 与报告测试
  acceptance.cjs      Electron 端到端自动验收与截图取证
```

## License

[MIT](./LICENSE)
