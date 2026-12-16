// ============================================================
// benchmark.js —— 3 份混装基准算例（外贸29规格 / 机电托盘混装 / 跨境20规格）
// 运行：node test/benchmark.js
// ============================================================

import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { solve, plan, validateLoad } from '../src/core/loader.js';
import { normalizeContainer } from '../src/core/containers.js';
import { normalizeSkus } from '../src/core/cargo.js';

const c20 = normalizeContainer({ id: '20GP' });
const c40HQ = normalizeContainer({ id: '40HQ' });

// 清单 1：外贸电气配件 29 规格混装（40HQ，cm×10 → mm，共 1,694 箱）
const LIST_1_ELECTRICAL_29 = normalizeSkus([
  { name: 'EL-01', l: 540, w: 375, h: 240, weight: 8.2,  qty: 50 },
  { name: 'EL-02', l: 540, w: 340, h: 295, weight: 8.3,  qty: 50 },
  { name: 'EL-03', l: 485, w: 380, h: 247, weight: 7.5,  qty: 50 },
  { name: 'EL-04', l: 550, w: 295, h: 330, weight: 6.5,  qty: 84 },
  { name: 'EL-05', l: 510, w: 345, h: 370, weight: 15.0, qty: 50 },
  { name: 'EL-06', l: 515, w: 365, h: 325, weight: 10.8, qty: 84 },
  { name: 'EL-07', l: 515, w: 450, h: 250, weight: 9.5,  qty: 67 },
  { name: 'EL-08', l: 470, w: 295, h: 195, weight: 4.5,  qty: 100 },
  { name: 'EL-09', l: 465, w: 410, h: 370, weight: 10.0, qty: 50 },
  { name: 'EL-10', l: 470, w: 400, h: 285, weight: 6.8,  qty: 67 },
  { name: 'EL-11', l: 455, w: 320, h: 360, weight: 5.0,  qty: 100 },
  { name: 'EL-12', l: 510, w: 460, h: 240, weight: 6.0,  qty: 84 },
  { name: 'EL-13', l: 405, w: 385, h: 380, weight: 15.5, qty: 100 },
  { name: 'EL-14', l: 540, w: 540, h: 250, weight: 15.0, qty: 20 },
  { name: 'EL-15', l: 485, w: 485, h: 295, weight: 10.0, qty: 50 },
  { name: 'EL-16', l: 590, w: 530, h: 200, weight: 13.0, qty: 20 },
  { name: 'EL-17', l: 445, w: 295, h: 320, weight: 3.2,  qty: 34 },
  { name: 'EL-18', l: 450, w: 330, h: 160, weight: 3.5,  qty: 40 },
  { name: 'EL-19', l: 625, w: 434, h: 259, weight: 8.3,  qty: 13 },
  { name: 'EL-20', l: 640, w: 434, h: 356, weight: 8.0,  qty: 10 },
  { name: 'EL-21', l: 620, w: 434, h: 231, weight: 6.0,  qty: 20 },
  { name: 'EL-22', l: 640, w: 434, h: 356, weight: 6.0,  qty: 10 },
  { name: 'EL-23', l: 240, w: 250, h: 230, weight: 5.78, qty: 40 },
  { name: 'EL-24', l: 430, w: 220, h: 115, weight: 6.73, qty: 51 },
  { name: 'EL-25', l: 290, w: 220, h: 114.5, weight: 5.7, qty: 50 },
  { name: 'EL-26', l: 260, w: 260, h: 130, weight: 9.0,  qty: 100 },
  { name: 'EL-27', l: 260, w: 260, h: 130, weight: 7.4,  qty: 100 },
  { name: 'EL-28', l: 260, w: 260, h: 130, weight: 6.8,  qty: 100 },
  { name: 'EL-29', l: 260, w: 260, h: 130, weight: 7.6,  qty: 100 },
]);

// 清单 2：机电托盘 + 重型机座 + 轻泡纸箱 12 规格混装（40HQ，含抗压 BCT 与最后放急件）
const LIST_2_INDUSTRIAL_12 = normalizeSkus([
  { name: '整托电机A', l: 1100, w: 900, h: 850, weight: 320, qty: 6, maxStack: 2, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
  { name: '整托控制柜B', l: 1150, w: 950, h: 1000, weight: 280, qty: 4, maxStack: 2, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
  { name: '打托阀体C', l: 550, w: 450, h: 350, weight: 18, qty: 4, maxStack: 4, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
  { name: '重型铸铁座', l: 900, w: 650, h: 520, weight: 420, qty: 6, maxStack: 1, mustBottom: true },
  { name: '重型减速机', l: 750, w: 580, h: 480, weight: 260, qty: 8, maxStack: 1, mustBottom: true },
  { name: '标准配件箱1', l: 600, w: 400, h: 400, weight: 16, qty: 60, maxStack: 5, maxLoadKg: 80 },
  { name: '标准配件箱2', l: 520, w: 380, h: 340, weight: 12, qty: 70, maxStack: 6, maxLoadKg: 75 },
  { name: '线束轻泡箱', l: 680, w: 460, h: 380, weight: 7.5, qty: 50, maxStack: 6, maxLoadKg: 45 },
  { name: '仪表脆弱箱', l: 420, w: 340, h: 300, weight: 6.2, qty: 40, maxStack: 4, maxLoadKg: 25 },
  { name: '密封件小箱', l: 360, w: 280, h: 240, weight: 5.0, qty: 60, maxStack: 8 },
  { name: '说明书资料箱', l: 400, w: 300, h: 250, weight: 9.0, qty: 20, maxStack: 5 },
  { name: '港口急提备件', l: 500, w: 400, h: 350, weight: 14, qty: 16, maxStack: 4, loadLast: true },
]);

// 清单 3：跨境电商 20 规格异尺寸混装（20GP，20 种完全不同长宽高）
const LIST_3_ECOMMERCE_20 = normalizeSkus([
  { name: 'EC-01', l: 620, w: 440, h: 420, weight: 14.5, qty: 18 },
  { name: 'EC-02', l: 580, w: 410, h: 360, weight: 12.0, qty: 20 },
  { name: 'EC-03', l: 540, w: 390, h: 320, weight: 10.5, qty: 22 },
  { name: 'EC-04', l: 510, w: 360, h: 350, weight: 11.2, qty: 20 },
  { name: 'EC-05', l: 490, w: 380, h: 290, weight: 8.8,  qty: 24 },
  { name: 'EC-06', l: 470, w: 340, h: 310, weight: 9.2,  qty: 25 },
  { name: 'EC-07', l: 450, w: 320, h: 280, weight: 7.6,  qty: 26 },
  { name: 'EC-08', l: 430, w: 350, h: 260, weight: 6.9,  qty: 24 },
  { name: 'EC-09', l: 410, w: 300, h: 270, weight: 6.5,  qty: 28 },
  { name: 'EC-10', l: 390, w: 290, h: 250, weight: 5.8,  qty: 30 },
  { name: 'EC-11', l: 650, w: 480, h: 390, weight: 16.0, qty: 12 },
  { name: 'EC-12', l: 600, w: 420, h: 340, weight: 13.5, qty: 15 },
  { name: 'EC-13', l: 560, w: 370, h: 300, weight: 9.8,  qty: 18 },
  { name: 'EC-14', l: 520, w: 400, h: 280, weight: 8.4,  qty: 20 },
  { name: 'EC-15', l: 480, w: 330, h: 240, weight: 6.2,  qty: 24 },
  { name: 'EC-16', l: 440, w: 310, h: 220, weight: 5.5,  qty: 26 },
  { name: 'EC-17', l: 400, w: 280, h: 210, weight: 4.9,  qty: 28 },
  { name: 'EC-18', l: 360, w: 260, h: 200, weight: 4.2,  qty: 30 },
  { name: 'EC-19', l: 340, w: 240, h: 190, weight: 3.8,  qty: 32 },
  { name: 'EC-20', l: 320, w: 230, h: 180, weight: 3.2,  qty: 35 },
]);

const CASES = [
  { title: '清单1 · 外贸电气配件 29 规格混装', container: c40HQ, skus: LIST_1_ELECTRICAL_29, pieces: 1694, usePct: '88.5' },
  { title: '清单2 · 机电托盘+重货+BCT+最后放 12 规格', container: c40HQ, skus: LIST_2_INDUSTRIAL_12, pieces: 344, usePct: '56.7' },
  { title: '清单3 · 跨境电商 20 规格异尺寸混装', container: c20, skus: LIST_3_ECOMMERCE_20, pieces: 477, usePct: '65.5' },
];
const RUNS = 5;
const percent = (ratio) => (ratio * 100).toFixed(1);

function median(samples) {
  return samples.sort((left, right) => left - right)[Math.floor(samples.length / 2)];
}

function benchmark(tc, epExtreme) {
  const mode = epExtreme ? '极限' : '默认';
  const input = { container: tc.container, skus: tc.skus, settings: { objective: 'volume', epExtreme } };
  const solveTimes = [];
  const planTimes = [];
  let best;
  solve(input);
  plan(input);
  for (let run = 1; run <= RUNS; run++) {
    const start = performance.now();
    const solution = solve(input);
    const split = performance.now();
    const result = plan(input);
    const end = performance.now();
    solveTimes.push(split - start);
    planTimes.push(end - split);

    const label = `${tc.title} ${mode} 第 ${run} 次`;
    best = solution.best;
    assert.equal(result.totalContainers, 1, `${label} plan 柜数`);
    for (const [method, candidate] of [['solve', best], ['plan', result.containers[0].best]]) {
      assert.equal(candidate.totalPieces, tc.pieces, `${label} ${method} 装入件数`);
      assert.equal(percent(candidate.volumeUse), tc.usePct, `${label} ${method} 利用率`);
      assert.ok(validateLoad({ ...input, candidate }).ok, `${label} ${method} 校验失败`);
    }
  }

  const solveMs = median(solveTimes);
  const planMs = median(planTimes);
  const totalMs = solveMs + planMs;
  for (const [column, value] of Object.entries({ solveMs, planMs, totalMs })) {
    assert.ok(Number.isFinite(value) && value > 0, `${tc.title} ${mode} ${column}=${value}`);
  }
  const { frontPct, rearPct, ctuOk } = best.balance;
  console.log(`${mode} | ${solveMs.toFixed(1)} | ${planMs.toFixed(1)} | ${totalMs.toFixed(1)} | ${best.totalPieces} 件 | ${percent(best.volumeUse)}% | ${percent(frontPct)}%:${percent(rearPct)}% | ${ctuOk ? '合规' : '偏载提醒'} | ${best.strategyLabel}`);
  console.log(`  ${best.cartonCount} 箱 + ${best.palletUnits} 托，${best.loadedVolume.toFixed(2)} m³，货重 / VGM ${Math.round(best.cargoWeight)} / ${Math.round(best.grossWeight)} kg，1 柜全装，校验 PASS`);
}

console.log(`ContainerPack | Node ${process.version} | CPU ${cpus()[0].model.trim()} | 极点法种子 20261216`);
console.log('三份清单均超过 220 件，跳过极点法；两种设置的耗时差不能归因于搜索轮数。');
console.log(`每个算例、每种模式各预热 1 次，正式 ${RUNS} 次。plan 包含内部 solve；合计为两列中位数之和（先相加再四舍五入）。`);
for (const tc of CASES) {
  const demand = tc.skus.reduce((sum, sku) => sum + sku.qty, 0);
  assert.equal(demand, tc.pieces, `${tc.title} 需求基线`);
  console.log(`\n【${tc.title}】${tc.container.id}，需求 ${demand} 件`);
  console.log('模式 | 求解 solve 单次中位数 ms | 方案生成 plan 单次中位数 ms | 合计 ms | 装入 | 利用率 | 前后载重 | CTU | 策略');
  for (const epExtreme of [false, true]) benchmark(tc, epExtreme);
}
console.log('\n自检 PASS：两种模式的计时、装入件数、利用率及约束校验均通过。');
