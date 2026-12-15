/**
 * ContainerPack — 3D 可视化（契约 §10 / §14 / §18）
 * 坐标系：模型 x=柜长(柜头→柜门)，y=柜宽，z=向上；Three.js 映射为 three(x, z, y)。
 * 几何永远按「柜门在 +x 端」计算；doorSide 只切换门框/标注/顺序箭头的画面端位，不改坐标。
 * §18.2：颜色只来自 core/colors.js，同一规格只允许一个颜色；禁止按层派生明暗。
 * §18.6：货物材质 MeshBasicMaterial；筛选降透明仅用于非命中件。
 */
import * as THREE from 'three'
import { OrbitControls } from '../vendor/OrbitControls.js'
import { colorMap } from '../core/colors.js'

const WIRE_COLOR = 0x64748b
const DOOR_COLOR = 0x0a0a0a

export function createScene3D(host) {
  if (!host) throw new Error('createScene3D: host element 缺失')

  let renderer, scene, camera, controls, raycaster
  let containerGroup = null
  let anchorNose = null   // x=0 端（柜头物理端）
  let anchorDoor = null  // x=L 端（柜门物理端）
  let cargoGroup = null
  let orderArrow = null
  let labelNose = null
  let labelDoor = null

  let current = null // { container, candidate, skus, doorSide, showOrientLabel }
  let filter = { key: null, only: false }
  let onFilterReset = null
  let disposed = false
  const faceMatCache = new Map() // key -> THREE.MeshBasicMaterial (含方向文字贴图)

  function getFaceMaterial(baseHex, labelText, dim, faceW = 1, faceH = 1) {
    // 按面宽高比量化到 0.25 步长，画布比例与实体面一致，彻底消除文字被拉扁/拉长
    const rawRatio = (faceW > 0 && faceH > 0) ? (faceW / faceH) : 1
    const ratio = Math.max(0.25, Math.min(4, Math.round(rawRatio * 4) / 4))
    const key = `${baseHex}|${labelText || ''}|${dim ? 1 : 0}|${ratio}`
    if (faceMatCache.has(key)) return faceMatCache.get(key)
    if (!labelText) {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(baseHex),
        transparent: dim,
        opacity: dim ? 0.55 : 1
      })
      faceMatCache.set(key, mat)
      return mat
    }
    const baseSide = 256
    const cw = ratio >= 1 ? Math.min(512, Math.round(baseSide * ratio)) : baseSide
    const ch = ratio >= 1 ? baseSide : Math.min(512, Math.round(baseSide / ratio))
    const cv = document.createElement('canvas')
    cv.width = cw
    cv.height = ch
    const ctx = cv.getContext('2d')
    // 整面填 SKU 原色，保持主色占比
    ctx.fillStyle = baseHex
    ctx.fillRect(0, 0, cw, ch)
    ctx.strokeStyle = 'rgba(0,0,0,0.22)'
    ctx.lineWidth = 6
    ctx.strokeRect(3, 3, cw - 6, ch - 6)

    // 自动按画布短边与文本宽度缩放字号，保证清晰不溢出、不拉伸
    const text = labelText
    let fs = Math.round(Math.min(ch * 0.42, cw * 0.26))
    fs = Math.max(24, Math.min(72, fs))
    ctx.font = `700 ${fs}px "Microsoft YaHei", "PingFang SC", sans-serif`
    let tw = ctx.measureText(text).width
    const maxTextW = cw * 0.78
    if (tw > maxTextW) {
      fs = Math.max(20, Math.floor(fs * (maxTextW / tw)))
      ctx.font = `700 ${fs}px "Microsoft YaHei", "PingFang SC", sans-serif`
      tw = ctx.measureText(text).width
    }
    const padX = Math.round(fs * 0.36)
    const padY = Math.round(fs * 0.24)
    const pw = Math.min(cw - 16, tw + padX * 2)
    const ph = Math.min(ch - 16, fs + padY * 2)
    const px = (cw - pw) / 2
    const py = (ch - ph) / 2
    const r = Math.min(12, ph / 3)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.beginPath()
    ctx.moveTo(px + r, py)
    ctx.arcTo(px + pw, py, px + pw, py + ph, r)
    ctx.arcTo(px + pw, py + ph, px, py + ph, r)
    ctx.arcTo(px, py + ph, px, py, r)
    ctx.arcTo(px, py, px + pw, py, r)
    ctx.closePath()
    ctx.fill()
    ctx.fillStyle = '#111113'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, cw / 2, ch / 2 + 1)

    const tex = new THREE.CanvasTexture(cv)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: dim,
      opacity: dim ? 0.55 : 1
    })
    faceMatCache.set(key, mat)
    return mat
  }

  function boxMaterials(baseHex, labelText, dim, l, h, w) {
    if (!labelText) return getFaceMaterial(baseHex, '', dim, 1, 1)
    const plain = getFaceMaterial(baseHex, '', dim, 1, 1)
    // BoxGeometry(l, h, w) 面尺寸：
    // +X(0): 宽 w, 高 h | +Y(2 顶面): 宽 l, 高 w | +Z(4 前侧面): 宽 l, 高 h
    const sideX = getFaceMaterial(baseHex, labelText, dim, w, h)
    const topY = getFaceMaterial(baseHex, labelText, dim, l, w)
    const sideZ = getFaceMaterial(baseHex, labelText, dim, l, h)
    return [sideX, plain, topY, plain, sideZ, plain]
  }

  init()

  function init() {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setClearColor(0xfafafa, 1)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    host.appendChild(renderer.domElement)

    scene = new THREE.Scene()
    scene.background = new THREE.Color(0xfafafa)

    camera = new THREE.PerspectiveCamera(45, 1, 1, 50000)
    camera.position.set(1800, 1600, 1800)

    controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.target.set(0, 0, 0)

    raycaster = new THREE.Raycaster()

    containerGroup = new THREE.Group()
    anchorNose = new THREE.Group()
    anchorDoor = new THREE.Group()
    cargoGroup = new THREE.Group()
    scene.add(containerGroup, anchorNose, anchorDoor, cargoGroup)

    window.addEventListener('resize', resize)
    renderer.domElement.addEventListener('dblclick', reset)
    renderer.domElement.addEventListener('pointerdown', onPointerDown)

    const loop = () => {
      if (disposed) return
      controls.update()
      renderer.render(scene, camera)
      requestAnimationFrame(loop)
    }
    loop()
    resize()
  }

  function clearGroup(g) {
    while (g.children.length) g.remove(g.children[0])
  }

  function buildContainer(ctn) {
    clearGroup(containerGroup)
    if (!ctn || !ctn.inner) return
    const { l, w, h } = ctn.inner
    const box = new THREE.BoxGeometry(l, h, w)
    const face = new THREE.Mesh(box, new THREE.MeshBasicMaterial({
      color: WIRE_COLOR, transparent: true, opacity: 0.05, side: THREE.DoubleSide
    }))
    face.position.set(l / 2, h / 2, w / 2)
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(box),
      new THREE.LineBasicMaterial({ color: WIRE_COLOR })
    )
    edges.position.copy(face.position)
    containerGroup.add(face, edges)
  }

  function buildDoorFrame(ctn, anchor) {
    clearGroup(anchor)
    if (!ctn || !ctn.inner) return
    const { l, w, h } = ctn.inner
    const x = anchor === anchorDoor ? l : 0
    const x2 = anchor === anchorDoor ? x - 30 : x + 30
    // 150mm 深的双线门框视觉标记（檐口双线 + 远端截面）
    const DEPTH = 150
    const xFar = anchor === anchorDoor ? x - DEPTH : x + DEPTH
    const corners = [[0, 0], [0, w], [h, w], [h, 0]] // [y, z]
    const pairs = [[0, 1], [1, 2], [2, 3], [3, 0]]
    const pts = []
    // 端面双线框（x 与 x2）
    for (const [a, b] of pairs) {
      const [y1, z1] = corners[a]; const [y2, z2] = corners[b]
      pts.push(x, y1, z1, x, y2, z2)
      pts.push(x2, y1, z1, x2, y2, z2)
    }
    for (const [y, z] of corners) pts.push(x, y, z, x2, y, z)
    // 檐口双线：顶 / 底两条纵向线连到 150mm 远端，远端再补一圈截面
    for (const [y, z] of corners) {
      pts.push(x, y, z, xFar, y, z)
    }
    for (const [a, b] of pairs) {
      const [y1, z1] = corners[a]; const [y2, z2] = corners[b]
      pts.push(xFar, y1, z1, xFar, y2, z2)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: DOOR_COLOR }))
    anchor.add(lines)
  }

  function makeLabel(text, ctn) {
    const { l, w, h } = ctn.inner
    // 标签字高：max(柜高×18%, 柜体对角线×8%)；Sprite 始终面向相机，depthTest 关闭不被货物遮挡
    const diag = Math.sqrt(l * l + w * w + h * h)
    const labelH = Math.max(h * 0.18, diag * 0.08)
    const fs = Math.round(labelH * 0.78)
    const pad = Math.round(fs * 0.4)
    const cv = document.createElement('canvas')
    let ctx = cv.getContext('2d')
    ctx.font = `600 ${fs}px sans-serif`
    const tw = Math.ceil(ctx.measureText(text).width)
    cv.width = tw + pad * 2
    cv.height = fs + pad * 2
    ctx = cv.getContext('2d')
    // 半透明白底，保证压在深色货物上时标注仍是中性深灰、不偏红
    ctx.fillStyle = 'rgba(255,255,255,0.92)'
    ctx.fillRect(0, 0, cv.width, cv.height)
    ctx.font = `600 ${fs}px sans-serif`
    ctx.fillStyle = '#0a0a0a'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, pad, cv.height / 2)
    const tex = new THREE.CanvasTexture(cv)
    const mat = new THREE.SpriteMaterial({ map: tex, color: 0xffffff, depthTest: false, transparent: true })
    const sprite = new THREE.Sprite(mat)
    const labelW = labelH * (cv.width / cv.height)
    sprite.scale.set(labelW, labelH, 1)
    return sprite
  }

  function buildLabels(ctn, doorSide) {
    if (labelNose) { anchorNose.remove(labelNose); labelNose = null }
    if (labelDoor) { anchorDoor.remove(labelDoor); labelDoor = null }
    if (!ctn || !ctn.inner) return
    const { l, w, h } = ctn.inner
    // 标注随 doorSide 镜像换端：right → 柜门在 +x；left → 柜门在 -x（坐标不变）
    const doorAnchor = doorSide === 'left' ? anchorNose : anchorDoor
    const noseAnchor = doorSide === 'left' ? anchorDoor : anchorNose
    labelDoor = makeLabel('柜门', ctn)
    labelDoor.position.set(
      doorAnchor === anchorDoor ? l + 30 : -30,
      h + 20, w / 2
    )
    labelNose = makeLabel('柜头', ctn)
    labelNose.position.set(
      noseAnchor === anchorDoor ? l + 30 : -30,
      h + 20, w / 2
    )
    doorAnchor.add(labelDoor)
    noseAnchor.add(labelNose)
  }

  function buildOrderArrow(ctn, doorSide) {
    if (orderArrow) { scene.remove(orderArrow); orderArrow = null }
    if (!ctn || !ctn.inner) return
    const { l, w, h } = ctn.inner
    const dir = doorSide === 'left' ? new THREE.Vector3(-1, 0, 0) : new THREE.Vector3(1, 0, 0)
    const origin = doorSide === 'left'
      ? new THREE.Vector3(l, h + 30, w / 2)
      : new THREE.Vector3(0, h + 30, w / 2)
    orderArrow = new THREE.ArrowHelper(dir, origin, Math.min(l, 1200), DOOR_COLOR, 60, 36)
    scene.add(orderArrow)
  }

  // 描边细线：同规格一色，件与件之间用 #111111 细线分隔
  function addEdges(mesh, dim) {
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: dim ? 0.18 : 0.35 })
    )
    edge.position.copy(mesh.position)
    cargoGroup.add(edge)
  }

  function renderCargo() {
    clearGroup(cargoGroup)
    const candidate = current && current.candidate
    const placements = (candidate && candidate.placements) || []
    if (!placements.length) return
    const colors = colorMap(current.skus)
    const { key, only } = filter
    const showLabel = current.showOrientLabel !== false

    if (placements.length > 800) {
      const geo = new THREE.BoxGeometry(1, 1, 1)
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff })
      const inst = new THREE.InstancedMesh(geo, mat, placements.length)
      const m = new THREE.Matrix4()
      const col = new THREE.Color()
      let idx = 0
      for (const p of placements) {
        const hit = key == null || p.skuCode === key
        // onlyThis：非命中件直接不加入 group（不留 visible=false 占位）
        if (key != null && only && !hit) continue
        m.makeScale(p.l, p.h, p.w)
        m.setPosition(p.x + p.l / 2, p.z + p.h / 2, p.y + p.w / 2)
        inst.setMatrixAt(idx, m)
        col.set(colors[p.skuCode] || '#9ca3af')
        inst.setColorAt(idx, col)
        idx++
      }
      inst.count = idx
      inst.instanceMatrix.needsUpdate = true
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true
      cargoGroup.add(inst)
      return
    }

    for (const p of placements) {
      const hit = key == null || p.skuCode === key
      if (key != null && only && !hit) continue
      const base = colors[p.skuCode] || '#9ca3af'
      const dim = key != null && !hit
      const rawOrient = p.orient || (Math.abs(p.l - p.w) < 1e-6 ? '正放' : (p.l > p.w ? '纵放' : '横放'))
      const tag = showLabel ? (p.kind === 'pallet' ? `托·${rawOrient}` : rawOrient) : ''

      if (p.kind === 'pallet') {
        // 托盘单元：底部托板 + 按箱子真实尺寸排在托盘上的一个个小箱子（不拉伸放大）
        const boardH = Math.min(p.h, p.palletH > 0 ? p.palletH : 150)
        const goodsH = Math.max(0, p.h - boardH)
        const boardMat = getFaceMaterial('#9c6b3f', '', dim, 1, 1)
        const board = new THREE.Mesh(new THREE.BoxGeometry(p.l, boardH, p.w), boardMat)
        board.position.set(p.x + p.l / 2, p.z + boardH / 2, p.y + p.w / 2)
        cargoGroup.add(board)
        addEdges(board, dim)

        const slots = Array.isArray(p.slots) && p.slots.length ? p.slots : null
        const layersOnPallet = Math.max(1, p.layersOnPallet || 1)
        const boxH = p.boxH > 0 ? p.boxH : (goodsH / layersOnPallet)

        if (slots && boxH > 0) {
          for (let iz = 0; iz < layersOnPallet; iz++) {
            const cz = p.z + boardH + iz * boxH
            for (const s of slots) {
              const bx = p.rotated ? (p.x + s.dy) : (p.x + s.dx)
              const by = p.rotated ? (p.y + s.dx) : (p.y + s.dy)
              const bl = p.rotated ? s.w : s.l
              const bw = p.rotated ? s.l : s.w
              const cOrient = Math.abs(bl - bw) < 1e-6 ? '正放' : (bl > bw ? '纵放' : '横放')
              const cTag = showLabel ? cOrient : ''
              const cMat = boxMaterials(base, cTag, dim, bl, boxH, bw)
              const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(bl, boxH, bw), cMat)
              boxMesh.position.set(bx + bl / 2, cz + boxH / 2, by + bw / 2)
              cargoGroup.add(boxMesh)
              addEdges(boxMesh, dim)
            }
          }
        } else if (goodsH > 0) {
          const mat = boxMaterials(base, tag, dim, p.l, goodsH, p.w)
          const goods = new THREE.Mesh(new THREE.BoxGeometry(p.l, goodsH, p.w), mat)
          goods.position.set(p.x + p.l / 2, p.z + boardH + goodsH / 2, p.y + p.w / 2)
          cargoGroup.add(goods)
          addEdges(goods, dim)
        }
      } else {
        const mat = boxMaterials(base, tag, dim, p.l, p.h, p.w)
        const geo = new THREE.BoxGeometry(p.l, p.h, p.w)
        const mesh = new THREE.Mesh(geo, mat)
        mesh.position.set(p.x + p.l / 2, p.z + p.h / 2, p.y + p.w / 2)
        cargoGroup.add(mesh)
        addEdges(mesh, dim)
      }
    }
  }

  // 按「柜体 + 货物」整体包围盒拟合相机，含 10% 余量，保证标注与柜体完整入画
  function computeBox() {
    const box = new THREE.Box3()
    const ctn = current && current.container
    if (ctn && ctn.inner) {
      box.setFromCenterAndSize(
        new THREE.Vector3(ctn.inner.l / 2, ctn.inner.h / 2, ctn.inner.w / 2),
        new THREE.Vector3(ctn.inner.l, ctn.inner.h, ctn.inner.w)
      )
    }
    const placements = (current && current.candidate && current.candidate.placements) || []
    for (const p of placements) {
      box.expandByPoint(new THREE.Vector3(p.x, p.z, p.y))
      box.expandByPoint(new THREE.Vector3(p.x + p.l, p.z + p.h, p.y + p.w))
    }
    return box.isEmpty() ? null : box
  }

  function fitCamera() {
    const box = computeBox()
    if (!box) return
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z) || 1
    const fovRad = THREE.MathUtils.degToRad(camera.fov)
    const dist = (maxDim / 2) / Math.tan(fovRad / 2) * 1.10
    const dir = new THREE.Vector3(1, 0.85, 1).normalize()
    controls.target.copy(center)
    camera.position.copy(center).add(dir.multiplyScalar(dist))
    camera.near = Math.max(1, dist / 100)
    camera.far = dist * 100
    camera.updateProjectionMatrix()
    controls.update()
  }

  function refresh() {
    if (!current) return
    buildContainer(current.container)
    buildDoorFrame(current.container, anchorDoor)
    buildDoorFrame(current.container, anchorNose)
    buildLabels(current.container, current.doorSide)
    buildOrderArrow(current.container, current.doorSide)
    renderCargo()
    fitCamera()
  }

  function render(payload) {
    current = payload || current
    refresh()
  }

  // §18.6 统一筛选 API：{ key: sku.code|null, only: boolean }
  function setFilter(f) {
    filter = f || { key: null, only: false }
    renderCargo()
  }

  function setOnFilterReset(fn) {
    onFilterReset = typeof fn === 'function' ? fn : null
  }

  function reset() {
    onFilterReset?.()
    fitCamera()
  }

  // 点 3D 空白处复位筛选态；命中货物则不动
  function onPointerDown(ev) {
    const rect = renderer.domElement.getBoundingClientRect()
    const pointer = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1
    )
    raycaster.setFromCamera(pointer, camera)
    const hits = raycaster.intersectObjects(cargoGroup.children, true).filter((h) => h.object.isMesh)
    if (!hits.length) onFilterReset?.()
  }

  function resize() {
    if (disposed) return
    const w = host.clientWidth || 1
    const h = host.clientHeight || 1
    renderer.setSize(w, h)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    fitCamera()
  }

  function snapshotDataURL() {
    try {
      let w = host.clientWidth
      let h = host.clientHeight
      // 隐藏状态下宿主尺寸为 0：按内容包围盒宽高比出离屏帧（柜长:柜高 ≈ 2.6:1 → 960×~370），避免上下留白
      if (w < 2 || h < 2) {
        const box = computeBox()
        let aspect = 2.6
        if (box) {
          const size = box.getSize(new THREE.Vector3())
          const vert = Math.max(size.y, size.z) || 1
          aspect = size.x / vert
        }
        w = 960
        h = Math.round(Math.min(560, Math.max(320, w / aspect)))
        renderer.setSize(w, h)
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        fitCamera()
      }
      renderer.render(scene, camera)
      return renderer.domElement.toDataURL('image/png')
    } catch (e) {
      console.error('snapshot 3D 失败', e)
      return ''
    }
  }

  function dispose() {
    disposed = true
    window.removeEventListener('resize', resize)
    renderer.domElement.removeEventListener('dblclick', reset)
    renderer.domElement.removeEventListener('pointerdown', onPointerDown)
    scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose()
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
        for (const mm of mats) {
          if (mm.map) mm.map.dispose()
          mm.dispose()
        }
      }
    })
    controls.dispose()
    renderer.dispose()
    if (renderer.domElement.parentElement === host) host.removeChild(renderer.domElement)
  }

  return { render, setFilter, setOnFilterReset, reset, resize, snapshotDataURL, dispose }
}
