/**
 * ContainerPack — 俯视 / 侧视二维图（契约 §10 / §18）
 * 几何按「柜门在 +x 端」计算；doorSide='left' 时仅把画面 x 镜像，坐标不变。
 * 快照（snapshot）在离屏固定尺寸画布上绘制，隐藏标签页下也能取到非空图。
 * §18.2：颜色只来自 core/colors.js；禁止刷灰、禁止按层派生明暗。
 * §18.5：命中件原色 opacity 1；其余件原色淡化到 0.55；onlyThis 时其余件不绘制。
 */
import { colorMap } from '../core/colors.js'

const WIRE = '#64748b'
const DOOR = '#0a0a0a'

export function createViews2D({ canvasTop, canvasSide } = {}) {
  if (!canvasTop || !canvasSide) throw new Error('createViews2D: canvasTop / canvasSide 缺失')

  const ctxTop = canvasTop.getContext('2d')
  const ctxSide = canvasSide.getContext('2d')

  let current = null // { container, candidate, skus, doorSide, settings }
  let filter = { key: null, only: false }
  let onBlankClick = null
  let disposed = false

  function setOnBlankClick(fn) {
    onBlankClick = typeof fn === 'function' ? fn : null
  }

  function clearCanvas(ctx, cv) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, cv.width, cv.height)
  }

  // 内容包围盒 + 7% 边距，scale = min(画布W/内容W, 画布H/内容H)，整体居中
  function fitCanvas(cw, ch, cx, cy, margin = 0.07) {
    const scale = Math.min(cw / (cx * (1 + 2 * margin)), ch / (cy * (1 + 2 * margin)))
    return { scale, ox: (cw - cx * scale) / 2, oy: (ch - cy * scale) / 2 }
  }

  function drawEmpty(ctx, cv, dpr, text) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#9ca3af'
    ctx.font = '13px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(text, cv.width / dpr / 2, cv.height / dpr / 2)
  }

  function drawReserveBand(ctx, L, W, pad, scale, doorSide, doorReserve) {
    // 门口内侧预留带（靠门端，俯视全宽）
    const bandW = Math.min(doorReserve, L) * scale
    const x0 = doorSide === 'left' ? pad : pad + L * scale - bandW
    ctx.save()
    ctx.fillStyle = '#f1f5f9'
    ctx.strokeStyle = '#cbd5e1'
    ctx.setLineDash([4, 3])
    ctx.fillRect(x0, pad, bandW, W * scale)
    ctx.strokeRect(x0, pad, bandW, W * scale)
    ctx.restore()
  }

  function paintTop(ctx, cv, dpr) {
    clearCanvas(ctx, cv)
    const ctn = current && current.container
    const candidate = current && current.candidate
    if (!ctn || !ctn.inner) { drawEmpty(ctx, cv, dpr, '暂无方案 — 点击「开始装柜」'); return }

    const { l: L, w: W } = ctn.inner
    const cw = cv.width / dpr
    const ch = cv.height / dpr
    const f = fitCanvas(cw, ch, L, W)
    const sx = (v) => f.ox + v * f.scale
    const sy = (py) => f.oy + py * f.scale

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // 柜体内框
    ctx.strokeStyle = WIRE
    ctx.lineWidth = 1
    ctx.strokeRect(sx(0), sy(0), L * f.scale, W * f.scale)

    const doorReserve = (current && current.settings && current.settings.doorReserve) || 30
    drawReserveBand(ctx, L, W, f.ox, f.scale, current.doorSide, doorReserve)

    const placements = (candidate && candidate.placements) || []
    const colors = colorMap(current.skus)
    const { key, only } = filter
    const showOrder = placements.length <= 60
    const showOrient = current.showOrientLabel !== false

    for (const p of placements) {
      const hit = key == null || p.skuCode === key
      // onlyThis：非命中件直接不绘制
      if (key != null && only && !hit) continue
      const base = colors[p.skuCode] || '#9ca3af'
      const dim = key != null && !hit
      ctx.fillStyle = base
      ctx.globalAlpha = dim ? 0.55 : 1
      const x = sx(p.x)
      const y = sy(p.y)
      const rw = p.l * f.scale
      const rh = p.w * f.scale
      ctx.fillRect(x, y, rw, rh)
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'
      ctx.lineWidth = 0.5
      ctx.strokeRect(x, y, rw, rh)
      ctx.globalAlpha = 1
      if (showOrient && rw >= 24 && rh >= 14) {
        const tag = p.orient || (Math.abs(p.l - p.w) < 1e-6 ? '正' : (p.l > p.w ? '纵' : '横'))
        const shortTag = rw >= 36 ? tag : tag.slice(0, 1)
        const text = p.kind === 'pallet' ? `托${shortTag}` : shortTag
        ctxTop_fillText(ctx, text, x + rw / 2, y + rh / 2)
      } else if (showOrder && p.orderNo != null) {
        ctxTop_fillText(ctx, String(p.orderNo), x + rw / 2, y + rh / 2)
      }
    }

    // 柜门双线门框 + 柜头/柜门标注（标注压在柜体内侧上沿，不画到柜体外）
    const doorX = current.doorSide === 'left' ? sx(0) : sx(L)
    ctx.strokeStyle = DOOR
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(doorX, sy(0)); ctx.lineTo(doorX, sy(W))
    const doorX2 = current.doorSide === 'left' ? doorX + 10 : doorX - 10
    ctx.moveTo(doorX2, sy(0)); ctx.lineTo(doorX2, sy(W))
    ctx.stroke()

    const noseX = current.doorSide === 'left' ? sx(L) : sx(0)
    labelInside(ctx, '柜头', noseX, sy(0) + 14, 'center')
    labelInside(ctx, '柜门', doorX, sy(0) + 14, 'center')
  }

  // 柜体内侧文字：半透明底 + 深色字，不超出柜体边界
  function labelInside(ctx, text, x, y, align) {
    ctx.save()
    ctx.font = '11px sans-serif'
    ctx.textAlign = align || 'left'
    ctx.textBaseline = 'middle'
    const tw = ctx.measureText(text).width
    const padX = 5
    const bx = align === 'center' ? x - tw / 2 - padX : x - padX
    const by = y - 8
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.strokeStyle = '#cbd5e1'
    ctx.lineWidth = 0.5
    roundRect(ctx, bx, by, tw + padX * 2, 16, 4)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#111'
    ctx.fillText(text, x, y)
    ctx.restore()
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
  }

  function ctxTop_fillText(ctx, text, x, y) {
    ctx.save()
    ctx.font = '600 10px "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const tw = ctx.measureText(text).width
    ctx.fillStyle = 'rgba(255,255,255,0.82)'
    ctx.fillRect(x - tw / 2 - 2, y - 6, tw + 4, 12)
    ctx.fillStyle = '#111'
    ctx.fillText(text, x, y)
    ctx.restore()
  }

  function paintSide(ctx, cv, dpr) {
    clearCanvas(ctx, cv)
    const ctn = current && current.container
    const candidate = current && current.candidate
    if (!ctn || !ctn.inner) { drawEmpty(ctx, cv, dpr, '暂无方案 — 点击「开始装柜」'); return }

    const { l: L, h: H } = ctn.inner
    const cw = cv.width / dpr
    const ch = cv.height / dpr
    const f = fitCanvas(cw, ch, L, H)
    const sx = (v) => f.ox + v * f.scale
    const sy = (pz) => ch - f.oy - pz * f.scale

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // 柜体内框
    ctxSide_strokeRect(ctx, sx(0), sy(H), L * f.scale, H * f.scale)

    // 顶部作业预留带
    const topReserve = (current && current.settings && current.settings.topReserve) || 50
    const bandH = Math.min(topReserve, H) * f.scale
    ctx.save()
    ctx.fillStyle = '#f1f5f9'
    ctx.strokeStyle = '#cbd5e1'
    ctx.setLineDash([4, 3])
    ctx.fillRect(sx(0), sy(H), L * f.scale, bandH)
    ctx.strokeRect(sx(0), sy(H), L * f.scale, bandH)
    ctx.restore()

    const placements = (candidate && candidate.placements) || []
    const colors = colorMap(current.skus)
    const { key, only } = filter

    for (const p of placements) {
      const hit = key == null || p.skuCode === key
      if (key != null && only && !hit) continue
      const base = colors[p.skuCode] || '#9ca3af'
      const dim = key != null && !hit
      ctx.fillStyle = base
      ctx.globalAlpha = dim ? 0.55 : 1
      const x = sx(p.x)
      const y = sy(p.z + p.h)
      ctx.fillRect(x, y, p.l * f.scale, p.h * f.scale)
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'
      ctx.lineWidth = 0.5
      ctx.strokeRect(x, y, p.l * f.scale, p.h * f.scale)
      ctx.globalAlpha = 1
    }

    // 层号线 + 层号标签（标签画在柜体内部左端，白底深字；层高不足 14px 只标首末层）
    const layers = (candidate && candidate.layers) || []
    const bands = layers.map((layer) => {
      const members = placements.filter((p) => p.layer === layer.index)
      if (!members.length) return { layer, zBot: layer.z, zTop: layer.z + 1 }
      const zBot = Math.min(...members.map((p) => p.z))
      const zTop = Math.max(...members.map((p) => p.z + p.h))
      return { layer, zBot, zTop }
    })
    ctx.strokeStyle = '#94a3b8'
    ctx.lineWidth = 0.5
    ctx.setLineDash([3, 3])
    bands.forEach((b, i) => {
      const y = sy(b.layer.z)
      ctx.beginPath()
      ctx.moveTo(sx(0), y); ctx.lineTo(sx(L), y)
      ctx.stroke()
      const bandPx = (b.zTop - b.zBot) * f.scale
      const isFirst = i === 0
      const isLast = i === bands.length - 1
      if (bandPx >= 14 || isFirst || isLast) {
        const cy = sy((b.zBot + b.zTop) / 2)
        labelInside(ctx, 'L' + (b.layer.index + 1), sx(0) + 10, cy, 'left')
      }
    })
    ctx.setLineDash([])

    // 堆叠高标记（标签压在柜体内侧右端）
    if (candidate && candidate.stackHeight != null) {
      const y = sy(candidate.stackHeight)
      ctx.strokeStyle = DOOR
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(sx(0), y); ctx.lineTo(sx(L), y)
      ctx.stroke()
      labelInside(ctx, '堆高 ' + candidate.stackHeight + 'mm', sx(L) - 10, y - 10, 'right')
    }

    // 柜门双线
    const doorX = current.doorSide === 'left' ? sx(0) : sx(L)
    ctx.strokeStyle = DOOR
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(doorX, sy(0)); ctx.lineTo(doorX, sy(H))
    const doorX2 = current.doorSide === 'left' ? doorX + 10 : doorX - 10
    ctx.moveTo(doorX2, sy(0)); ctx.lineTo(doorX2, sy(H))
    ctx.stroke()
  }

  function ctxSide_strokeRect(ctx, x, y, w, h) {
    ctx.strokeStyle = WIRE
    ctx.lineWidth = 1
    ctx.strokeRect(x, y, w, h)
  }

  // 点击命中判定：落在任一货物矩形内视为命中；否则视为画布空白，触发复位
  function hitTest(which, clientX, clientY) {
    const ctn = current && current.container
    if (!ctn || !ctn.inner) return false
    const placements = (current && current.candidate && current.candidate.placements) || []
    const cv = which === 'side' ? canvasSide : canvasTop
    const rect = cv.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return false
    const x = clientX - rect.left
    const y = clientY - rect.top

    if (which === 'side') {
      const { l: L, h: H } = ctn.inner
      const f = fitCanvas(rect.width, rect.height, L, H)
      const sx = (v) => f.ox + v * f.scale
      const sy = (pz) => rect.height - f.oy - pz * f.scale
      for (const p of placements) {
        if (x >= sx(p.x) && x <= sx(p.x + p.l) && y >= sy(p.z + p.h) && y <= sy(p.z)) return true
      }
    } else {
      const { l: L, w: W } = ctn.inner
      const f = fitCanvas(rect.width, rect.height, L, W)
      const sx = (v) => f.ox + v * f.scale
      const sy = (py) => f.oy + py * f.scale
      for (const p of placements) {
        if (x >= sx(p.x) && x <= sx(p.x + p.l) && y >= sy(p.y) && y <= sy(p.y + p.w)) return true
      }
    }
    return false
  }

  function draw() {
    if (disposed) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    paintTop(ctxTop, canvasTop, dpr)
    paintSide(ctxSide, canvasSide, dpr)
  }

  function render(payload) {
    current = payload || current
    draw()
  }

  // §18.6 统一筛选 API：{ key: sku.code|null, only: boolean }
  function setFilter(f) {
    filter = f || { key: null, only: false }
    draw()
  }

  function resize() {
    for (const cv of [canvasTop, canvasSide]) {
      const rect = cv.parentElement.getBoundingClientRect()
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      cv.width = Math.max(1, Math.round(rect.width * dpr))
      cv.height = Math.max(1, Math.round(rect.height * dpr))
      cv.style.width = rect.width + 'px'
      cv.style.height = rect.height + 'px'
    }
    draw()
  }

  function snapshot(name) {
    try {
      // 离屏固定尺寸画布绘制：隐藏标签页下宿主画布尺寸为 0 也能落图
      const cv = document.createElement('canvas')
      cv.width = 900
      cv.height = 520
      const ctx = cv.getContext('2d')
      if (name === 'side') paintSide(ctx, cv, 1)
      else paintTop(ctx, cv, 1)
      return cv.toDataURL('image/png')
    } catch (e) {
      console.error('snapshot 2D 失败', e)
      return ''
    }
  }

  function dispose() {
    disposed = true
    clearCanvas(ctxTop, canvasTop)
    clearCanvas(ctxSide, canvasSide)
  }

  canvasTop.addEventListener('click', (ev) => {
    if (!hitTest('top', ev.clientX, ev.clientY)) onBlankClick?.()
  })
  canvasSide.addEventListener('click', (ev) => {
    if (!hitTest('side', ev.clientX, ev.clientY)) onBlankClick?.()
  })

  return { render, setFilter, setOnBlankClick, resize, snapshot, dispose }
}
