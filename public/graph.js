'use strict'
// The graph block: conversations as a slowly turning globe of stars. app.js calls drawGraph().

const KINDS = ['chat', 'task', 'project', 'system']
const COLORS = { chat: '#4a90ff', task: '#7ee8f0', project: '#ffa726', system: '#f0409a' }
// Shapes of radius 1, so colour is not the only difference.
const SHAPES = {
  chat: 'M1 0A1 1 0 1 1-1 0 1 1 0 1 1 1 0z', task: 'M-.8-.8H.8V.8H-.8z',
  project: 'M1.200 0A1.200 1.200 0 1 1-1.200 0 1.200 1.200 0 1 1 1.200 0zM.7 0A.7 .7 0 1 0-.7 0 .7 .7 0 1 0 .7 0z',
  system: 'M0-1.700Q.25-.25 1.700 0 .25 .25 0 1.700-.25 .25-1.700 0-.25-.25 0-1.700z'
}
const PAUSE = 'M-1.200-1.300H-.35V1.300H-1.200zM.35-1.300H1.200V1.300H.35z'
const PLAY = 'M-.9-1.400L1.400 0-.9 1.400z'
function icon(d, fill) {
  const make = (tag, attributes) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v)
    return el
  }
  const el = make('svg', { viewBox: '-1.800 -1.800 3.600 3.600', 'aria-hidden': 'true' })
  el.append(make('path', { d, fill }))
  return el
}

/** Point i of n spread evenly over a sphere. */
function onSphere(i, n, r) {
  const y = 1 - (2 * i + 1) / n
  const ring = Math.sqrt(1 - y * y)
  return { x: r * ring * Math.cos(i * 2.4), y: r * y, z: r * ring * Math.sin(i * 2.4) }
}

/** Places nodes in space: all repel, links pull. `old` keeps the places from last time, so little moves. */
function place(nodes, links, old) {
  const K = 62
  const degree = {}
  for (const id of links.flatMap(([a, b]) => [a, b])) degree[id] = (degree[id] || 0) + 1
  const at = nodes.map((n, i) => ({ ...(old.get(n.id) || onSphere(i, nodes.length, 300)) }))
  const index = new Map(nodes.map((n, i) => [n.id, i]))
  const known = nodes.filter((n) => old.has(n.id)).length > nodes.length / 2
  const steps = known ? 30 : 220
  const push = (m, dx, dy, dz, f) => { m.x += dx * f; m.y += dy * f; m.z += dz * f }
  for (let step = 0; step < steps; step++) {
    const move = at.map((p) => ({ x: -p.x * 0.2, y: -p.y * 0.2, z: -p.z * 0.2 })) // towards the middle
    // Every pair: fine for hundreds of nodes, but thousands would need an octree.
    for (let i = 0; i < at.length; i++) {
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[i].x - at[j].x || 0.1
        const dy = at[i].y - at[j].y
        const dz = at[i].z - at[j].z
        const f = (K * K) / (dx * dx + dy * dy + dz * dz)
        push(move[i], dx, dy, dz, f)
        push(move[j], dx, dy, dz, -f)
      }
    }
    for (const [a, b] of links) {
      const p = index.get(a)
      const q = index.get(b)
      const dx = at[p].x - at[q].x
      const dy = at[p].y - at[q].y
      const dz = at[p].z - at[q].z
      // Hubs pull less per link, or everything ends up in one lump around them.
      const f = Math.min(1, Math.hypot(dx, dy, dz) / K / 2) / Math.min(degree[a], degree[b])
      push(move[p], dx, dy, dz, -f)
      push(move[q], dx, dy, dz, f)
    }
    const limit = (known ? 6 : 50) * (1 - step / steps) + 0.5
    at.forEach((p, i) => {
      const length = Math.hypot(move[i].x, move[i].y, move[i].z) || 1
      push(p, move[i].x, move[i].y, move[i].z, Math.min(length, limit) / length)
    })
  }
  return new Map(nodes.map((n, i) => [n.id, at[i]]))
}

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const graph = {
  data: null, off: new Set(stored('crupier-graph-off', [])), picked: null, places: new Map(), structure: '',
  spin: stored('crupier-graph-spin', !calm), turn: { x: 0.25, y: 0 }, target: null, zoom: 1,
  stars: [], links: [], radius: 1, lit: null, hover: null, dragging: false,
  top: h('div', { className: 'top' }), canvas: h('canvas', { role: 'img', ariaLabel: t.graph }), side: h('aside')
}
ui.graph = panel('graph')
ui.graph.append(graph.top, h('div', { className: 'stage' }, graph.canvas, graph.side))

/** What the filters leave: whole environments (top bar) and kinds (this block). */
function graphShown(off = graph.off) {
  const { nodes, links, findings } = graph.data
  const here = new Set(nodes.filter((n) => !(n.source && hidden.has(n.source))).map((n) => n.id))
  const real = links.filter(([a, b]) => here.has(a) && here.has(b))
  const linked = new Set(real.flatMap(([a, b]) => [a, b]))
  // A folder weighs what its visible conversations spent.
  const spent = new Map()
  const tokens = new Map(nodes.map((n) => [n.id, n.tokens || 0]))
  for (const [a, b] of real) spent.set(b, (spent.get(b) || 0) + tokens.get(a))
  const shown = nodes.map((n) => (n.kind === 'project' ? { ...n, tokens: spent.get(n.id) || 0 } : n)).filter((n) => here.has(n.id) && !off.has(n.kind) && (n.kind === 'chat' || n.kind === 'task' || linked.has(n.id)))
  const ids = new Set(shown.map((n) => n.id))
  const drawnLinks = real.filter(([a, b]) => ids.has(a) && ids.has(b))
  if (off.has('chat')) {
    // Without conversations on screen, what they had in common is linked directly: how many shared it.
    const near = new Map()
    for (const [a, b] of real) if (ids.has(b) && !ids.has(a)) near.set(a, [...(near.get(a) || []), b])
    const shared = new Map()
    for (const list of near.values()) {
      list.sort().forEach((a, i) => list.slice(i + 1).forEach((b) => {
        const key = JSON.stringify([a, b])
        shared.set(key, (shared.get(key) || 0) + 1)
      }))
    }
    for (const [key, n] of shared) drawnLinks.push([...JSON.parse(key), n])
  }
  return {
    ids, nodes: shown, links: drawnLinks,
    findings: findings.filter((f) => f.ids.every((id) => ids.has(id)))
  }
}

// ---- Drawing ----

const paths = Object.fromEntries(KINDS.map((k) => [k, new Path2D(SHAPES[k])]))
const glows = {} // colour -> its halo, drawn once
function glow(color) {
  if (glows[color]) return glows[color]
  const el = h('canvas', { width: 128, height: 128 })
  const c = el.getContext('2d')
  const light = c.createRadialGradient(64, 64, 0, 64, 64, 64)
  light.addColorStop(0, color + 'b0')
  light.addColorStop(0.25, color + '40')
  light.addColorStop(1, color + '00')
  c.fillStyle = light
  c.fillRect(0, 0, 128, 128)
  return (glows[color] = el)
}
const sky = Array.from({ length: 700 }, (_, i) => ({ ...onSphere(i, 700, 1), size: 0.7 + ((i * 7919) % 100) / 90, jitter: ((i * 104729) % 100) / 100 }))

let frame = 0
const repaint = () => (frame ||= requestAnimationFrame(paint))

function rotated({ x, y, z }) {
  const { turn } = graph
  const x1 = x * Math.cos(turn.y) + z * Math.sin(turn.y)
  const z1 = z * Math.cos(turn.y) - x * Math.sin(turn.y)
  return { x: x1, y: y * Math.cos(turn.x) - z1 * Math.sin(turn.x), z: y * Math.sin(turn.x) + z1 * Math.cos(turn.x) }
}

let painted = 0
function paint(now = performance.now()) {
  const passed = Math.min(now - painted, 50) / 1000 // seconds, so it turns the same on any screen
  painted = now
  frame = 0
  const { canvas, turn, lit } = graph
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (!width || !height || !canvas.checkVisibility({ visibilityProperty: true })) return // drawGraph starts it again
  let moving = false
  if (graph.target) {
    const dx = graph.target.x - turn.x
    const dy = Math.atan2(Math.sin(graph.target.y - turn.y), Math.cos(graph.target.y - turn.y)) // the short way round
    const by = calm ? 1 : 1 - Math.exp(-6 * passed)
    turn.x += dx * by
    turn.y += dy * by
    if (Math.abs(dx) + Math.abs(dy) < 0.002) graph.target = null
    moving = true
  } else if (graph.spin && !graph.dragging && !graph.hover && !lit) {
    turn.y += 0.05 * passed
    moving = true
  }

  const ratio = devicePixelRatio
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
  }
  const c = canvas.getContext('2d')
  c.setTransform(ratio, 0, 0, ratio, 0, 0)
  c.globalAlpha = 1
  c.globalCompositeOperation = 'source-over'
  c.fillStyle = '#090b10'
  c.fillRect(0, 0, width, height)
  const middle = { x: width / 2, y: height / 2 }
  const reach = Math.min(width * 0.62, height) / 2 * 0.9
  const haze = c.createRadialGradient(middle.x, middle.y, 0, middle.x, middle.y, reach * 1.5)
  haze.addColorStop(0, '#24406a55')
  haze.addColorStop(0.6, '#1a254022')
  haze.addColorStop(1, '#090b1000')
  c.fillStyle = haze
  c.fillRect(0, 0, width, height)

  c.fillStyle = '#cdd8f0'
  for (const star of sky) { // far away: they turn with the globe but do not zoom
    const p = rotated(star)
    if (p.z > 0) continue
    c.globalAlpha = 0.15 + star.jitter * 0.5
    c.fillRect(middle.x + (p.x + (star.jitter - 0.5) * 0.3) * width * 0.75, middle.y + p.y * height * 0.9, star.size, star.size)
  }

  const far = graph.radius * 3
  const scale = (reach / graph.radius) * graph.zoom
  for (const star of graph.stars) {
    const p = rotated(star.at)
    const near = far / Math.max(far - p.z, far * 0.2)
    star.x = middle.x + p.x * near * scale
    star.y = middle.y + p.y * near * scale
    star.z = p.z
    star.r = star.size * near * Math.sqrt(graph.zoom)
    star.light = Math.max(0.45, Math.min(1, 0.78 + (p.z / graph.radius) * 0.33)) // the far side is dimmer
    star.on = !lit || lit.has(star.id)
  }

  c.globalCompositeOperation = 'lighter'
  for (const { a, b, n } of graph.links) {
    const on = lit && (graph.core.includes(a.id) || graph.core.includes(b.id))
    c.globalAlpha = on ? 0.75 : (lit ? 0.03 : 0.16) * Math.min(a.light, b.light)
    c.strokeStyle = on ? (a.kind === 'chat' ? b : a).color : '#7f9fd6'
    c.lineWidth = on ? Math.min(1 + Math.log10(n), 3) : 0.7
    c.beginPath()
    c.moveTo(a.x, a.y)
    c.lineTo(b.x, b.y)
    c.stroke()
  }
  for (const star of [...graph.stars].sort((a, b) => a.z - b.z)) {
    const light = star.on ? star.light : 0.12
    const halo = star.r * 4
    c.globalAlpha = light * 0.6
    c.globalCompositeOperation = 'lighter'
    c.drawImage(glow(star.color), star.x - halo, star.y - halo, halo * 2, halo * 2)
    c.globalCompositeOperation = 'source-over' // added light would wash the colours out
    c.globalAlpha = light
    c.save()
    c.translate(star.x, star.y)
    c.scale(star.r, star.r)
    c.fillStyle = star.color
    c.fill(paths[star.kind])
    c.restore()
  }

  // The most connected get their name first, the rest only where it fits. Names fade so a turn never flickers.
  c.globalCompositeOperation = 'source-over'
  c.font = '12px system-ui, sans-serif'
  c.textAlign = 'center'
  c.lineWidth = 3
  c.lineJoin = 'round'
  const taken = []
  let room = lit ? 40 : 14 * graph.zoom ** 2
  for (const star of graph.stars) {
    const half = (star.width ??= c.measureText(star.name).width / 2) + (star.shown ? 0 : 8)
    const y = star.y + star.r * 1.4 + 13
    const wanted = star === graph.hover || (star.on && room > 0 && (lit || star.z > 0) && star.x > half && star.x < width - half && y < height &&
      !taken.some((b) => Math.abs(b.x - star.x) < b.half + half && Math.abs(b.y - y) < 16))
    if (wanted) {
      taken.push({ x: star.x, y, half })
      room--
    }
    star.shown = Math.max(0, Math.min(1, (star.shown || 0) + (calm ? 1 : 4 * passed) * (wanted ? 1 : -1)))
    if (star.shown !== (wanted ? 1 : 0)) moving = true
    if (!star.shown) continue
    c.globalAlpha = star.shown * (lit ? 1 : star.light)
    c.strokeStyle = '#090b10'
    c.strokeText(star.name, star.x, y)
    c.fillStyle = '#e8edf7'
    c.fillText(star.name, star.x, y)
  }
  if (moving) repaint()
}
new ResizeObserver(repaint).observe(graph.canvas)

function resetView() {
  graph.zoom = 1
  graph.target = { x: 0.25, y: 0 }
  repaint()
}

const starAt = (e) => {
  const box = graph.canvas.getBoundingClientRect()
  const near = graph.stars.filter((s) => Math.hypot(s.x - e.clientX + box.x, s.y - e.clientY + box.y) < s.r + 7)
  return near.sort((a, b) => b.z - a.z)[0] || null
}
let travelled = 0
Object.assign(graph.canvas, {
  onpointerdown(e) {
    graph.canvas.setPointerCapture(e.pointerId)
    graph.dragging = true
    graph.target = null
    travelled = 0
  },
  onpointermove(e) {
    if (graph.dragging) {
      travelled += Math.abs(e.movementX) + Math.abs(e.movementY)
      graph.turn.y += e.movementX * 0.005 / graph.zoom
      graph.turn.x = Math.max(-1.5, Math.min(1.5, graph.turn.x - e.movementY * 0.005 / graph.zoom))
      return repaint()
    }
    const star = starAt(e)
    if (star === graph.hover) return
    graph.hover = star
    graph.canvas.style.cursor = star ? 'pointer' : ''
    lightUp(star?.id || graph.picked)
  },
  onpointerup(e) {
    graph.dragging = false
    if (travelled < 5) pickNode(starAt(e)?.id || null)
    repaint()
  },
  onpointercancel() { graph.dragging = false; repaint() },
  onpointerleave() { graph.hover = null; lightUp(graph.picked) }
})
graph.canvas.addEventListener('wheel', (e) => {
  e.preventDefault()
  graph.zoom = Math.max(0.6, Math.min(6, graph.zoom * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 200)))
  repaint()
}, { passive: false })

/** Chooses a node and turns the globe until it is in front. */
function pickNode(id) {
  graph.picked = id
  const at = graph.places.get(id)
  if (at) graph.target = { y: -Math.atan2(at.x, at.z), x: Math.atan2(at.y, Math.hypot(at.x, at.z)) }
  drawGraph()
}

/** Leaves only these nodes, their neighbours and the links between them in full light. */
function lightUp(...ids) {
  graph.core = ids.filter(Boolean)
  graph.lit = graph.core.length
    ? new Set([...graph.core, ...graph.links.filter(({ a, b }) => graph.core.includes(a.id) || graph.core.includes(b.id)).flatMap(({ a, b }) => [a.id, b.id])])
    : null
  repaint()
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The message for a real analysis. Nothing is sent until the person presses Send. */
function analysisMessage({ nodes, links, findings }) {
  const name = new Map(nodes.map((n) => [n.id, n]))
  const chats = nodes.filter((n) => n.kind === 'chat').sort((a, b) => b.tokens + b.cached / 10 - a.tokens - a.cached / 10).slice(0, 30)
  const rows = chats.map((n) => {
    const near = links.filter(([a]) => a === n.id).sort((a, b) => b[2] - a[2]).map(([, b, count]) => ({ ...name.get(b), count }))
    const of = (kind) => near.filter((x) => x.kind === kind)
    return `- ${[
      `«${n.label}»: ${sourceName(n.source)}`, t[n.status].toLowerCase(), n.model && modelName(n.model), n.runs > 1 && t.runs(n.runs),
      t.tokensAndContext(...[n.tokens, n.cached, n.context].map((x) => compact.format(x))).replace(/\.$/, ''),
      of('project').length && `${t.project.toLowerCase()} ${of('project')[0].label}`,
      of('system').length && `${t.kinds.system.toLowerCase()}: ${of('system').slice(0, 6).map((x) => `${x.label} ×${x.count}`).join(' ')}`,
      of('task').length && `${t.kinds.task.toLowerCase()}: ${of('task').length}`
    ].filter(Boolean).join(', ')}`
  })
  return [t.analysisAsk, '', ...findings.map((f) => `- ${findingText(f, name)}`), '', t.analysisData, ...rows].join('\n')
}
const findingText = ({ type, ids, n, cached }, nodes) => t[type](...ids.slice(0, 2).map((id) => cut(nodes.get(id).label, 60)), type === 'overlap' || type === 'sameTask' ? n : compact.format(n), compact.format(cached || 0))

function drawGraph() {
  if (!graph.data) return
  const shown = graphShown()
  const byName = new Map(shown.nodes.map((n) => [n.id, n]))
  if (!shown.ids.has(graph.picked)) graph.picked = null
  const all = graphShown(new Set()).nodes // a kind that is switched off still says how many it has
  const count = (kind) => all.filter((n) => n.kind === kind).length

  redraw(graph.top, [KINDS.map(count), [...graph.off], graph.spin], () => {
    const toggle = (key, label, on, flip) => {
      const el = keyed(key, button(label, () => { flip(); drawGraph() }))
      el.setAttribute('aria-pressed', on)
      return el
    }
    return [
      ...KINDS.map((kind) => toggle(kind, h('span', {}, icon(SHAPES[kind], COLORS[kind]), `${t.kinds[kind]} ${count(kind)}`), !graph.off.has(kind), () => {
        if (!graph.off.delete(kind)) graph.off.add(kind)
        store('crupier-graph-off', [...graph.off])
      })),
      keyed('spin', button(h('span', {}, icon(graph.spin ? PAUSE : PLAY, 'currentColor'), graph.spin ? t.pause : t.spin), () => {
        store('crupier-graph-spin', (graph.spin = !graph.spin))
        drawGraph()
      })),
      button(t.center, resetView),
      button(t.analyse, () => startChat(t.analysisTitle, analysisMessage(graphShown(new Set()))), 'primary')
    ]
  })

  const structure = JSON.stringify([shown.nodes.map((n) => [n.id, n.label, Math.round(Math.sqrt(n.tokens || 0) / 100)]), shown.links])
  if (graph.structure !== structure) {
    graph.structure = structure
    const places = place(shown.nodes, shown.links, graph.places)
    // A few loose nodes drift far away: bring them close, or the rest looks tiny.
    const distance = (p) => Math.hypot(p.x, p.y, p.z)
    const sorted = [...places.values()].map(distance).sort((a, b) => a - b)
    graph.radius = sorted[Math.floor(sorted.length * 0.9)] || 1
    for (const p of places.values()) {
      const by = Math.min(1, (graph.radius * 1.15) / distance(p))
      p.x *= by; p.y *= by; p.z *= by
    }
    graph.places = places
    const most = (kind) => Math.max(1, ...shown.nodes.filter((n) => n.kind === kind).map((n) => n.tokens))
    const share = (n) => Math.sqrt(n.tokens / most(n.kind))
    const degree = (id) => shown.links.filter(([a, b]) => a === id || b === id).length
    const before = new Map(graph.stars.map((s) => [s.id, s.shown]))
    graph.stars = shown.nodes.map((n) => ({
      id: n.id, kind: n.kind, color: COLORS[n.kind], name: cut(n.label, 32), at: places.get(n.id), degree: degree(n.id), shown: before.get(n.id),
      size: n.kind === 'chat' ? 3 + 7 * share(n) : n.kind === 'project' ? 3.5 + 8 * share(n) : n.kind === 'task' ? 3.5 : 4
    })).sort((a, b) => b.degree - a.degree)
    const star = new Map(graph.stars.map((s) => [s.id, s]))
    graph.links = shown.links.map(([a, b, n]) => ({ a: star.get(a), b: star.get(b), n }))
    graph.hover = null
  }
  lightUp(graph.hover?.id || graph.picked)

  const near = shown.links.filter(([a, b]) => a === graph.picked || b === graph.picked)
    .map(([a, b, n]) => [byName.get(a === graph.picked ? b : a), n]).sort((x, y) => y[1] - x[1])
  redraw(graph.side, [graph.picked, byName.get(graph.picked), near, shown.findings], () => {
    const node = byName.get(graph.picked)
    if (!node) {
      return [h('h2', {}, t.findings),
        !shown.findings.length && h('p', { className: 'hint' }, t.noFindings),
        ...shown.findings.map((f) => {
          const el = button(findingText(f, byName), () => pickNode(f.ids[0]), 'finding')
          el.onmouseenter = el.onfocus = () => lightUp(...f.ids)
          el.onmouseleave = el.onblur = () => lightUp(graph.picked)
          return el
        }),
        h('p', { className: 'hint' }, t.graphHint)]
    }
    return [
      button(`← ${t.findings}`, () => pickNode(null)),
      h('h2', {}, node.label),
      node.kind === 'chat' && h('p', { className: 'hint' }, `${sourceName(node.source)}, ${t[node.status].toLowerCase()}. ${t.tokensAndContext(...[node.tokens, node.cached, node.context].map((x) => compact.format(x)))}`),
      node.kind === 'chat' && button(t.openChat, () => attempt(() => openTopic(node.id)), 'primary'),
      node.kind === 'project' && h('p', { className: 'hint' }, `${t.fresh}: ${compact.format(node.tokens)}`),
      node.kind === 'task' && h('p', { className: 'hint' }, node.status || t.noStatus),
      node.kind === 'task' && /^https:\/\//.test(node.url) && h('a', { href: node.url, target: '_blank', rel: 'noreferrer' }, t.openNotion),
      ...KINDS.map((kind) => {
        const mine = near.filter(([n]) => n.kind === kind)
        return mine.length && h('section', {}, h('h2', {}, `${t.kinds[kind]} `, h('span', {}, String(mine.length))),
          mine.map(([n]) => button(n.label, () => pickNode(n.id), 'link')))
      })
    ]
  })
}
