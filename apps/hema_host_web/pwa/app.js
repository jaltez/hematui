import { ABI_VERSION, HEADER_BYTES, HEADER_WORDS, HEADER, STRIDE, A11Y, EV, A11Y_ACT } from './ui_web_js/abi.js'
import { readRuns } from './ui_web_js/render.js'

const canvas = document.getElementById('hema-canvas')
const ctx = canvas.getContext('2d')
const controlsLayer = document.getElementById('hema-controls')
const statusBadge = document.getElementById('status-badge')
const vpBadge = document.getElementById('vp-badge')
const wsInput = document.getElementById('ws-url')
const connectBtn = document.getElementById('connect-btn')
const stage = document.getElementById('stage')
const ptyInput = document.getElementById('pty-input')
const ptySendBtn = document.getElementById('pty-send')
const textEncoder = new TextEncoder()

const defaultProto = location.protocol === 'https:' ? 'wss:' : 'ws:'
wsInput.value = `${defaultProto}//${location.host || '127.0.0.1:8787'}/hema`

const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true })
const clientId = (Math.floor(Math.random() * 0x7fffffff) || 1) >>> 0

let wasm = null
let handle = 0n
let headerPtr = 0
let ws = null
let reconnectMs = 500
let reconnectTimer = null
let dirty = true

const planes = {
  quads: { ptr: 0, cap: 0, stride: STRIDE.quad },
  runs: { ptr: 0, cap: 0, stride: STRIDE.run },
  text: { ptr: 0, cap: 0, stride: 1 },
  controls: { ptr: 0, cap: 0, stride: STRIDE.control },
  names: { ptr: 0, cap: 0, stride: 1 },
  ioOut: { ptr: 0, cap: 0, stride: 1 },
}

function alloc(bytes) {
  const ptr = wasm.blood_alloc(bytes, 16) >>> 0
  if (!ptr) throw new Error(`blood_alloc(${bytes}) failed`)
  return ptr
}

function ensurePlane(p, count) {
  if (count <= p.cap) return
  if (p.ptr) wasm.blood_free(p.ptr, p.cap * p.stride)
  const nextCap = Math.max(count, p.cap * 2, 16)
  p.ptr = alloc(nextCap * p.stride)
  p.cap = nextCap
}

function isCoarsePointer() {
  return window.matchMedia && window.matchMedia('(pointer: coarse)').matches
}

function updateViewport() {
  const rect = stage.getBoundingClientRect()
  const w = Math.max(320, Math.round(rect.width || window.innerWidth))
  const h = Math.max(320, Math.round(rect.height || window.innerHeight - 56))
  const dpr = Math.min(window.devicePixelRatio || 1, 3)
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const cls = w >= 900 ? 'Wide' : w >= 600 ? 'Medium' : 'Compact'
  vpBadge.textContent = `${cls} · ${isCoarsePointer() ? 'Touch' : 'Pointer'} · ${w}×${h}`

  if (wasm && handle) {
    wasm.hema_set_viewport(handle, w, h, isCoarsePointer() ? 1 : 0)
    dirty = true
  }
}

function flushOutgoingWire() {
  if (!wasm || !handle || !ws || ws.readyState !== WebSocket.OPEN) return
  ensurePlane(planes.ioOut, 4096)
  for (let i = 0; i < 32; i++) {
    const n = wasm.hema_pop_wire(handle, planes.ioOut.ptr, planes.ioOut.cap) >>> 0
    if (n === 0) break
    if (n > planes.ioOut.cap) {
      ensurePlane(planes.ioOut, n)
      continue
    }
    const copy = new Uint8Array(wasm.memory.buffer, planes.ioOut.ptr, n).slice()
    ws.send(copy)
  }
}

function pushIncomingWire(arrayBuffer) {
  if (!wasm || !handle) return
  const bytes = new Uint8Array(arrayBuffer)
  if (bytes.length === 0) return
  const ptr = alloc(bytes.length)
  try {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes)
    const applied = wasm.hema_push_wire(handle, ptr, bytes.length) >>> 0
    if (applied > 0) {
      const gen = wasm.hema_session_gen(handle)
      statusBadge.textContent = `Live · gen ${gen}`
      statusBadge.className = 'pill live'
      dirty = true
    }
  } finally {
    wasm.blood_free(ptr, bytes.length)
  }
}

function rgba(r, g, b, a) {
  const sr = Math.round(Math.pow(Math.max(0, Math.min(1, r)), 1 / 2.2) * 255)
  const sg = Math.round(Math.pow(Math.max(0, Math.min(1, g)), 1 / 2.2) * 255)
  const sb = Math.round(Math.pow(Math.max(0, Math.min(1, b)), 1 / 2.2) * 255)
  return `rgba(${sr}, ${sg}, ${sb}, ${Math.max(0, Math.min(1, a))})`
}

function renderFrame(kind = 0, mods = 0, a = 0, b = 0) {
  if (!wasm || !handle) return
  const nowNs = BigInt(Math.round(performance.now() * 1e6))
  const ok = wasm.step_surface(handle, nowNs, kind, mods, a, b, headerPtr, HEADER_WORDS)
  if (!ok) return

  const hv = new DataView(wasm.memory.buffer, headerPtr, HEADER_BYTES)
  if (hv.getUint32(HEADER.abi, true) !== ABI_VERSION) return

  const nQuads = hv.getUint32(HEADER.quads, true)
  const nRuns = hv.getUint32(HEADER.runs, true)
  const nText = hv.getUint32(HEADER.textBytes, true)
  const nCtrl = hv.getUint32(HEADER.controls, true)
  const nNames = hv.getUint32(HEADER.nameBytes, true)

  ensurePlane(planes.quads, nQuads)
  ensurePlane(planes.runs, nRuns)
  ensurePlane(planes.text, nText)
  ensurePlane(planes.controls, nCtrl)
  ensurePlane(planes.names, nNames)

  const gotQuads = nQuads ? (wasm.read_surface_quads(handle, planes.quads.ptr, planes.quads.cap) >>> 0) : 0
  const gotRuns = nRuns ? (wasm.read_surface_runs(handle, planes.runs.ptr, planes.runs.cap) >>> 0) : 0
  const gotText = nText ? (wasm.read_surface_text(handle, planes.text.ptr, planes.text.cap) >>> 0) : 0
  const gotCtrl = nCtrl ? (wasm.read_surface_controls(handle, planes.controls.ptr, planes.controls.cap) >>> 0) : 0
  const gotNames = nNames ? (wasm.read_surface_names(handle, planes.names.ptr, planes.names.cap) >>> 0) : 0

  const buf = wasm.memory.buffer
  const rect = stage.getBoundingClientRect()
  ctx.clearRect(0, 0, rect.width, rect.height)

  // 1. Paint quads (panels, borders, buttons, sparkline bars, modal scrims)
  for (let i = 0; i < gotQuads; i++) {
    const dv = new DataView(buf, planes.quads.ptr + i * STRIDE.quad, STRIDE.quad)
    const x = dv.getFloat32(0, true)
    const y = dv.getFloat32(4, true)
    const w = dv.getFloat32(8, true)
    const h = dv.getFloat32(12, true)
    const tl = dv.getFloat32(16, true)
    const r = dv.getFloat32(32, true)
    const g = dv.getFloat32(36, true)
    const bl = dv.getFloat32(40, true)
    const al = dv.getFloat32(44, true)
    const br = dv.getFloat32(48, true)
    const bg = dv.getFloat32(52, true)
    const bb = dv.getFloat32(56, true)
    const ba = dv.getFloat32(60, true)
    const bw = dv.getFloat32(64, true)

    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, tl)
    else ctx.rect(x, y, w, h)
    if (al > 0.001) {
      ctx.fillStyle = rgba(r, g, bl, al)
      ctx.fill()
    }
    if (bw > 0.001 && ba > 0.001) {
      ctx.strokeStyle = rgba(br, bg, bb, ba)
      ctx.lineWidth = bw
      ctx.stroke()
    }
  }

  // 2. Paint text runs
  if (gotRuns > 0 && gotText > 0) {
    const runBytes = new Uint8Array(buf, planes.runs.ptr, gotRuns * STRIDE.run)
    const textBytes = new Uint8Array(buf, planes.text.ptr, gotText)
    const runs = readRuns(runBytes, textBytes)
    ctx.textBaseline = 'top'
    for (const run of runs) {
      ctx.font = `${run.weight || 400} ${Math.max(11, run.size || 13)}px ui-sans-serif, system-ui, monospace`
      ctx.fillStyle = rgba(run.r ?? 0.9, run.g ?? 0.92, run.b ?? 0.96, run.a ?? 1)
      ctx.fillText(run.text, run.x, run.y)
    }
  }

  // 3. Project clickable / tappable accessible controls
  controlsLayer.innerHTML = ''
  for (let i = 0; i < gotCtrl; i++) {
    const p = planes.controls.ptr + i * STRIDE.control
    const dv = new DataView(buf, p, STRIDE.control)
    const id = dv.getBigUint64(A11Y.id, true)
    const at = dv.getUint32(A11Y.labelAt, true)
    const len = dv.getUint32(A11Y.labelLen, true)
    const x = dv.getFloat32(A11Y.x, true)
    const y = dv.getFloat32(A11Y.y, true)
    const w = dv.getFloat32(A11Y.w, true)
    const h = dv.getFloat32(A11Y.h, true)
    const label = at + len <= gotNames ? textDecoder.decode(new Uint8Array(buf, planes.names.ptr + at, len)) : 'Action'

    const btn = document.createElement('button')
    btn.style.left = `${x}px`
    btn.style.top = `${y}px`
    btn.style.width = `${Math.max(w, 24)}px`
    btn.style.height = `${Math.max(h, 24)}px`
    btn.title = label
    btn.setAttribute('aria-label', label)
    btn.addEventListener('click', () => {
      const lo = Number(id & 0xffffffffn) | 0
      const hi = Number((id >> 32n) & 0xffffffffn) | 0
      renderFrame(EV.a11yAction, A11Y_ACT.press, lo, hi)
      flushOutgoingWire()
    })
    controlsLayer.appendChild(btn)
  }

  flushOutgoingWire()
}

function connectWs() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (ws) {
    try { ws.close() } catch {}
    ws = null
  }
  const url = wsInput.value.trim()
  statusBadge.textContent = 'Connecting…'
  statusBadge.className = 'pill warn'

  const sock = new WebSocket(url)
  sock.binaryType = 'arraybuffer'
  ws = sock

  sock.addEventListener('open', () => {
    reconnectMs = 500
    statusBadge.textContent = 'Connected · Syncing'
    statusBadge.className = 'pill live'
    if (wasm && handle) {
      wasm.hema_queue_resume(handle, clientId)
      flushOutgoingWire()
    }
  })

  sock.addEventListener('message', (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      pushIncomingWire(ev.data)
      renderFrame(0, 0, 0, 0)
    }
  })

  sock.addEventListener('close', () => {
    statusBadge.textContent = `Reconnecting (${reconnectMs}ms)…`
    statusBadge.className = 'pill warn'
    reconnectTimer = setTimeout(() => {
      reconnectMs = Math.min(reconnectMs * 2, 4000)
      connectWs()
    }, reconnectMs)
  })
}

async function boot() {
  try {
    const resp = await fetch('./hema_host_web.wasm')
    const bytes = await resp.arrayBuffer()
    const { module, instance } = await WebAssembly.instantiate(bytes, {})
    if (WebAssembly.Module.imports(module).length > 0) {
      throw new Error('Expected zero-import Blood WASM module')
    }
    wasm = instance.exports
    if (typeof wasm.__wasm_call_ctors === 'function') wasm.__wasm_call_ctors()

    const rect = stage.getBoundingClientRect()
    const w = Math.max(320, Math.round(rect.width || window.innerWidth))
    const h = Math.max(320, Math.round(rect.height || window.innerHeight - 56))
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 0
    handle = wasm.open_surface(w, h, reduced)
    headerPtr = alloc(HEADER_BYTES)

    updateViewport()
    renderFrame(0, 0, 0, 0)
    statusBadge.textContent = 'WASM Ready'
    connectWs()

    const tick = () => {
      if (dirty) {
        dirty = false
        renderFrame(0, 0, 0, 0)
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  } catch (err) {
    statusBadge.textContent = `Boot Error: ${err.message}`
    statusBadge.className = 'pill warn'
    console.error(err)
  }
}

function sendPtyLine() {
  if (!wasm || !handle || !ptyInput) return
  const line = ptyInput.value + '\n'
  const bytes = textEncoder.encode(line)
  const ptr = alloc(bytes.length)
  try {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes)
    wasm.hema_send_pty_bytes(handle, 1, ptr, bytes.length)
    flushOutgoingWire()
    ptyInput.value = ''
  } finally {
    wasm.blood_free(ptr, bytes.length)
  }
}

window.addEventListener('resize', updateViewport)
connectBtn.addEventListener('click', connectWs)
if (ptySendBtn) ptySendBtn.addEventListener('click', sendPtyLine)
if (ptyInput) {
  ptyInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      sendPtyLine()
    }
  })
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {})
}

boot()
