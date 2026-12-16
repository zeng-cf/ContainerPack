/**
 * ContainerPack — 界面主控（契约 §7 / §10 / §11 / §12 / §18）
 * core / io / ui 模块并行编写，全部动态 import + 失败兜底：模块缺失时界面仍可打开并给中文提示。
 * 测试钩子挂在 window.__containerpack（隐形，不在界面显示）。
 */
import { createScene3D } from './render/scene3d.js'
import { createViews2D } from './render/views2d.js'
import { colorMap } from './core/colors.js'

/* ---------------- 本地兜底常量（core 缺失时使用，口径与 §1 / §2 一致） ---------------- */

const CONTAINER_PRESETS_FALLBACK = [
  { id: '20GP', name: '20 尺标准柜（20GP）', inner: { l: 5898, w: 2352, h: 2393 }, door: { w: 2340, h: 2280 }, maxGross: 30480, tare: 2200, payload: 28280, note: '' },
  { id: '40GP', name: '40 尺标准柜（40GP）', inner: { l: 12032, w: 2352, h: 2393 }, door: { w: 2340, h: 2280 }, maxGross: 30480, tare: 3800, payload: 26680, note: '' },
  { id: '40HQ', name: '40 尺高柜（40HQ）', inner: { l: 12032, w: 2352, h: 2698 }, door: { w: 2340, h: 2585 }, maxGross: 30480, tare: 3900, payload: 26580, note: '' },
  { id: '45HC', name: '45 尺高柜（45HC）', inner: { l: 13556, w: 2352, h: 2698 }, door: { w: 2340, h: 2585 }, maxGross: 32500, tare: 4800, payload: 27700, note: '内陆拖车常需超限许可，部分航线不收；订舱前先确认。' }
]

const PALLET_PRESETS_FALLBACK = [
  { id: 'P1200', label: '1200×1000', l: 1200, w: 1000, h: 150, weight: 25 },
  { id: 'P1100', label: '1100×1100', l: 1100, w: 1100, h: 150, weight: 25 }
]

const DEFAULT_SETTINGS_FALLBACK = {
  gapPart: 0, gapWall: 0, gapLayer: 0, topReserve: 50, doorReserve: 30,
  strategy: 'auto', orientationMode: 'all', fixedOrientation: 0,
  doorSide: 'right', usePayload: true, bearingRatio: 0.6, maxContainers: 8,
  objective: 'count', mixPallet: true, heavyBottom: true, allowTipping: true
}

const LIMIT_LABEL = { weight: '承重超限', space: '空间已满', height: '高度超限', stack: '可堆层数超限', door: '过门受限' }

/* ---------------- 状态 ---------------- */

const state = {
  container: null,
  skus: [],
  settings: null,
  candidates: [],
  best: null,
  bestByCount: null,
  bestByVolume: null,
  doorIssues: [],
  notes: [],
  plan: null,
  validation: { ok: true, errors: [] },
  validationCache: new Map(),
  // §18.5 筛选态：filterKey = sku.code；onlyThis = true 时其余件隐藏（不渲染）
  filterKey: null,
  onlyThis: false,
  showOrientLabel: true,
  activeTab: '3d',
  activeCandidateId: null,
  activeContainer: 0,
  colorMap: {},
  sortKey: 'totalPieces',
  sortDir: -1
}

const mods = {
  containers: null, settings: null, cargo: null, colors: null, loader: null,
  report: null, excel: null, helpdoc: null
}

let scene3d = null
let views2d = null
let toastTimer = null

/* ---------------- DOM ---------------- */

const $ = (id) => document.getElementById(id)
const els = {
  preset: $('container-preset'),
  innerL: $('cf-inner-l'), innerW: $('cf-inner-w'), innerH: $('cf-inner-h'),
  doorW: $('cf-door-w'), doorH: $('cf-door-h'),
  maxGross: $('cf-maxgross'), tare: $('cf-tare'), payload: $('cf-payload'),
  note: $('container-note'),
  skuList: $('sku-list'),
  gapPart: $('st-gap-part'), gapWall: $('st-gap-wall'), gapLayer: $('st-gap-layer'),
  topReserve: $('st-top-reserve'), doorReserve: $('st-door-reserve'), bearing: $('st-bearing'),
  usePayload: $('st-use-payload'), mixPallet: $('st-mix-pallet'), heavyBottom: $('st-heavy-bottom'),
  doorSide: $('st-door-side'), objective: $('st-objective'),
  run: $('btn-run'), runTop: $('btn-run-top'),
  addRow: $('btn-add-row'), importExcel: $('btn-import-excel'), template: $('btn-template'),
  alert: $('alert-bar'), notesLine: $('notes-line'),
  mCartons: $('m-cartons'), mPallets: $('m-pallets'), mContainers: $('m-containers'), mWeight: $('m-weight'),
  mVolume: $('m-volume'), mFloor: $('m-floor'), mStack: $('m-stack'), mLimit: $('m-limit'),
  dualBest: $('dual-best'), btnBestCount: $('btn-best-count'), btnBestVolume: $('btn-best-volume'),
  dualCountMain: $('dual-count-main'), dualCountSub: $('dual-count-sub'),
  dualVolumeMain: $('dual-volume-main'), dualVolumeSub: $('dual-volume-sub'),
  palletPanel: $('pallet-panel'), palletSummary: $('pallet-summary'), palletBody: $('pallet-body'),
  splitPanel: $('split-panel'), splitList: $('split-list'), splitSummary: $('split-summary'), splitRemaining: $('split-remaining'),
  stage3d: $('stage3d'), canvasTop: $('canvas-top'), canvasSide: $('canvas-side'),
  compareCard: $('compare-card'), compareBody: $('compare-body'),
  helpModal: $('help-modal'), helpBody: $('help-body'), btnHelp: $('btn-help'),
  toast: $('toast'),
  swOrientLabel: $('sw-orient-label'), swOnly: $('sw-only'), btnFilterClear: $('btn-filter-clear'), cargoLegend: $('cargo-legend')
}

/* ---------------- 工具 ---------------- */

function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function clone(v) { return JSON.parse(JSON.stringify(v ?? null)) }

function fmt(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return Math.round(Number(v)).toLocaleString('zh-CN')
}

function pct(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  return (Number(v) * 100).toFixed(1) + '%'
}

function limitLabel(r) { return r ? (LIMIT_LABEL[r] || r) : '无' }

function errMsg(e) { return e && e.message ? e.message : String(e) }

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function toast(msg) {
  els.toast.textContent = msg
  els.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { els.toast.hidden = true }, 3600)
}

/* ---------------- 模块加载（动态 import + 兜底） ---------------- */

async function loadOnce(name, path) {
  if (mods[name] !== undefined && mods[name] !== null) return mods[name]
  try {
    mods[name] = await import(path)
  } catch (e) {
    mods[name] = null
    console.warn(`[ContainerPack] 模块 ${name} 未加载：`, errMsg(e))
  }
  return mods[name]
}

async function loadCore() {
  const [containers, settings, cargo, colors, loader] = await Promise.all([
    loadOnce('containers', './core/containers.js'),
    loadOnce('settings', './core/settings.js'),
    loadOnce('cargo', './core/cargo.js'),
    loadOnce('colors', './core/colors.js'),
    loadOnce('loader', './core/loader.js')
  ])
  return { containers, settings, cargo, colors, loader }
}

/* ---------------- 归一化兜底 ---------------- */

function normalizeContainerFallback(c) {
  const inner = { l: num(c.inner?.l, 0), w: num(c.inner?.w, 0), h: num(c.inner?.h, 0) }
  const door = { w: num(c.door?.w, 0), h: num(c.door?.h, 0) }
  const maxGross = num(c.maxGross, 0)
  const tare = num(c.tare, 0)
  const payload = c.payload != null ? num(c.payload, maxGross - tare) : maxGross - tare
  return { id: c.id || 'CUSTOM', name: c.name || '自定义柜', inner, door, maxGross, tare, payload, note: c.note || '' }
}

function normalizeSkuFallback(s, i) {
  const size = s.size || {}
  return {
    uid: s.uid ?? i + 1,
    code: String(s.code || ('u' + (i + 1))),
    name: s.name || '',
    spec: s.spec || '',
    size: { l: num(size.l ?? s.l, 0), w: num(size.w ?? s.w, 0), h: num(size.h ?? s.h, 0) },
    weight: num(s.weight, 0),
    qty: Math.max(0, Math.round(num(s.qty, 0))),
    // 0 / 缺省 = 不限层（归一化为 999，界面显示「不限」）
    maxStack: (() => { const r = num(s.maxStack, 0); return r <= 0 ? 999 : Math.max(1, Math.round(r)) })(),
    mustBottom: !!s.mustBottom,
    palletized: !!s.palletized,
    pallet: s.pallet || null,
    perPallet: s.perPallet || 1
  }
}

function resolveSettingsFallback(s) {
  return {
    ...DEFAULT_SETTINGS_FALLBACK,
    ...s,
    bearingRatio: num(s.bearingRatio, 0.6),
    maxContainers: Math.max(1, Math.round(num(s.maxContainers, 8)))
  }
}

/* ---------------- 表单读写 ---------------- */

function getPreset(id) {
  if (mods.containers?.CONTAINER_PRESETS) {
    return mods.containers.CONTAINER_PRESETS.find((p) => p.id === id) || null
  }
  return CONTAINER_PRESETS_FALLBACK.find((p) => p.id === id) || null
}

function fillPresetForm(preset) {
  if (!preset) { els.note.hidden = true; return }
  els.innerL.value = preset.inner.l
  els.innerW.value = preset.inner.w
  els.innerH.value = preset.inner.h
  els.doorW.value = preset.door.w
  els.doorH.value = preset.door.h
  els.maxGross.value = preset.maxGross
  els.tare.value = preset.tare
  els.payload.value = preset.payload
  if (preset.note) { els.note.textContent = preset.note; els.note.hidden = false }
  else els.note.hidden = true
}

// 把已归一化的柜型 / 口径整体写回表单（runWith 与开始装柜走同一套回填）
function writeContainerForm(ctn) {
  if (!ctn) return
  const known = getPreset(ctn.id)
  els.preset.value = known ? ctn.id : 'CUSTOM'
  els.innerL.value = ctn.inner.l
  els.innerW.value = ctn.inner.w
  els.innerH.value = ctn.inner.h
  els.doorW.value = ctn.door.w
  els.doorH.value = ctn.door.h
  els.maxGross.value = ctn.maxGross
  els.tare.value = ctn.tare
  els.payload.value = ctn.payload
  if (ctn.note) { els.note.textContent = ctn.note; els.note.hidden = false }
  else els.note.hidden = true
}

function writeSettingsForm(st) {
  if (!st) return
  // 数值框即使为 0 也要显式写入 "0"，不能留空串
  els.gapPart.value = st.gapPart ?? 0
  els.gapWall.value = st.gapWall ?? 0
  els.gapLayer.value = st.gapLayer ?? 0
  els.topReserve.value = st.topReserve ?? 50
  els.doorReserve.value = st.doorReserve ?? 30
  els.bearing.value = st.bearingRatio ?? 0.6
  els.usePayload.checked = st.usePayload !== false
  if (els.mixPallet) els.mixPallet.checked = st.mixPallet !== false
  if (els.heavyBottom) els.heavyBottom.checked = st.heavyBottom !== false
  els.doorSide.value = st.doorSide === 'left' ? 'left' : 'right'
  if (els.objective) els.objective.value = st.objective === 'volume' ? 'volume' : 'count'
}

// 计算落完 state 后，把柜型 / 清单 / 规则回填成本次实际入参，避免界面与方案对不上
function syncFormToState() {
  writeContainerForm(state.container)
  writeSettingsForm(state.settings)
  renderSkuTable()
}

function readContainerForm() {
  const preset = getPreset(els.preset.value)
  return {
    id: els.preset.value,
    name: preset?.name || '自定义柜',
    inner: {
      l: num(els.innerL.value, preset?.inner.l || 0),
      w: num(els.innerW.value, preset?.inner.w || 0),
      h: num(els.innerH.value, preset?.inner.h || 0)
    },
    door: {
      w: num(els.doorW.value, preset?.door.w || 0),
      h: num(els.doorH.value, preset?.door.h || 0)
    },
    maxGross: num(els.maxGross.value, preset?.maxGross || 0),
    tare: num(els.tare.value, preset?.tare || 0),
    payload: num(els.payload.value, preset?.payload || 0),
    note: preset?.note || ''
  }
}

function readSettingsForm() {
  return {
    gapPart: num(els.gapPart.value, 0),
    gapWall: num(els.gapWall.value, 0),
    gapLayer: num(els.gapLayer.value, 0),
    topReserve: num(els.topReserve.value, 50),
    doorReserve: num(els.doorReserve.value, 30),
    strategy: 'auto',
    orientationMode: 'all',
    fixedOrientation: 0,
    doorSide: els.doorSide.value,
    usePayload: els.usePayload.checked,
    mixPallet: els.mixPallet ? els.mixPallet.checked : true,
    heavyBottom: els.heavyBottom ? els.heavyBottom.checked : true,
    objective: els.objective ? els.objective.value : 'count',
    bearingRatio: num(els.bearing.value, 0.6),
    maxContainers: 8
  }
}

function seedDefaultSkus() {
  if (state.skus.length) return
  state.skus = [normalizeSkuFallback({
    code: 'u1', name: '纸箱 A', spec: '600×400×400',
    size: { l: 600, w: 400, h: 400 }, weight: 12, qty: 300,
    maxStack: 5, mustBottom: false, palletized: false, pallet: null
  }, 0)]
}

/* ---------------- SKU 标签与表格 ---------------- */

// §18.1 显示标签：序号 + 品名；品名空用规格兜底；两者都空用「未命名」。内部键 code 不上界面。
function labelFor(sku, idx) {
  if (mods.cargo?.skuLabel) {
    try { return mods.cargo.skuLabel(sku, idx) } catch { /* 回退本地 */ }
  }
  const name = String(sku?.name || '').trim()
  const spec = String(sku?.spec || '').trim()
  const base = name || spec || '未命名'
  return `${(idx ?? 0) + 1} ${base}`
}

function colorOf(code) { return state.colorMap[code] || '#9ca3af' }

function syncSpec(sku) {
  sku.spec = `${sku.size.l}×${sku.size.w}×${sku.size.h}`
}

// 卡片内的文本字段（标签在上、输入框在下）；sizeClass 控制最小宽度档位
function skuTextField(sku, field, caption, afterSync, sizeClass) {
  const label = document.createElement('label')
  label.className = 'sku-field' + (sizeClass ? ' ' + sizeClass : '')
  label.textContent = caption
  const input = document.createElement('input')
  input.type = 'text'
  input.value = sku[field] ?? ''
  input.addEventListener('input', () => {
    sku[field] = input.value
    if (afterSync) syncSpec(sku)
  })
  label.appendChild(input)
  return label
}

function skuNumField(sku, field, owner, caption, sizeClass) {
  const label = document.createElement('label')
  label.className = 'sku-field' + (sizeClass ? ' ' + sizeClass : '')
  label.textContent = caption
  const input = document.createElement('input')
  input.type = 'number'
  input.step = '1'
  input.value = owner(sku)[field] ?? 0
  input.addEventListener('input', () => {
    owner(sku)[field] = num(input.value, 0)
    if (owner(sku) === sku.size) syncSpec(sku)
  })
  label.appendChild(input)
  return label
}

// 可堆层数：999（0/缺省归一化后的「不限层」）界面显示「不限」；清空或填 0 视为不限
function stackField(sku) {
  const label = document.createElement('label')
  label.className = 'sku-field f-stack'
  const cap = document.createElement('span')
  cap.textContent = '可堆层数'
  const input = document.createElement('input')
  input.type = 'number'
  input.step = '1'
  if (sku.maxStack >= 999) {
    input.placeholder = '不限'
    input.value = ''
  } else {
    input.value = sku.maxStack
  }
  input.addEventListener('input', () => {
    const v = num(input.value, 0)
    sku.maxStack = v <= 0 ? 999 : Math.max(1, Math.floor(v))
  })
  label.append(cap, input)
  return label
}

// 数量字段：默认「箱数」；勾选托盘化后自动变「托数」
function qtyField(sku, captionEl) {
  const label = document.createElement('label')
  label.className = 'sku-field f-num'
  const cap = document.createElement('span')
  cap.className = 'qty-caption'
  cap.textContent = sku.palletized ? '托数' : '箱数'
  const input = document.createElement('input')
  input.type = 'number'
  input.step = '1'
  input.value = sku.qty ?? 0
  input.addEventListener('input', () => { sku.qty = num(input.value, 0) })
  label.append(cap, input)
  captionEl.current = cap
  return label
}

const origCartonsMap = new Map() // uid -> 换算前的原始箱数（取消托盘化时自动还原）

function updatePalletizeAllBtn() {
  const btn = $('btn-palletize-all')
  if (!btn) return
  const allPal = state.skus.length > 0 && state.skus.every((s) => s.palletized)
  btn.textContent = allPal ? '托盘批量设置' : '一键托盘化'
}

function openBatchPalletModal() {
  if (!state.skus.length) return toast('货物清单为空')
  $('batch-pallet-modal').hidden = false
}
function closeBatchPalletModal() { $('batch-pallet-modal').hidden = true }

async function applyBatchPalletize() {
  if (!state.skus.length) return
  const pl = Math.max(100, num($('bp-l').value, 1200))
  const pw = Math.max(100, num($('bp-w').value, 1000))
  const ph = Math.max(0, num($('bp-h').value, 150))
  const pWeight = Math.max(0, num($('bp-weight').value, 25))
  const pLayers = Math.max(0, Math.floor(num($('bp-layers').value, 0)))
  const convertQty = $('bp-convert-qty').checked
  const palletObj = { id: 'CUSTOM', label: `${pl}×${pw}`, l: pl, w: pw, h: ph, weight: pWeight }

  let totalPallets = 0
  for (const sku of state.skus) {
    const wasPallet = !!sku.palletized
    sku.palletized = true
    sku.pallet = { ...palletObj }
    sku.palletLayers = pLayers
    if (convertQty) {
      // 记住原始箱数（若此前已换算过，以原始箱数为准重新换算）
      const baseCartons = wasPallet && origCartonsMap.has(sku.uid)
        ? origCartonsMap.get(sku.uid)
        : sku.qty
      if (!wasPallet) origCartonsMap.set(sku.uid, sku.qty)
      const perPal = mods.cargo?.palletLayoutOf
        ? Math.max(1, mods.cargo.palletLayoutOf(sku).cartonsPerPallet)
        : 1
      sku.qty = Math.max(1, Math.ceil(baseCartons / perPal))
    }
    totalPallets += sku.qty
  }
  closeBatchPalletModal()
  renderSkuTable()
  await runWith()
  toast(`已将 ${state.skus.length} 种货物全部托盘化（共 ${totalPallets} 托）并完成装柜计算`)
}

async function applyBatchUnpalletize() {
  if (!state.skus.length) return
  for (const sku of state.skus) {
    sku.palletized = false
    sku.pallet = null
    sku.palletLayers = 0
    if (origCartonsMap.has(sku.uid)) {
      sku.qty = origCartonsMap.get(sku.uid)
      origCartonsMap.delete(sku.uid)
    }
  }
  closeBatchPalletModal()
  renderSkuTable()
  await runWith()
  toast(`已取消全部 ${state.skus.length} 种货物的托盘化并恢复散箱装柜`)
}

function renderSkuTable() {
  els.skuList.innerHTML = ''
  updatePalletizeAllBtn()
  state.skus.forEach((sku, idx) => {
    const code = sku.code
    const selected = state.filterKey === code
    const card = document.createElement('div')
    card.className = 'sku-card' + (selected ? ' selected' : '')
    card.dataset.uid = sku.uid ?? ''

    // 卡片头：色块 + 删除 + 筛选徽章
    const head = document.createElement('div')
    head.className = 'sku-card-head'
    const sw = document.createElement('button')
    sw.type = 'button'
    sw.className = 'sku-swatch swatch'
    sw.style.background = colorOf(code)
    sw.title = labelFor(sku, idx)
    sw.addEventListener('click', (e) => { e.stopPropagation(); selectSku(code) })
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'btn-ghost sku-remove'
    del.textContent = '删'
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteSku(idx) })
    head.appendChild(sw)
    head.appendChild(del)
    if (selected) {
      const badge = document.createElement('span')
      badge.className = 'filter-badge'
      badge.textContent = state.onlyThis ? '只看此规格' : '已筛选'
      head.appendChild(badge)
    }
    card.appendChild(head)

    // 行1：品名（已移除无用的规格输入框，规格由长×宽×高自动派生）
    const row1 = document.createElement('div')
    row1.className = 'sku-row r1'
    row1.appendChild(skuTextField(sku, 'name', '品名', false, 'f-name'))
    card.appendChild(row1)

    // 行2：长 / 宽 / 高 / 单件重 / 箱数(托数)
    const row2 = document.createElement('div')
    row2.className = 'sku-row r2'
    row2.appendChild(skuNumField(sku, 'l', (s) => s.size, '长(mm)', 'f-size'))
    row2.appendChild(skuNumField(sku, 'w', (s) => s.size, '宽(mm)', 'f-size'))
    row2.appendChild(skuNumField(sku, 'h', (s) => s.size, '高(mm)', 'f-size'))
    row2.appendChild(skuNumField(sku, 'weight', (s) => s, '单件重(kg)', 'f-num'))
    const captionRef = { current: null }
    row2.appendChild(qtyField(sku, captionRef))
    card.appendChild(row2)

    // 行3：可堆层数 / 抗压上限 / 必须置底 / 最后放 / 托盘化
    const row3 = document.createElement('div')
    row3.className = 'sku-row r3'
    row3.appendChild(stackField(sku))
    {
      const lb = document.createElement('label')
      lb.className = 'sku-field f-stack'
      const cap = document.createElement('span')
      cap.textContent = '抗压(kg)'
      const inp = document.createElement('input')
      inp.type = 'number'
      inp.step = '1'
      inp.min = '0'
      inp.placeholder = '不限'
      inp.title = '单箱顶面安全抗压载荷(BCT, kg)，留空表示不限'
      inp.value = sku.maxLoadKg > 0 ? sku.maxLoadKg : ''
      inp.addEventListener('input', () => {
        const v = num(inp.value, 0)
        sku.maxLoadKg = v > 0 ? v : 0
      })
      lb.append(cap, inp)
      row3.appendChild(lb)
    }
    const mustLabel = document.createElement('label')
    mustLabel.className = 'sku-field f-check'
    const mustChk = document.createElement('input')
    mustChk.type = 'checkbox'
    mustChk.checked = !!sku.mustBottom
    mustChk.addEventListener('change', () => { sku.mustBottom = mustChk.checked })
    mustLabel.appendChild(mustChk)
    mustLabel.append('必须置底')
    row3.appendChild(mustLabel)

    const lastLabel = document.createElement('label')
    lastLabel.className = 'sku-field f-check'
    const lastChk = document.createElement('input')
    lastChk.type = 'checkbox'
    lastChk.checked = !!sku.loadLast
    lastChk.title = '优先装在靠柜门位置（最后装柜、最先卸货）'
    lastChk.addEventListener('change', () => { sku.loadLast = lastChk.checked })
    lastLabel.appendChild(lastChk)
    lastLabel.append('最后放')
    row3.appendChild(lastLabel)

    const palLabel = document.createElement('label')
    palLabel.className = 'sku-field f-check'
    const palChk = document.createElement('input')
    palChk.type = 'checkbox'
    palChk.checked = !!sku.palletized
    palChk.classList.add('chk-palletized')
    palLabel.appendChild(palChk)
    palLabel.append('托盘化')
    row3.appendChild(palLabel)
    card.appendChild(row3)

    // 行4：托盘自定义尺寸与自重（勾选托盘化后显示，支持自己填写或点常用预设）
    const palBox = document.createElement('div')
    palBox.className = 'sku-pallet-box'
    palBox.hidden = !sku.palletized
    const palHead = document.createElement('div')
    palHead.className = 'sku-pallet-head'
    const palTitle = document.createElement('span')
    palTitle.textContent = '托盘参数（可自填，可叠托）'
    const palPresets = document.createElement('div')
    palPresets.className = 'sku-pallet-presets'
    const palInputs = {}
    const ensurePallet = () => {
      if (!sku.pallet) sku.pallet = { ...PALLET_PRESETS_FALLBACK[0] }
      return sku.pallet
    }
    const syncPalletInputs = () => {
      const p = ensurePallet()
      palInputs.l.value = p.l ?? 1200
      palInputs.w.value = p.w ?? 1000
      palInputs.h.value = p.h ?? 150
      palInputs.weight.value = p.weight ?? 25
    }
    for (const preset of PALLET_PRESETS_FALLBACK) {
      const pb = document.createElement('button')
      pb.type = 'button'
      pb.className = 'pallet-preset-btn'
      pb.textContent = preset.label
      pb.addEventListener('click', (e) => {
        e.stopPropagation()
        sku.pallet = { ...preset }
        syncPalletInputs()
      })
      palPresets.appendChild(pb)
    }
    palHead.append(palTitle, palPresets)
    palBox.appendChild(palHead)

    const palGrid = document.createElement('div')
    palGrid.className = 'sku-pallet-grid'
    const palPreview = document.createElement('div')
    palPreview.className = 'sku-pallet-preview'
    const updatePalletPreview = () => {
      if (!sku.palletized || !mods.cargo?.palletLayoutOf) { palPreview.textContent = ''; return }
      const lay = mods.cargo.palletLayoutOf({ ...sku, pallet: ensurePallet() })
      palPreview.textContent = `每托排布：每层 ${lay.perLayer} 箱 × ${lay.layersOnPallet} 层 = ${lay.cartonsPerPallet} 箱/托（高 ${lay.unitH}mm，重 ${Math.round(lay.unitWeight)}kg）`
    }
    for (const [field, cap] of [['l', '托长'], ['w', '托宽'], ['h', '托高'], ['weight', '托重']]) {
      const lb = document.createElement('label')
      lb.className = 'sku-field'
      lb.textContent = cap
      const inp = document.createElement('input')
      inp.type = 'number'
      inp.step = '1'
      const cur = sku.pallet || PALLET_PRESETS_FALLBACK[0]
      inp.value = cur[field] ?? 0
      inp.addEventListener('input', () => {
        const p = ensurePallet()
        p[field] = num(inp.value, 0)
        p.id = 'CUSTOM'
        p.label = `${p.l}×${p.w}`
        updatePalletPreview()
      })
      palInputs[field] = inp
      lb.appendChild(inp)
      palGrid.appendChild(lb)
    }
    // 第5列：每托层数（留空=自动）
    {
      const lb = document.createElement('label')
      lb.className = 'sku-field'
      lb.textContent = '托上层'
      const inp = document.createElement('input')
      inp.type = 'number'
      inp.step = '1'
      inp.min = '0'
      inp.placeholder = '自动'
      inp.value = sku.palletLayers > 0 ? sku.palletLayers : ''
      inp.addEventListener('input', () => {
        const v = num(inp.value, 0)
        sku.palletLayers = v > 0 ? Math.floor(v) : 0
        updatePalletPreview()
      })
      lb.appendChild(inp)
      palGrid.appendChild(lb)
    }
    palBox.appendChild(palGrid)
    palBox.appendChild(palPreview)
    updatePalletPreview()
    card.appendChild(palBox)

    palChk.addEventListener('change', () => {
      sku.palletized = palChk.checked
      if (sku.palletized) {
        ensurePallet()
        syncPalletInputs()
      }
      palBox.hidden = !sku.palletized
      updatePalletPreview()
      if (captionRef.current) captionRef.current.textContent = sku.palletized ? '托数' : '箱数'
      renderMetrics()
      renderLegend()
    })

    card.addEventListener('click', (e) => {
      if (e.target.closest('input,select,button')) return
      selectSku(code)
    })
    els.skuList.appendChild(card)
  })
}

function addSkuRow() {
  // uid 自增不复用：取现有最大值 +1（删中间行后仍不回收号），code 由 uid 派生
  const nextUid = state.skus.reduce((mx, s) => Math.max(mx, Number(s.uid) || 0), 0) + 1
  state.skus.push(normalizeSkuFallback({
    uid: nextUid, code: 'u' + nextUid,
    name: '', spec: '600×400×400', size: { l: 600, w: 400, h: 400 },
    weight: 10, qty: 10, maxStack: 999, mustBottom: false, palletized: false, pallet: null
  }, state.skus.length))
  refreshColorMap()
  renderSkuTable()
}

function deleteSku(idx) {
  state.skus.splice(idx, 1)
  refreshColorMap()
  renderSkuTable()
}

/** 清单增删后立刻刷新色表，新行不用等下一次装柜才有颜色 */
function refreshColorMap() {
  state.colorMap = colorMap(state.skus)
}

/* ---------------- 筛选态（§18.5） ---------------- */

function placementsByCode() {
  const m = new Map()
  for (const p of activeCandidate()?.placements || []) {
    m.set(p.skuCode, (m.get(p.skuCode) || 0) + 1)
  }
  return m
}

function selectSku(code) {
  // 再点同一张卡 → 复位
  if (state.filterKey === code) { clearFilter(); return }
  // 柜内 0 件：不进筛选态，界面保持全彩
  if ((placementsByCode().get(code) || 0) === 0) {
    toast('该规格柜内 0 件，未参与本柜')
    return
  }
  state.filterKey = code
  pushFilter()
  syncFilterUI()
}

function pushFilter() {
  const f = { key: state.filterKey, only: state.onlyThis }
  scene3d?.setFilter(f)
  views2d?.setFilter(f)
  updateFilterChips()
}

// 卡片选中态 / 徽章 / 图例高亮同步刷新
function syncFilterUI() {
  renderSkuTable()
  renderLegend()
}

function clearFilter() {
  state.filterKey = null
  state.onlyThis = false
  if (els.swOnly) els.swOnly.checked = false
  pushFilter()
  syncFilterUI()
}

function updateFilterChips() {
  const active = state.filterKey != null
  els.btnFilterClear.disabled = !active
  els.btnFilterClear.classList.toggle('active', active)
}

/* ---------------- 计算（与「开始装柜」同一代码路径） ---------------- */

async function solveSafe(core, ctn, list, st) {
  if (!core.loader) return { candidates: [], best: null, doorIssues: [], notes: ['引擎模块尚未加载，无法计算'] }
  try {
    return await core.loader.solve({ container: ctn, skus: list, settings: st })
  } catch (e) {
    console.error(e)
    return { candidates: [], best: null, doorIssues: [], notes: ['计算异常：' + errMsg(e)] }
  }
}

async function planSafe(core, ctn, list, st) {
  if (!core.loader?.plan) return null
  try {
    return await core.loader.plan({ container: ctn, skus: list, settings: st, maxContainers: st.maxContainers })
  } catch (e) {
    console.error(e)
    return null
  }
}

async function validateSafe(core, candidate, ctn, list, st) {
  if (!core.loader?.validateLoad) return { ok: true, errors: [] }
  try {
    return await core.loader.validateLoad({ candidate, container: ctn, skus: list, settings: st })
  } catch (e) {
    return { ok: false, errors: [errMsg(e)] }
  }
}

async function normalizeInputs(args = {}) {
  const core = await loadCore()
  const ctnRaw = args.container || readContainerForm()
  const skuRaw = args.skus || state.skus
  const stRaw = args.settings || readSettingsForm()

  let ctn = core.containers?.normalizeContainer
    ? core.containers.normalizeContainer(clone(ctnRaw))
    : normalizeContainerFallback(clone(ctnRaw))
  let list = core.cargo?.normalizeSkus
    ? core.cargo.normalizeSkus(clone(skuRaw))
    : clone(skuRaw).map((s, i) => normalizeSkuFallback(s, i))
  let st = core.settings?.resolveSettings
    ? core.settings.resolveSettings(clone(stRaw))
    : resolveSettingsFallback(clone(stRaw))
  if (args.maxContainers) st.maxContainers = args.maxContainers

  state.container = ctn
  state.skus = list
  state.settings = st
  state.colorMap = colorMap(list)
  // 新方案复位筛选态，默认全彩
  state.filterKey = null
  state.onlyThis = false
  if (els.swOnly) els.swOnly.checked = false
  // 回填表单：柜型 / 数值 / 清单 / 规则与本次实际入参保持一致
  syncFormToState()
  return { core, ctn, list, st }
}

async function runWith(args = {}) {
  try {
    const { core, ctn, list, st } = await normalizeInputs(args)
    const solved = await solveSafe(core, ctn, list, st)
    state.candidates = solved.candidates || []
    state.best = solved.best
    state.bestByCount = solved.bestByCount || solved.best
    state.bestByVolume = solved.bestByVolume || solved.best
    state.doorIssues = solved.doorIssues || []
    state.notes = solved.notes || []
    state.plan = await planSafe(core, ctn, list, st)
    state.validation = state.best ? await validateSafe(core, state.best, ctn, list, st) : { ok: true, errors: [] }
    state.validationCache = new Map()
    state.activeCandidateId = state.best?.id ?? null
    state.activeContainer = 0
    renderAll()
    return snapshotState()
  } catch (e) {
    console.error(e)
    toast('计算失败：' + errMsg(e))
    return snapshotState()
  }
}

async function planWith(args = {}) {
  try {
    const { core, ctn, list, st } = await normalizeInputs(args)
    state.plan = await planSafe(core, ctn, list, st)
    return state.plan
  } catch (e) {
    console.error(e)
    return null
  }
}

/* ---------------- 渲染 ---------------- */

function activeCandidate() {
  return state.candidates.find((c) => c.id === state.activeCandidateId) || state.best
}

function renderMetrics() {
  const b = activeCandidate()
  const placements = b?.placements || []
  // §18.3：总箱数 = kind!=='pallet'；总托数 = kind==='pallet'；二者之和 = totalPieces
  const cartons = placements.filter((p) => p.kind !== 'pallet').length
  const pallets = placements.filter((p) => p.kind === 'pallet').length
  els.mCartons.textContent = cartons
  els.mPallets.textContent = pallets
  els.mContainers.textContent = state.plan?.totalContainers ?? (b ? 1 : 0)
  const cargo = b?.cargoWeight ?? 0
  const gross = b?.grossWeight ?? 0
  const payload = state.container?.payload ?? 0
  els.mWeight.textContent = `${fmt(cargo)} / ${fmt(payload)} kg（VGM ${fmt(gross)}）`
  const volM3 = b?.loadedVolume != null ? Number(b.loadedVolume).toFixed(2) : null
  els.mVolume.textContent = b ? (volM3 != null ? `${volM3} m³（${pct(b.volumeUse)}）` : pct(b.volumeUse)) : '—'
  els.mFloor.textContent = b ? pct(b.floorUse) : '—'
  els.mStack.textContent = b && state.container
    ? `${fmt(b.stackHeight)} / ${fmt(state.container.inner.h)} mm` : '—'
  els.mLimit.textContent = b ? limitLabel(b.limitReason) : '—'
}

function renderDualBest() {
  if (!els.dualBest) return
  const bc = state.bestByCount
  const bv = state.bestByVolume
  if (!bc && !bv) { els.dualBest.hidden = true; return }
  els.dualBest.hidden = false
  const curId = activeCandidate()?.id
  const fmtMain = (c) => {
    if (!c) return '无可行方案'
    const parts = []
    if (c.cartonCount > 0 || !c.palletUnits) parts.push(`${c.cartonCount ?? c.totalPieces} 箱`)
    if (c.palletUnits > 0) parts.push(`${c.palletUnits} 托`)
    return `${parts.join(' + ')}（共 ${c.totalPieces} 件）`
  }
  const fmtSub = (c) => {
    if (!c) return '—'
    const vol = (c.loadedVolume ?? 0).toFixed(2)
    return `体积 ${vol} m³（${pct(c.volumeUse)}） · 货重 ${fmt(c.cargoWeight)} kg · ${c.strategyLabel || c.strategy}`
  }
  els.dualCountMain.textContent = fmtMain(bc)
  els.dualCountSub.textContent = fmtSub(bc)
  els.dualVolumeMain.textContent = fmtMain(bv)
  els.dualVolumeSub.textContent = fmtSub(bv)
  els.btnBestCount.classList.toggle('active', !!bc && curId === bc.id && (state.settings?.objective !== 'volume' || bc.id === bv?.id))
  els.btnBestVolume.classList.toggle('active', !!bv && curId === bv.id && (state.settings?.objective === 'volume' || bc?.id === bv.id))
}

function renderPallets() {
  if (!els.palletPanel) return
  const b = activeCandidate()
  const pallets = (b?.placements || []).filter((p) => p.kind === 'pallet')
  if (!pallets.length) {
    els.palletPanel.hidden = true
    els.palletBody.innerHTML = ''
    return
  }
  els.palletPanel.hidden = false
  const totalW = pallets.reduce((a, p) => a + (p.weight || 0), 0)
  const totalCartons = pallets.reduce((a, p) => a + (p.cartons || 1), 0)
  const maxLv = pallets.reduce((a, p) => Math.max(a, p.level || 1), 1)
  els.palletSummary.textContent = `共 ${pallets.length} 托（共含 ${totalCartons} 箱），最高 ${maxLv} 层，托盘货总重 ${fmt(totalW)} kg`
  const byCode = skuByCode()
  els.palletBody.innerHTML = ''
  const ordered = [...pallets].sort((a, b2) => (a.orderNo || 0) - (b2.orderNo || 0))
  for (const p of ordered) {
    const entry = byCode.get(p.skuCode)
    const perDesc = p.perLayer > 1 || p.layersOnPallet > 1
      ? `${p.cartons || 1} 箱（${p.perLayer || 1}×${p.layersOnPallet || 1}层）`
      : `${p.cartons || 1} 件`
    const tr = document.createElement('tr')
    tr.innerHTML = `
      <td>${escapeHtml(p.palletId || `#${p.orderNo}`)}</td>
      <td><span class="swatch" style="background:${colorOf(p.skuCode)};margin-right:6px"></span>${escapeHtml(labelFor(entry?.sku || { name: p.skuCode }, entry?.idx ?? 0))}</td>
      <td>第 ${p.level || (p.layer + 1)} 层</td>
      <td>${escapeHtml(perDesc)}</td>
      <td>${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}</td>
      <td>${escapeHtml(p.orient || '—')}</td>
      <td>${Math.round(p.l)}×${Math.round(p.w)}×${Math.round(p.h)}</td>
      <td class="num">${fmt(p.weight)}</td>`
    els.palletBody.appendChild(tr)
  }
}

function renderAlert() {
  const alerts = []
  if (state.container?.id === '45HC') {
    alerts.push(state.container.note || '内陆拖车常需超限许可，部分航线不收；订舱前先确认。')
  }
  for (const issue of state.doorIssues) {
    const advice = (issue.advice || []).join('；')
    alerts.push(`过门受限：${issue.skuCode} ${issue.skuName}（${issue.reason}，门 ${issue.door.w}×${issue.door.h}mm）。建议：${advice}`)
  }
  if (state.validation.errors?.length) alerts.push('校验未通过：' + state.validation.errors.join('；'))

  if (alerts.length) {
    els.alert.hidden = false
    els.alert.innerHTML = '<ul>' + alerts.map((a) => `<li>${escapeHtml(a)}</li>`).join('') + '</ul>'
  } else {
    els.alert.hidden = true
    els.alert.innerHTML = ''
  }
}

function renderNotes() {
  const notes = (state.notes || []).filter(Boolean)
  if (notes.length) {
    els.notesLine.hidden = false
    els.notesLine.textContent = notes.join(' ｜ ')
  } else {
    els.notesLine.hidden = true
    els.notesLine.textContent = ''
  }
}

function skuByCode() {
  const m = new Map()
  state.skus.forEach((s, idx) => m.set(s.code, { sku: s, idx }))
  return m
}

function renderSplit() {
  const plan = state.plan
  if (!plan || !plan.containers?.length) { els.splitPanel.hidden = true; return }
  els.splitPanel.hidden = false
  els.splitSummary.textContent = `共 ${plan.totalContainers} 只柜，装载 ${plan.totalPieces} 件，总重 ${fmt(plan.totalGrossWeight)} kg`
  els.splitList.innerHTML = ''
  const byCode = skuByCode()
  plan.containers.forEach((c, i) => {
    const best = c.best
    const pl = best?.placements || []
    const cartons = pl.filter((p) => p.kind !== 'pallet').length
    const pallets = pl.filter((p) => p.kind === 'pallet').length
    const skuLine = Object.entries(c.skuCounts || {}).map(([code, v]) => {
      const entry = byCode.get(code)
      return `${labelFor(entry?.sku || { name: code }, entry?.idx ?? 0)} ×${v}`
    }).join('，')
    const div = document.createElement('div')
    div.className = 'split-item' + (i === state.activeContainer ? ' active' : '')
    div.innerHTML = `<div class="split-title">#${i + 1} · 装 ${c.pieces} 件 · ${fmt(c.weight)} kg</div>` +
      `<div class="split-detail">${escapeHtml(skuLine)}</div>` +
      `<div class="split-kpis"><span class="split-kpi">箱数 <span class="split-cartons">${cartons}</span></span>` +
      `<span class="split-kpi">托数 <span class="split-pallets">${pallets}</span></span></div>`
    div.addEventListener('click', () => {
      state.activeContainer = i
      if (c.candidates?.length) state.candidates = c.candidates
      if (c.best) {
        state.best = c.best
        state.activeCandidateId = c.best.id
      }
      renderSplit()
      renderMetrics()
      renderDualBest()
      renderPallets()
      renderCompare()
      renderLegend()
      renderViews()
    })
    els.splitList.appendChild(div)
  })
  const remEntries = Object.entries(plan.remaining || {}).filter(([, v]) => v > 0)
  if (remEntries.length) {
    els.splitRemaining.hidden = false
    els.splitRemaining.textContent = '剩余：' + remEntries.map(([code, v]) => {
      const entry = byCode.get(code)
      return `${labelFor(entry?.sku || { name: code }, entry?.idx ?? 0)} ×${v}`
    }).join('，')
  } else {
    els.splitRemaining.hidden = true
    els.splitRemaining.textContent = ''
  }
}

function validationMark(c) {
  if (c.id === state.best?.id) {
    return state.validation.ok ? '<span style="color:#16a34a">通过</span>' : '<span style="color:#dc2626">未通过</span>'
  }
  const cached = state.validationCache.get(c.id)
  if (!cached) return '—'
  return cached.ok ? '<span style="color:#16a34a">通过</span>' : '<span style="color:#dc2626">未通过</span>'
}

async function refreshValidationMarks() {
  const core = await loadCore()
  for (const c of state.candidates) {
    if (state.validationCache.has(c.id)) continue
    const v = await validateSafe(core, c, state.container, state.skus, state.settings)
    state.validationCache.set(c.id, v)
  }
  renderCompare()
}

function renderCompare() {
  const cands = state.candidates
  if (!cands.length) { els.compareCard.hidden = true; return }
  els.compareCard.hidden = false
  const sorted = [...cands].sort((a, b) => state.sortDir * ((a[state.sortKey] ?? 0) - (b[state.sortKey] ?? 0)))
  const demand = state.skus.reduce((n, s) => n + (s.qty || 0), 0)
  els.compareBody.innerHTML = ''
  sorted.forEach((c, i) => {
    const tr = document.createElement('tr')
    if (c.id === state.best?.id) tr.classList.add('best')
    const layers = c.layers?.length ?? 0
    tr.innerHTML = `
      <td><span class="swatch" style="background:${colorOf(c.strategy)}"></span></td>
      <td>${i + 1}</td>
      <td>${escapeHtml(c.strategyLabel || c.strategy || '—')}</td>
      <td>${escapeHtml(c.orientationLabel || '—')}</td>
      <td class="num">${demand}</td>
      <td class="num">${c.totalPieces}</td>
      <td class="num">${layers}</td>
      <td class="num">${fmt(c.stackHeight)}</td>
      <td class="num">${pct(c.volumeUse)}</td>
      <td class="num">${fmt(c.cargoWeight)}</td>
      <td>${limitLabel(c.limitReason)}</td>
      <td>${validationMark(c)}</td>`
    tr.addEventListener('click', () => {
      state.activeCandidateId = c.id
      renderCompare()
      renderMetrics()
      renderDualBest()
      renderPallets()
      renderLegend()
      renderViews()
    })
    els.compareBody.appendChild(tr)
  })
}

// §18.6 常驻小图例：色块 + 品名 + 箱数（托盘化行显示托数）；点图例项等同点卡片
function renderLegend() {
  const legend = els.cargoLegend
  if (!legend) return
  legend.innerHTML = ''
  const placements = activeCandidate()?.placements || []
  const counts = new Map()
  for (const p of placements) {
    const e = counts.get(p.skuCode) || { box: 0, pallet: 0 }
    if (p.kind === 'pallet') e.pallet++
    else e.box++
    counts.set(p.skuCode, e)
  }
  state.skus.forEach((sku, idx) => {
    const code = sku.code
    const c = counts.get(code) || { box: 0, pallet: 0 }
    const palletized = !!sku.palletized
    const count = palletized ? c.pallet : c.box
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'legend-item' + (state.filterKey === code ? ' selected' : '')
    item.dataset.uid = sku.uid ?? ''
    const sw = document.createElement('span')
    sw.className = 'swatch'
    sw.style.background = colorOf(code)
    const name = document.createElement('span')
    name.className = 'legend-name'
    name.textContent = labelFor(sku, idx)
    const cnt = document.createElement('span')
    cnt.className = 'legend-count'
    cnt.textContent = `${palletized ? '托' : '箱'} ${count}`
    item.append(sw, name, cnt)
    item.addEventListener('click', (e) => { e.stopPropagation(); selectSku(code) })
    legend.appendChild(item)
  })
}

function renderViews() {
  const payload = {
    container: state.container,
    candidate: activeCandidate(),
    skus: state.skus,
    doorSide: state.settings?.doorSide || 'right',
    settings: state.settings,
    showOrientLabel: state.showOrientLabel
  }
  scene3d?.render(payload)
  views2d?.render(payload)
}

const DRAFT_KEY = 'cp_autosave_draft_v1'
let currentProjectPath = null
let currentProjectName = ''

function saveDraftLocal() {
  try {
    const payload = {
      format: 'containerpack-project',
      version: 1,
      savedAt: new Date().toISOString(),
      name: currentProjectName || '',
      container: readContainerForm(),
      skus: state.skus,
      settings: readSettingsForm()
    }
    localStorage.setItem(DRAFT_KEY, JSON.stringify(payload))
  } catch { /* 忽略配额错误 */ }
}

function updateProjectBadge() {
  const el = $('project-badge')
  if (!el) return
  el.textContent = currentProjectName ? `· ${currentProjectName}.cpkg` : ''
}

async function saveProjectFile() {
  const cp = window.cp
  if (!cp?.saveProject) return toast('当前环境不支持保存工程文件')
  const projMod = await loadOnce('project', './io/project.js')
  if (!projMod) return toast('工程模块未加载')
  try {
    const text = projMod.serializeProject({
      name: currentProjectName || '装柜方案',
      container: readContainerForm(),
      skus: state.skus,
      settings: readSettingsForm()
    })
    const saved = await cp.saveProject({
      defaultName: (currentProjectName || '装柜方案') + '.cpkg',
      text
    })
    if (saved?.path) {
      currentProjectPath = saved.path
      currentProjectName = saved.name || currentProjectName
      updateProjectBadge()
      toast('工程已保存：' + saved.path)
    }
  } catch (e) {
    toast('保存工程失败：' + errMsg(e))
  }
}

async function openProjectFile() {
  const cp = window.cp
  if (!cp?.openProject) return toast('当前环境不支持打开工程文件')
  const projMod = await loadOnce('project', './io/project.js')
  if (!projMod) return toast('工程模块未加载')
  try {
    const picked = await cp.openProject()
    if (!picked?.text) return
    const res = projMod.parseProject(picked.text)
    if (!res.ok) return toast(res.error || '工程文件无效')
    currentProjectPath = picked.path || null
    currentProjectName = picked.name || res.project.name || ''
    updateProjectBadge()
    await runWith({
      container: res.project.container,
      skus: res.project.skus,
      settings: res.project.settings
    })
    toast(`已打开工程「${currentProjectName}」（${state.skus.length} 种货物）`)
  } catch (e) {
    toast('打开工程失败：' + errMsg(e))
  }
}

function renderBalance() {
  const panel = $('balance-panel')
  if (!panel) return
  const b = activeCandidate()
  const bal = b?.balance
  if (!bal || !(bal.cargoWeight > 0)) { panel.hidden = true; return }
  panel.hidden = false
  const status = $('bal-status')
  status.textContent = bal.ctuOk ? 'CTU 合规（均衡）' : '偏载提醒'
  status.className = 'bal-pill ' + (bal.ctuOk ? 'ok' : 'warn')
  const stressPct = b.maxStressRatio > 0 ? `${(b.maxStressRatio * 100).toFixed(0)}%` : '未设上限'
  $('bal-grid').innerHTML = `
    <div class="bal-item"><div class="bal-k">3D 货物重心 (X, Y, Z)</div><div class="bal-v">${bal.cog.x}, ${bal.cog.y}, ${bal.cog.z} mm</div></div>
    <div class="bal-item"><div class="bal-k">纵向偏移（柜中基准）</div><div class="bal-v">${bal.offsetX >= 0 ? '偏柜门' : '偏柜头'} ${Math.abs(bal.offsetX)} mm（${(Math.abs(bal.offsetXPct) * 100).toFixed(1)}%）</div></div>
    <div class="bal-item"><div class="bal-k">前/后半柜载重比</div><div class="bal-v">${(bal.frontPct * 100).toFixed(1)}% : ${(bal.rearPct * 100).toFixed(1)}%</div></div>
    <div class="bal-item"><div class="bal-k">左/右半柜载重比</div><div class="bal-v">${(bal.leftPct * 100).toFixed(1)}% : ${(bal.rightPct * 100).toFixed(1)}%</div></div>
    <div class="bal-item"><div class="bal-k">估算前/后轴荷（含箱自重）</div><div class="bal-v">${fmt(bal.frontAxleKg)} / ${fmt(bal.rearAxleKg)} kg</div></div>
    <div class="bal-item"><div class="bal-k">纸箱抗压最大负荷比</div><div class="bal-v">${stressPct}</div></div>`
  const warnEl = $('bal-warn')
  if (bal.warnings?.length) {
    warnEl.hidden = false
    warnEl.textContent = bal.warnings.join('；')
  } else {
    warnEl.hidden = true
    warnEl.textContent = ''
  }
}

function renderAll() {
  renderMetrics()
  renderDualBest()
  renderAlert()
  renderNotes()
  renderSplit()
  renderBalance()
  renderPallets()
  renderCompare()
  renderLegend()
  renderViews()
  refreshValidationMarks()
  saveDraftLocal()
}

/* ---------------- 视图切换 ---------------- */

function setTab(tab) {
  state.activeTab = tab
  document.querySelectorAll('#view-tabs .tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab)
  })
  els.canvasTop.hidden = tab !== 'top'
  els.canvasSide.hidden = tab !== 'side'
  els.stage3d.style.display = tab === '3d' ? 'block' : 'none'
  requestAnimationFrame(() => {
    scene3d?.resize()
    views2d?.resize()
  })
}

function onResize() {
  scene3d?.resize()
  views2d?.resize()
}

/* ---------------- 柜门方向 ---------------- */

function setDoorSide(side) {
  if (side !== 'left' && side !== 'right') return
  if (state.settings) state.settings.doorSide = side
  els.doorSide.value = side
  renderViews()
}

/* ---------------- 导出 / 导入 / 模板 ---------------- */

async function exportList() {
  const xl = await loadOnce('excel', './io/excel.js')
  if (!xl) return toast('Excel 模块未加载，无法导出清单')
  const cp = window.cp
  if (!cp?.exportExcel) return toast('主进程未提供导出能力')
  try {
    const model = await xl.buildLoadListModel({
      container: state.container, skus: state.skus,
      candidate: activeCandidate(), settings: state.settings
    })
    const path = await cp.exportExcel({ ...model, defaultName: '装柜清单.xlsx' })
    if (path) toast('清单已保存：' + path)
  } catch (e) {
    toast('导出失败：' + errMsg(e))
  }
}

async function downloadTemplate() {
  const xl = await loadOnce('excel', './io/excel.js')
  if (!xl) return toast('Excel 模块未加载，无法下载模板')
  const cp = window.cp
  if (!cp?.exportExcel) return toast('主进程未提供导出能力')
  try {
    const model = await xl.buildTemplateModel()
    const path = await cp.exportExcel({ ...model, defaultName: '装柜清单模板.xlsx' })
    if (path) toast('模板已保存：' + path)
  } catch (e) {
    toast('模板下载失败：' + errMsg(e))
  }
}

const AI_STORAGE_KEY = 'cp_ai_config'
const AI_PRESETS = {
  deepseek: { apiBase: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  qwen:     { apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  zhipu:    { apiBase: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  ollama:   { apiBase: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: 'ollama' },
}
const MAP_FIELDS = [
  ['name', '品名 / 型号'],
  ['l', '长 *'],
  ['w', '宽 *'],
  ['h', '高 *'],
  ['qty', '箱数 / 托数 *'],
  ['weight', '单件重(kg)'],
  ['spec', '规格(可选)'],
  ['maxStack', '可堆层数'],
  ['mustBottom', '必须置底'],
  ['loadLast', '最后放'],
  ['palletized', '托盘化'],
  ['pallet', '托盘规格'],
]
let importCtx = null // { bytes, fileName, sheetNames, sheetName, dataStartRow, dimUnit, headers, colMap, trace, parsed }

function loadAiConfig() {
  try { return JSON.parse(localStorage.getItem(AI_STORAGE_KEY) || '{}') } catch { return {} }
}
function saveAiConfig(cfg) {
  try { localStorage.setItem(AI_STORAGE_KEY, JSON.stringify(cfg || {})) } catch { /* 忽略 */ }
}

function openAiModal() {
  const cfg = loadAiConfig()
  $('ai-base').value = cfg.apiBase || ''
  $('ai-key').value = cfg.apiKey || ''
  $('ai-model').value = cfg.model || ''
  $('ai-modal').hidden = false
}
function closeAiModal() { $('ai-modal').hidden = true }

function closeImportModal() {
  $('import-modal').hidden = true
  importCtx = null
}

function renderImportModal() {
  if (!importCtx) return
  $('imp-filename').textContent = importCtx.fileName ? `— ${importCtx.fileName}` : ''
  // Agent 推理轨迹徽章
  const traceEl = $('imp-trace')
  traceEl.innerHTML = ''
  for (const t of importCtx.trace || []) {
    const sp = document.createElement('span')
    sp.className = 'imp-badge'
    sp.textContent = t
    traceEl.appendChild(sp)
  }
  // 工作表下拉
  const sheetSel = $('imp-sheet')
  sheetSel.innerHTML = ''
  for (const n of importCtx.sheetNames || []) {
    const op = document.createElement('option')
    op.value = n
    op.textContent = n
    sheetSel.appendChild(op)
  }
  sheetSel.value = importCtx.sheetName || ''
  $('imp-start-row').value = (importCtx.dataStartRow ?? 0) + 1
  $('imp-unit').value = importCtx.dimUnit || 'mm'

  // 列映射下拉
  const grid = $('imp-map-grid')
  grid.innerHTML = ''
  const headers = importCtx.headers || []
  for (const [key, label] of MAP_FIELDS) {
    const lb = document.createElement('label')
    lb.textContent = label
    const sel = document.createElement('select')
    sel.className = 'select'
    const none = document.createElement('option')
    none.value = '-1'
    none.textContent = '（无 / 自动）'
    sel.appendChild(none)
    headers.forEach((h, idx) => {
      const op = document.createElement('option')
      op.value = String(idx)
      op.textContent = `${String.fromCharCode(65 + (idx % 26))}${idx >= 26 ? Math.floor(idx / 26) : ''} · ${h}`
      sel.appendChild(op)
    })
    sel.value = importCtx.colMap[key] !== undefined ? String(importCtx.colMap[key]) : '-1'
    sel.addEventListener('change', async () => {
      const v = Number(sel.value)
      if (v >= 0) importCtx.colMap[key] = v
      else delete importCtx.colMap[key]
      await refreshImportPreview()
    })
    lb.appendChild(sel)
    grid.appendChild(lb)
  }
  renderImportPreviewTable()
}

function renderImportPreviewTable() {
  if (!importCtx) return
  const parsed = importCtx.parsed || { skus: [], errors: [], warnings: [] }
  const skus = parsed.skus || []
  const errs = parsed.errors || []
  $('imp-summary').textContent = `共识别 ${skus.length} 条有效货品${errs.length ? `，${errs.length} 条异常将跳过` : ''}`
  const tbody = $('imp-preview-body')
  tbody.innerHTML = ''
  skus.slice(0, 6).forEach((s, i) => {
    const flags = []
    if (s.palletized) flags.push('托盘')
    if (s.mustBottom) flags.push('置底')
    if (s.loadLast) flags.push('最后放')
    const tr = document.createElement('tr')
    tr.innerHTML = `
      <td>${i + 1}</td>
      <td>${escapeHtml(s.name || '未命名')}</td>
      <td>${s.size.l}×${s.size.w}×${s.size.h}</td>
      <td class="num">${s.weight}</td>
      <td class="num">${s.qty}</td>
      <td>${flags.join(' / ') || '—'}</td>`
    tbody.appendChild(tr)
  })
  const errBox = $('imp-errors')
  if (errs.length) {
    errBox.hidden = false
    errBox.textContent = '异常行（导入时自动跳过）：' + errs.slice(0, 5).map((e) => e.message).join('；') + (errs.length > 5 ? ` …共 ${errs.length} 条` : '')
  } else {
    errBox.hidden = true
    errBox.textContent = ''
  }
  $('btn-imp-confirm').disabled = skus.length === 0
}

async function refreshImportPreview() {
  if (!importCtx) return
  const xl = await loadOnce('excel', './io/excel.js')
  if (!xl) return
  importCtx.parsed = await xl.parseSkusXLSX(importCtx.bytes, {
    sheetName: importCtx.sheetName,
    dataStartRow: importCtx.dataStartRow,
    colMap: importCtx.colMap,
    dimUnit: importCtx.dimUnit,
  })
  renderImportPreviewTable()
}

async function importExcel() {
  const cp = window.cp
  if (!cp?.pickExcel) return toast('主进程未提供文件选择能力')
  const picked = await cp.pickExcel()
  if (!picked?.bytes) return
  const agent = await loadOnce('importAgent', './io/import-agent.js')
  if (!agent) return toast('智能导入模块未加载')
  try {
    const res = await agent.analyzeWorkbookLocal(picked.bytes)
    if (!res.ok) return toast('读取表格失败：' + (res.error || '未知错误'))
    importCtx = { ...res, bytes: picked.bytes, fileName: picked.name || '' }
    renderImportModal()
    $('import-modal').hidden = false
  } catch (e) {
    toast('导入失败：' + errMsg(e))
  }
}

async function confirmImport() {
  if (!importCtx?.parsed?.skus?.length) return
  const { skus, errors = [], warnings = [] } = importCtx.parsed
  closeImportModal()
  state.skus = skus
  refreshColorMap()
  renderSkuTable()
  await runWith()
  if (errors.length || warnings.length) {
    const items = [
      ...warnings.slice(0, 5),
      ...errors.slice(0, 6).map((e) => `已跳过异常行：${e.message}`)
    ]
    els.alert.hidden = false
    els.alert.innerHTML = '<ul>' + items.map((a) => `<li>${escapeHtml(a)}</li>`).join('') + '</ul>'
    toast(`已导入 ${skus.length} 条货品${errors.length ? `（跳过 ${errors.length} 条异常）` : ''}并自动完成装柜`)
  } else {
    toast(`已导入 ${skus.length} 条货品并自动完成装柜计算`)
  }
}

async function runImportAi() {
  if (!importCtx) return
  const cfg = loadAiConfig()
  if (!cfg.apiBase || !cfg.apiKey) {
    openAiModal()
    return toast('请先配置大模型 API 地址与 Key')
  }
  const btn = $('btn-imp-ai')
  btn.disabled = true
  btn.textContent = 'AI 分析中…'
  try {
    const agent = await loadOnce('importAgent', './io/import-agent.js')
    const res = await agent.analyzeWorkbookWithAI(importCtx.bytes, cfg, { sheetName: importCtx.sheetName })
    importCtx = { ...importCtx, ...res }
    renderImportModal()
    toast(`AI 已识别 ${res.parsed?.skus?.length || 0} 条货品`)
  } catch (e) {
    toast('AI 识别失败：' + errMsg(e))
  } finally {
    btn.disabled = false
    btn.textContent = '✨ AI 智能识别'
  }
}

async function buildReportPayload() {
  const rep = await loadOnce('report', './io/report.js')
  if (!rep) return null
  const images = await snapshotViews()
  return await rep.buildReportHTML({
    container: state.container, skus: state.skus, settings: state.settings,
    best: state.best, candidates: state.candidates, plan: state.plan,
    images, doorIssues: state.doorIssues,
    meta: { appInfo: window.cp?.appInfo?.() || {} }
  })
}

async function exportReport() {
  const html = await buildReportPayload()
  if (!html) return toast('报告模块未加载，无法导出报告')
  const cp = window.cp
  if (!cp?.saveReport) return toast('主进程未提供报告保存能力')
  try {
    const path = await cp.saveReport({ defaultName: `装柜报告-${Date.now()}.html`, html })
    if (path) toast('报告保存成功：' + path)
  } catch (e) {
    toast('报告保存失败：' + errMsg(e))
  }
}

/* ---------------- 使用说明 ---------------- */

function loadHelpDoc() {
  import('./ui/helpdoc.js')
    .then((m) => {
      mods.helpdoc = m
      if (!m.HELP_HTML) els.btnHelp.hidden = true
    })
    .catch(() => { els.btnHelp.hidden = true })
}

function openHelp() {
  const m = mods.helpdoc
  if (!m) return
  els.helpBody.innerHTML = ''
  if (m.HELP_CSS) {
    const style = document.createElement('style')
    style.textContent = m.HELP_CSS
    els.helpBody.appendChild(style)
  }
  const wrap = document.createElement('div')
  wrap.innerHTML = m.HELP_HTML || ''
  els.helpBody.appendChild(wrap)
  els.helpModal.hidden = false
}

function closeHelp() { els.helpModal.hidden = true }

/* ---------------- 测试钩子 ---------------- */

function snapshotState() {
  const b = activeCandidate()
  return {
    totalPieces: b?.totalPieces ?? 0,
    candidateCount: state.candidates.length,
    strategy: b?.strategy ?? null,
    limitReason: b?.limitReason ?? null,
    allowed: b ? (!b.blocked && state.validation.ok) : false,
    grossWeight: b?.grossWeight ?? 0,
    payload: state.container?.payload ?? 0,
    stackHeight: b?.stackHeight ?? 0,
    containerCount: state.plan?.totalContainers ?? (b ? 1 : 0),
    remaining: state.plan?.remaining ?? {},
    doorSide: state.settings?.doorSide ?? 'right',
    doorIssues: state.doorIssues,
    validationOk: state.validation.ok
  }
}

async function snapshotViews() {
  let top = '', side = '', perspective = ''
  try { top = views2d?.snapshot('top') || '' } catch { /* 忽略 */ }
  try { side = views2d?.snapshot('side') || '' } catch { /* 忽略 */ }
  try { perspective = scene3d?.snapshotDataURL() || '' } catch { /* 忽略 */ }
  // 报告侧取 three / threeD / '3d' 键，perspective 为兼容保留
  return { top, side, three: perspective, threeD: perspective, '3d': perspective, perspective }
}

function registerHooks() {
  // 注意：snapshot() / reportHTML() / loadListModel() 均为 async，返回 Promise，调用方必须 await；
  // runWith / planWith 同样返回 Promise。state() / setDoorSide() / colors() / placements() 为同步。
  window.__containerpack = {
    version: 1,
    runWith: (args) => runWith(args || {}),
    planWith: (args) => planWith(args || {}),
    state: () => snapshotState(),
    // async：resolve 为 { top, side, three, threeD, '3d', perspective } 六键 dataURL
    snapshot: () => snapshotViews(),
    setDoorSide: (side) => setDoorSide(side),
    colors: () => ({ ...state.colorMap }),
    reportHTML: async () => (await buildReportPayload()) || '',
    placements: () => clone(activeCandidate()?.placements ?? []),
    loadListModel: async () => {
      const xl = await loadOnce('excel', './io/excel.js')
      if (!xl) return null
      return await xl.buildLoadListModel({
        container: state.container, skus: state.skus,
        candidate: activeCandidate(), settings: state.settings
      })
    }
  }
}

/* ---------------- 事件绑定 & 启动 ---------------- */

function bindEvents() {
  els.preset.addEventListener('change', () => fillPresetForm(getPreset(els.preset.value)))
  const triggerCalc = async () => {
    await runWith()
    const b = activeCandidate()
    if (b) {
      toast(`已自动计算：本柜装 ${b.cartonCount ?? 0} 箱 / ${b.palletUnits ?? 0} 托，体积 ${(b.loadedVolume ?? 0).toFixed(2)} m³（${pct(b.volumeUse)}），货重 ${fmt(b.cargoWeight)} kg`)
    }
  }
  els.run.addEventListener('click', triggerCalc)
  if (els.runTop) els.runTop.addEventListener('click', triggerCalc)
  els.addRow.addEventListener('click', addSkuRow)
  els.importExcel.addEventListener('click', importExcel)
  els.template.addEventListener('click', downloadTemplate)

  if (els.mixPallet) els.mixPallet.addEventListener('change', () => { runWith() })
  if (els.heavyBottom) els.heavyBottom.addEventListener('change', () => { runWith() })
  if (els.objective) els.objective.addEventListener('change', () => { runWith() })
  if (els.btnBestCount) {
    els.btnBestCount.addEventListener('click', () => {
      if (!state.bestByCount) return
      if (state.settings) state.settings.objective = 'count'
      if (els.objective) els.objective.value = 'count'
      state.activeCandidateId = state.bestByCount.id
      renderMetrics(); renderDualBest(); renderPallets(); renderCompare(); renderLegend(); renderViews()
    })
  }
  if (els.btnBestVolume) {
    els.btnBestVolume.addEventListener('click', () => {
      if (!state.bestByVolume) return
      if (state.settings) state.settings.objective = 'volume'
      if (els.objective) els.objective.value = 'volume'
      state.activeCandidateId = state.bestByVolume.id
      renderMetrics(); renderDualBest(); renderPallets(); renderCompare(); renderLegend(); renderViews()
    })
  }
  if (els.swOrientLabel) {
    els.swOrientLabel.addEventListener('change', () => {
      state.showOrientLabel = els.swOrientLabel.checked
      renderViews()
    })
  }

  els.btnHelp.addEventListener('click', openHelp)
  $('btn-export-list').addEventListener('click', exportList)
  $('btn-export-report').addEventListener('click', exportReport)

  els.doorSide.addEventListener('change', () => setDoorSide(els.doorSide.value))

  els.swOnly.addEventListener('change', () => {
    state.onlyThis = els.swOnly.checked
    pushFilter()
    syncFilterUI()
  })
  els.btnFilterClear.addEventListener('click', clearFilter)

  document.querySelectorAll('#view-tabs .tab').forEach((btn) => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab))
  })
  document.querySelectorAll('.sort-row [data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort
      if (state.sortKey === key) state.sortDir = -state.sortDir
      else { state.sortKey = key; state.sortDir = -1 }
      renderCompare()
    })
  })
  document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeHelp))
  document.querySelectorAll('[data-close-import]').forEach((el) => el.addEventListener('click', closeImportModal))
  document.querySelectorAll('[data-close-ai]').forEach((el) => el.addEventListener('click', closeAiModal))
  document.querySelectorAll('[data-close-bp]').forEach((el) => el.addEventListener('click', closeBatchPalletModal))
  $('btn-palletize-all')?.addEventListener('click', openBatchPalletModal)
  $('btn-bp-apply')?.addEventListener('click', applyBatchPalletize)
  $('btn-bp-unpallet')?.addEventListener('click', applyBatchUnpalletize)
  document.querySelectorAll('[data-bp-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [l, w, h, wt] = btn.dataset.bpPreset.split(',').map(Number)
      $('bp-l').value = l; $('bp-w').value = w; $('bp-h').value = h; $('bp-weight').value = wt
    })
  })
  $('btn-ai-config')?.addEventListener('click', openAiModal)
  $('btn-open-proj')?.addEventListener('click', openProjectFile)
  $('btn-save-proj')?.addEventListener('click', saveProjectFile)
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProjectFile() }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); openProjectFile() }
  })
  $('btn-imp-confirm')?.addEventListener('click', confirmImport)
  $('btn-imp-ai')?.addEventListener('click', runImportAi)
  $('imp-sheet')?.addEventListener('change', async () => {
    if (!importCtx) return
    const agent = await loadOnce('importAgent', './io/import-agent.js')
    const res = await agent.analyzeWorkbookLocal(importCtx.bytes, { sheetName: $('imp-sheet').value })
    importCtx = { ...importCtx, ...res }
    renderImportModal()
  })
  $('imp-start-row')?.addEventListener('change', async () => {
    if (!importCtx) return
    importCtx.dataStartRow = Math.max(0, Math.floor(num($('imp-start-row').value, 1)) - 1)
    await refreshImportPreview()
  })
  $('imp-unit')?.addEventListener('change', async () => {
    if (!importCtx) return
    importCtx.dimUnit = $('imp-unit').value
    await refreshImportPreview()
  })
  document.querySelectorAll('[data-ai-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = AI_PRESETS[btn.dataset.aiPreset]
      if (!p) return
      $('ai-base').value = p.apiBase
      $('ai-model').value = p.model
      if (p.apiKey) $('ai-key').value = p.apiKey
    })
  })
  $('btn-ai-save')?.addEventListener('click', () => {
    saveAiConfig({
      apiBase: $('ai-base').value.trim(),
      apiKey: $('ai-key').value.trim(),
      model: $('ai-model').value.trim()
    })
    closeAiModal()
    toast('AI 设置已保存')
  })
  $('btn-ai-clear')?.addEventListener('click', () => {
    saveAiConfig({})
    $('ai-base').value = ''
    $('ai-key').value = ''
    $('ai-model').value = ''
    toast('已清空 AI 设置')
  })
  window.addEventListener('resize', onResize)
}

async function init() {
  try {
    const core = await loadCore()
    state.container = core.containers?.normalizeContainer
      ? core.containers.normalizeContainer({ id: els.preset.value })
      : normalizeContainerFallback({ id: els.preset.value })
    state.settings = core.settings?.resolveSettings
      ? core.settings.resolveSettings({})
      : resolveSettingsFallback({})
    // 自动恢复上次未保存的本地草稿（关闭软件再打开不丢数据）
    let restoredDraft = false
    try {
      const raw = localStorage.getItem(DRAFT_KEY)
      if (raw) {
        const d = JSON.parse(raw)
        if (d?.format === 'containerpack-project' && Array.isArray(d.skus) && d.skus.length) {
          if (d.container) {
            state.container = core.containers?.normalizeContainer
              ? core.containers.normalizeContainer(d.container)
              : normalizeContainerFallback(d.container)
          }
          if (d.settings) {
            state.settings = core.settings?.resolveSettings
              ? core.settings.resolveSettings(d.settings)
              : resolveSettingsFallback(d.settings)
          }
          state.skus = core.cargo?.normalizeSkus
            ? core.cargo.normalizeSkus(d.skus)
            : d.skus.map((s, i) => normalizeSkuFallback(s, i))
          currentProjectName = d.name || ''
          updateProjectBadge()
          restoredDraft = true
        }
      }
    } catch { /* 忽略损坏草稿 */ }
    if (!restoredDraft) seedDefaultSkus()
    state.colorMap = colorMap(state.skus)
    scene3d = createScene3D(els.stage3d)
    views2d = createViews2D({ canvasTop: els.canvasTop, canvasSide: els.canvasSide })
    bindEvents()
    // 画布空白 / 3D 双击复位筛选态
    scene3d.setOnFilterReset(clearFilter)
    views2d.setOnBlankClick(clearFilter)
    loadHelpDoc()
    registerHooks()
    // 启动即把默认柜型 / 口径写入表单（规则框 0 也要显示）
    syncFormToState()
    renderAll()
  } catch (e) {
    console.error(e)
    toast('界面初始化失败：' + errMsg(e))
  }
}

init()
