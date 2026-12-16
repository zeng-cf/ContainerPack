# 清单 2 复盘：344 件全部装下，为什么仍有偏载提醒？

## ① 失败现象：装得下，重量却集中在柜头

同一个 40HQ 内有 330 箱和 14 托。旧版把 76.9% 的货重放在前半柜。几何与承重校验通过，软件的 CTU 偏载检查却报警。这是一次可复现的求解失败，输入是自建基准，未使用客户原始数据。

实测检出了 `6cb5a9a`（`3b6d90c^`）和 `3b6d90c`。当前 `main` 历史中对应的提交是 [06eb8fd](https://github.com/zeng-cf/ContainerPack/commit/06eb8fd53fffed4b2af1c544f945c93bf24804e7) 与 [a3a11ec](https://github.com/zeng-cf/ContainerPack/commit/a3a11ecd548364dc5452b672c3429f070be2563c)，修复前、后的 Git tree 分别相同（`e25e7e2`、`c10702d`）。两版 `test/benchmark.js` 的 blob 均为 `c77b1e8`。

在仓库根目录运行以下 PowerShell 命令。新克隆可直接使用 `main` 上的等价提交；若本地保留了原提交，可将 `$fix` 改为 `3b6d90c`。

```powershell
$fix = 'a3a11ec'
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$before = Join-Path $root 'before'
$after = Join-Path $root 'after'
git worktree add --detach $before "${fix}^"
git worktree add --detach $after $fix
foreach ($round in 0..5) {
  foreach ($dir in @($before, $after)) {
    Push-Location $dir
    try {
      Write-Output "round=$round $dir"
      node test/benchmark.js | Select-String '【清单2' -Context 0,5
    } finally { Pop-Location }
  }
}
git worktree remove $before
git worktree remove $after
```

修复前第 1 次正式运行的原始输出（节选）：

```text
【清单2 · 机电托盘+重货+BCT+最后放 12 规格】（40HQ，12 规格，总需求 344 件）
  首柜装入：344 件（箱 330 / 托 14）｜体积 43.27 m³（利用率 56.7%）
  首柜货重：11981 kg（VGM 15881 kg / 上限 30480 kg）
  重心/CTU：(3849, 1125, 845) 前后 76.9%:23.1%｜CTU合规=偏载提醒
  多柜拆分：共 1 柜（各柜件数 344）｜剩余未装 0 件
  最优策略：墙式装载（柜头→柜门）｜校验=PASS｜总耗时=34.3 ms
```

## ② 根因：能识别偏载，不能调整已经排好的货物

旧版 `src/core/loader.js` 的[墙式策略（L23–25）](https://github.com/zeng-cf/ContainerPack/blob/06eb8fd53fffed4b2af1c544f945c93bf24804e7/src/core/loader.js#L23-L25)从柜头向柜门选空间。[`packVariant`（L231–248）](https://github.com/zeng-cf/ContainerPack/blob/06eb8fd53fffed4b2af1c544f945c93bf24804e7/src/core/loader.js#L231-L248)优先安排置底货、托盘和重货，急件留到最后。这样能满足局部堆叠要求，却容易让重货集中在小 X 的一端。

[`solve`（L727–737）](https://github.com/zeng-cf/ContainerPack/blob/06eb8fd53fffed4b2af1c544f945c93bf24804e7/src/core/loader.js#L727-L737)直接使用落位结果。[`comparator`（L679–686）](https://github.com/zeng-cf/ContainerPack/blob/06eb8fd53fffed4b2af1c544f945c93bf24804e7/src/core/loader.js#L679-L686)在体积和件数相同后才比较 CTU 等指标，只能从已有候选中挑选。`validateLoad` 通过也不等于 `computeBalance().ctuOk` 为真。

## ③ 改了什么：在保留装入量的前提下重新分配重量

`3b6d90c` 增加了 `balance` 策略（地面先试轻货），并在极点候选的件数、体积相近时引入重心惩罚项。对已有落位，[`optimizeBalance`（L656–723）](https://github.com/zeng-cf/ContainerPack/blob/a3a11ecd548364dc5452b672c3429f070be2563c/src/core/loader.js#L656-L723)把常规货和最后放货分开，按 X 投影合并为独立分段。常规段尝试倒序、轻段优先、重段居中，最后放段仍排在末尾；必要时沿 Y 横向镜像抵消左右偏载。只有偏载评分改善且 `validateLoad` 通过，才用重排方案替换当前方案。代价是额外的重排和校验。清单 2 超过极点法上限，两版胜出的都是墙式策略，这次改善来自墙式落位后的重排。

## ④ 相同条件下改善多少

2026-12-16，同一台 AMD Ryzen 7 5800H with Radeon Graphics，Node v24.24.0，体积优先。两版极点法种子同为 `20261216`，本例不进入随机搜索。各先试跑一次，再交替执行 5 次 `node test/benchmark.js`，每次独立启动 Node。下表取清单 2 的中位数，件数、重心和利用率各版 5 次均一致。

| 版本 | 装入 / 需求 | 货物重心 X/Y/Z（mm） | 前半柜 : 后半柜货重 | CTU 提醒 | 利用率 | 历史脚本总耗时中位数 |
|---|---:|---|---|---|---:|---:|
| 修复前 `6cb5a9a` | 344 / 344 | 3849 / 1125 / 845 | 76.9%:23.1% | 偏载 | 56.7% | 34.3 ms |
| 修复后 `3b6d90c` | 344 / 344 | 5930 / 1175 / 845 | 48.9%:51.1% | 合规 | 56.7% | 75.3 ms |

相对前半柜理想占比 50%，绝对偏差从 26.9 降到 1.1 个百分点，减少 **25.8 个百分点**。货物纵向重心距离柜中线（6016 mm）从 2167 mm 缩短到 86 mm。全装和利用率不变，耗时中位数增加 **41.0 ms**。

原始耗时（ms）：修复前 `34.3, 39.5, 32.9, 31.8, 51.5`；修复后 `75.3, 73.7, 75.3, 80.8, 69.7`。两边历史脚本都计一次 `solve` 加一次完整 `plan`（含内部求解），取每次总耗时的中位数。这个历史对照只比较修复前后，不能与 [README 的新基准](../README.md#3-份贴近真实场景的混合基准算例--mixed-load-benchmarks)直接比较，后者在同一进程分别取两列中位数再相加。

## ⑤ 还没解决什么

- **最优性**：启发式搜索没有给出所需柜数等目标的最优性下界，也没有可报告的最优性差距（gap）。
- **轴荷**：[简支梁模型](../src/core/physics.js#L132-L151)把箱体自重集中在中点，未模拟实际自重分布和多轴组合。半柜载重比也不是车轴载荷比。
- **剩余空间**：已装完全部 344 件，43.27 m³ 只占柜容的 56.7%。托盘、BCT 和最后放会限制可用布局；在这份固定货单上，重排不会增加货物体积，也不能把空余体积全部归因于约束。
- **数据来源**：这是自建算例上的真实失败，不能代表客户原始订单的改善幅度。
- **极点法预算**：当前代码在需求超过 220 件或有效规格不足 2 种时跳过极点法；其余场景仍受默认 16 轮 / 140 ms、极限 64 轮 / 500 ms 的时间窗和轮数限制。
