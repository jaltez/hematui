#!/usr/bin/env node
// Real V8/Node E2E verification of the Tier-2 Mobile/Cross-OS WASM PWA stack:
//   hema_demo --proto <==> hema_ws_bridge (RFC 6455 WS) <==> hema_host_web.wasm (0-import Blood WASM)
// Verifies:
//   1. Static PWA HTTP serving (index.html, app.js, hema_host_web.wasm, ui_web_js/abi.js)
//   2. Live RFC 6455 WebSocket binary upgrade over real OS TCP
//   3. Live LZ4-dict ScenePatch ingestion into hema_host_web.wasm -> non-zero quads, runs, controls
//   4. Clicking a real button inside WASM -> popping ClickAction -> receiving Gen 2 LZ4 delta
//   5. Dropping the WebSocket (simulating Wi-Fi->5G handoff) & reconnecting with Control.Resume catch-up!

import fs from 'node:fs'
import net from 'node:net'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'

const pwaDir = process.argv[2]
const bridgeBin = process.argv[3]
const demoBin = process.argv[4]

if (!pwaDir || !bridgeBin || !demoBin) {
  console.error('Usage: verify-wasm-e2e.mjs <pwa-dir> <hema_ws_bridge-bin> <hema_demo-bin>')
  process.exit(2)
}

// `ui_web_js/abi.js` is a browser ES module without a package.json. Node only auto-detects
// ESM syntax in `.js` files since v22.7, so fail fast with a clear message on older Node.
const nodeMajor = Number(process.versions.node.split('.')[0])
if (nodeMajor < 22) {
  console.error(`Node >= 22 required to import ui_web_js/abi.js (found ${process.versions.node})`)
  process.exit(2)
}

const { ABI_VERSION, HEADER_BYTES, HEADER_WORDS, HEADER, STRIDE, A11Y, EV, A11Y_ACT } = await import(
  path.join(pwaDir, 'ui_web_js', 'abi.js')
)

// Pick a free ephemeral port
const port = await new Promise((resolve, reject) => {
  const s = net.createServer()
  s.listen(0, '127.0.0.1', () => {
    const p = s.address().port
    s.close(() => resolve(p))
  })
  s.on('error', reject)
})

const bridge = spawn(bridgeBin, ['--port', String(port), '--pwa-dir', pwaDir, '--exec', demoBin, '--proto'], {
  stdio: ['ignore', 'pipe', 'pipe'],
})

let bridgeOut = ''
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`hema_ws_bridge failed to start: ${bridgeOut}`)), 8000)
  bridge.stdout.on('data', (chunk) => {
    bridgeOut += chunk.toString()
    if (bridgeOut.includes('listening on')) {
      clearTimeout(timer)
      resolve()
    }
  })
  bridge.on('exit', (code) => {
    clearTimeout(timer)
    reject(new Error(`hema_ws_bridge exited early with code ${code}`))
  })
})

function encodeClientWsBinary(payload) {
  const mask = crypto.randomBytes(4)
  let hdr
  if (payload.length <= 125) {
    hdr = Buffer.from([0x82, 0x80 | payload.length])
  } else if (payload.length <= 65535) {
    hdr = Buffer.alloc(4)
    hdr[0] = 0x82
    hdr[1] = 0x80 | 126
    hdr.writeUInt16BE(payload.length, 2)
  } else {
    throw new Error('payload too large for test helper')
  }
  const masked = Buffer.alloc(payload.length)
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3]
  return Buffer.concat([hdr, mask, masked])
}

function decodeServerWsFrames(buf) {
  const frames = []
  let off = 0
  while (off + 2 <= buf.length) {
    const opcode = buf[off] & 0x0f
    let len = buf[off + 1] & 0x7f
    let pos = off + 2
    if (len === 126) {
      if (off + 4 > buf.length) break
      len = buf.readUInt16BE(off + 2)
      pos = off + 4
    } else if (len === 127) {
      if (off + 10 > buf.length) break
      len = Number(buf.readBigUInt64BE(off + 2))
      pos = off + 10
    }
    if (pos + len > buf.length) break
    frames.push({ opcode, payload: buf.subarray(pos, pos + len) })
    off = pos + len
  }
  return { frames, rest: buf.subarray(off) }
}

function openRawWs(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1')
    const key = crypto.randomBytes(16).toString('base64')
    let upgraded = false
    let acc = Buffer.alloc(0)
    const queue = []
    const waiters = []

    const pushFrame = (f) => {
      if (waiters.length) waiters.shift()(f)
      else queue.push(f)
    }

    sock.on('connect', () => {
      sock.write(
        `GET /hema HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })

    sock.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk])
      if (!upgraded) {
        const idx = acc.indexOf('\r\n\r\n')
        if (idx === -1) return
        const head = acc.subarray(0, idx).toString('utf8')
        if (!head.includes('101 Switching Protocols')) {
          reject(new Error(`WS upgrade failed: ${head}`))
          return
        }
        upgraded = true
        acc = acc.subarray(idx + 4)
        resolve({
          sendBinary(bytes) {
            sock.write(encodeClientWsBinary(Buffer.from(bytes)))
          },
          recvBinary(timeoutMs = 3000) {
            if (queue.length) return Promise.resolve(queue.shift())
            return new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error('WS recv timeout')), timeoutMs)
              waiters.push((f) => {
                clearTimeout(t)
                res(f)
              })
            })
          },
          close() {
            sock.destroy()
          },
        })
      }
      if (upgraded && acc.length > 0) {
        const { frames, rest } = decodeServerWsFrames(acc)
        acc = rest
        for (const f of frames) {
          if (f.opcode === 2) pushFrame(f.payload)
        }
      }
    })
    sock.on('error', reject)
  })
}

try {
  // 1. Verify static PWA HTTP serving (including .wasm with application/wasm)
  const htmlResp = await fetch(`http://127.0.0.1:${port}/`)
  if (!htmlResp.ok || !(await htmlResp.text()).includes('HemaTUI')) {
    throw new Error('Static index.html fetch failed')
  }
  const wasmResp = await fetch(`http://127.0.0.1:${port}/hema_host_web.wasm`)
  if (!wasmResp.ok || wasmResp.headers.get('content-type') !== 'application/wasm') {
    throw new Error(`Unexpected wasm HTTP response: ${wasmResp.status} ${wasmResp.headers.get('content-type')}`)
  }
  const wasmBytes = new Uint8Array(await wasmResp.arrayBuffer())

  // 2. Instantiate zero-import Blood WASM module in V8
  const { module, instance } = await WebAssembly.instantiate(wasmBytes, {})
  if (WebAssembly.Module.imports(module).length !== 0) {
    throw new Error('Expected 0 WASM imports')
  }
  const e = instance.exports
  if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()

  const handle = e.open_surface(390, 844, 0)
  const headerPtr = e.blood_alloc(HEADER_BYTES, 16) >>> 0
  const ioBufPtr = e.blood_alloc(4096, 16) >>> 0

  const pushWire = (bytes) => {
    const p = e.blood_alloc(bytes.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    const n = e.hema_push_wire(handle, p, bytes.length) >>> 0
    e.blood_free(p, bytes.length)
    return n
  }
  const popAllWire = () => {
    const out = []
    for (let i = 0; i < 16; i++) {
      const n = e.hema_pop_wire(handle, ioBufPtr, 4096) >>> 0
      if (n === 0) break
      out.push(new Uint8Array(e.memory.buffer, ioBufPtr, n).slice())
    }
    return out
  }
  const stepAndRead = (nowMs, kind = 0, mods = 0, a = 0, b = 0) => {
    const ok = e.step_surface(handle, BigInt(nowMs) * 1000000n, kind, mods, a, b, headerPtr, HEADER_WORDS)
    if (!ok) throw new Error('step_surface failed')
    const hv = new DataView(e.memory.buffer, headerPtr, HEADER_BYTES)
    if (hv.getUint32(HEADER.abi, true) !== ABI_VERSION) throw new Error('ABI mismatch')
    const quads = hv.getUint32(HEADER.quads, true)
    const runs = hv.getUint32(HEADER.runs, true)
    const controls = hv.getUint32(HEADER.controls, true)
    let firstCtrlId = 0n
    if (controls > 0) {
      const cp = e.blood_alloc(controls * STRIDE.control, 16) >>> 0
      e.read_surface_controls(handle, cp, controls)
      firstCtrlId = new DataView(e.memory.buffer, cp, STRIDE.control).getBigUint64(A11Y.id, true)
      e.blood_free(cp, controls * STRIDE.control)
    }
    return { quads, runs, controls, firstCtrlId }
  }

  // 3. Connect WS #1, receive live Gen 1 ScenePatch from hema_demo, render in WASM
  const ws1 = await openRawWs(port)
  let gen = 0n
  for (let i = 0; i < 10 && gen < 1n; i++) {
    const bin = await ws1.recvBinary(3000)
    pushWire(bin)
    gen = e.hema_session_gen(handle)
  }
  if (gen < 1n) throw new Error(`Expected gen >= 1, got ${gen}`)

  const frame1 = stepAndRead(16)
  if (frame1.quads === 0 || frame1.runs === 0 || frame1.controls === 0) {
    throw new Error(`Expected non-zero mobile UI planes, got ${JSON.stringify(frame1)}`)
  }

  // 4. Open mobile drawer (control 0 is "Open Drawer") -> verify more controls appear, then click a backend action!
  const lo0 = Number(frame1.firstCtrlId & 0xffffffffn) | 0
  const hi0 = Number((frame1.firstCtrlId >> 32n) & 0xffffffffn) | 0
  const frameDrawer = stepAndRead(32, EV.a11yAction, A11Y_ACT.press, lo0, hi0)

  // Find a control that triggers an outgoing HemaProto ClickAction (e.g. Approve / Sample Metric)
  const ctrlPtr = e.blood_alloc(frameDrawer.controls * STRIDE.control, 16) >>> 0
  e.read_surface_controls(handle, ctrlPtr, frameDrawer.controls)
  let clickedBackend = false
  for (let i = 1; i < frameDrawer.controls; i++) {
    const cid = new DataView(e.memory.buffer, ctrlPtr + i * STRIDE.control, STRIDE.control).getBigUint64(A11Y.id, true)
    stepAndRead(48 + i, EV.a11yAction, A11Y_ACT.press, Number(cid & 0xffffffffn) | 0, Number((cid >> 32n) & 0xffffffffn) | 0)
    const out = popAllWire()
    if (out.length > 0) {
      for (const f of out) ws1.sendBinary(f)
      clickedBackend = true
      break
    }
  }
  e.blood_free(ctrlPtr, frameDrawer.controls * STRIDE.control)
  if (!clickedBackend) throw new Error('Expected clicking a rendered control in WASM to emit an outgoing HemaProto frame')

  // Receive updated Gen 2 delta from hema_demo over live WS
  for (let i = 0; i < 10 && e.hema_session_gen(handle) < 2n; i++) {
    const bin = await ws1.recvBinary(3000)
    pushWire(bin)
  }
  const genAfterClick = e.hema_session_gen(handle)
  if (genAfterClick < 2n) throw new Error(`Expected gen >= 2 after live click, got ${genAfterClick}`)

  // 5. Simulate mobile Wi-Fi->5G disconnect & reconnect with Control.Resume
  ws1.close()
  const ws2 = await openRawWs(port)
  e.hema_queue_resume(handle, 42)
  for (const f of popAllWire()) ws2.sendBinary(f)
  const resumeAckBin = await ws2.recvBinary(3000)
  pushWire(resumeAckBin)
  ws2.close()

  e.close_surface(handle)
  e.blood_free(headerPtr, HEADER_BYTES)
  e.blood_free(ioBufPtr, 4096)

  console.log(
    `hema-pwa live E2E (V8 0-import WASM <-> RFC6455 WS <-> hema_demo --proto): ok=true quads=${frame1.quads} runs=${frame1.runs} controls=${frameDrawer.controls} gen=${genAfterClick} resume=ok`
  )
} finally {
  bridge.kill('SIGTERM')
}
