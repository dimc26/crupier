'use strict'
// How conversations, tasks, projects and systems relate, and what that suggests. No I/O, no AI.

const SYSTEMS = [
  [/notion/i, 'Notion'], [/jira|confluence|atlassian|__execute(Read|Write|Destructive)$/i, 'Atlassian'],
  [/microsoft|outlook|teams_|sharepoint/i, 'Microsoft 365'], [/google_drive/i, 'Google Drive'],
  [/claude-in-chrome/, 'Chrome'], [/Claude_Browser/, 'Claude Browser'], [/^Web(Search|Fetch)$/, 'Web']
]
const INTERNAL = /^mcp__(ccd_|terminal__|visualize__|cowork)/ // the host app talking to itself
const CLI = /(?:^|[\n;&|(])\s*(git|gh|docker|kubectl|aws|az|gcloud|databricks|terraform|teamcity|orca|npm|pnpm|yarn|psql|mysql|ssh|ffmpeg|xcodebuild)\s/g

/** The systems one tool call touches. Reading and editing local files is not one. */
function systemsOf(tool, input = {}) {
  if (tool === 'Bash') return [...new Set([...String(input.command || '').matchAll(CLI)].map((m) => m[1]))]
  if (INTERNAL.test(tool)) return []
  const known = SYSTEMS.find(([re]) => re.test(tool))
  if (known) return [known[1]]
  const server = tool.match(/^mcp__(.+?)__/)?.[1]
  // Some apps name their connectors with a bare id.
  return server ? [/^[0-9a-f]{8}-/.test(server) ? `MCP ${server.slice(0, 4)}` : server.replace(/^claude_ai_|^plugin_/, '').replaceAll('_', ' ')] : []
}

/** Page ids and ticket keys such as ABC-123 in a text, written one way. */
const refsIn = (text) => [
  ...(text.match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/g) || []).map((x) => x.replaceAll('-', '')),
  ...(text.match(/\b[A-Z][A-Z0-9]+-\d{2,}\b/g) || [])
]

const BIG_CONTEXT = 200000
const MANY_RUNS = 5
// Reading a token again from cache costs about a tenth of a new one.
const costOf = ({ tokens, cached }) => tokens + cached / 10

/**
 * topics: as in the overview, plus `text` (what the person wrote). work: session id -> { systems, files, refs }.
 * Returns nodes, links [from, to, weight] and findings { type, ids, n, cached }, the most expensive first.
 */
function buildGraph({ topics, work, tasks }) {
  const nodes = new Map()
  const links = new Map()
  const add = (id, node) => nodes.get(id) || nodes.set(id, { id, ...node }).get(id)
  const link = (a, b, n = 1) => {
    const key = JSON.stringify([a, b])
    links.set(key, (links.get(key) || 0) + n)
  }

  // Runs of one automation are a single node. Topics come newest first, so the newest gives its id.
  const chats = new Map()
  for (const x of topics) {
    const key = JSON.stringify([x.cwd, x.automation || x.title])
    let chat = chats.get(key)
    if (!chat) {
      const node = add(x.id, { kind: 'chat', label: x.automation || x.title, source: x.source, status: x.status, model: x.model, tokens: 0, cached: 0, context: x.usage?.context || 0, runs: 0 })
      chats.set(key, (chat = { node, files: new Set(), refs: new Set() }))
      add(`p:${x.cwd}`, { kind: 'project', label: x.project })
      link(x.id, `p:${x.cwd}`)
    }
    chat.node.runs++
    chat.node.tokens += x.usage?.fresh || 0
    chat.node.cached += x.usage?.cached || 0
    const done = work[x.id]
    for (const [name, n] of Object.entries(done?.systems || {})) {
      add(`s:${name}`, { kind: 'system', label: name })
      link(chat.node.id, `s:${name}`, n)
    }
    for (const file of done?.files || []) chat.files.add(file)
    for (const ref of [...(done?.refs || []), ...refsIn(`${x.title} ${x.text || ''}`)]) chat.refs.add(ref)
  }
  const all = [...chats.values()]
  const pending = (chat) => chat.node.status !== 'done'
  const findings = []

  const taskRefs = tasks.map((task) => refsIn(`${task.url} ${task.title}`))
  const tasksOf = (chat) => taskRefs.filter((refs) => refs.some((r) => chat.refs.has(r))).length
  for (const [i, task] of tasks.entries()) {
    const id = `t:${task.url}`
    add(id, { kind: 'task', label: task.title, url: task.url, status: task.status })
    if (task.project) {
      const folder = [...nodes.values()].find((n) => n.kind === 'project' && n.label.toLowerCase() === task.project.toLowerCase())
      link(id, (folder || add(`p:${task.project}`, { kind: 'project', label: task.project })).id)
    }
    const about = all.filter((c) => taskRefs[i].some((r) => c.refs.has(r)))
    for (const c of about) link(c.node.id, id)
    // One that names many tasks is about planning them, not about this one.
    const open = about.filter((c) => pending(c) && tasksOf(c) <= 3)
    if (open.length > 1) findings.push({ type: 'sameTask', ids: [id, ...open.map((c) => c.node.id)], n: open.length })
  }

  const overlaps = []
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1)) {
      const n = [...a.files].filter((f) => b.files.has(f)).length
      if (!n) continue
      link(a.node.id, b.node.id, n)
      if (pending(a) && pending(b)) overlaps.push({ type: 'overlap', ids: [a.node.id, b.node.id], n })
    }
  })
  const top = (list) => list.sort((a, b) => b.n - a.n).slice(0, 4)
  const total = all.reduce((sum, c) => sum + costOf(c.node), 0)
  const repeated = (c) => c.node.runs >= MANY_RUNS
  const byCost = [...all].sort((a, b) => costOf(b.node) - costOf(a.node))
  // Finished ones too: they are the ones to learn from.
  const spent = byCost.filter((c) => !repeated(c) && costOf(c.node) > total * 0.03).slice(0, 4)
  const about = (type, list, n = 'tokens') => list.slice(0, 4).map(({ node }) => ({ type, ids: [node.id], n: node[n], cached: node.cached }))
  findings.push(
    ...about('spent', spent),
    ...about('manyRuns', byCost.filter((c) => repeated(c) && c.node.tokens)),
    ...about('bigContext', byCost.filter((c) => pending(c) && c.node.context >= BIG_CONTEXT && !spent.includes(c)), 'context'),
    ...top(overlaps)
  )
  const cost = (f) => f.ids.reduce((sum, id) => sum + (nodes.get(id).kind === 'chat' ? costOf(nodes.get(id)) : 0), 0)
  findings.sort((a, b) => cost(b) - cost(a))
  const pairs = [...links].map(([key, n]) => [...JSON.parse(key), n])
  // A folder with a single conversation relates nothing, unless much of the spending is there.
  const spentIn = (id) => pairs.reduce((sum, [a, b]) => sum + (b === id && nodes.get(a).kind === 'chat' ? costOf(nodes.get(a)) : 0), 0)
  const lone = new Set([...nodes.values()].filter((n) => n.kind === 'project' && pairs.filter(([, b]) => b === n.id).length < 2 && spentIn(n.id) <= total * 0.03).map((n) => n.id))
  const kept = pairs.filter(([, b]) => !lone.has(b))
  const linked = new Set(kept.flatMap(([a, b]) => [a, b]))
  return { nodes: [...nodes.values()].filter((n) => linked.has(n.id) || n.kind === 'task'), links: kept, findings }
}

module.exports = { systemsOf, refsIn, buildGraph }
