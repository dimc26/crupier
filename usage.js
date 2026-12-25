'use strict'
// Tokens per session, read from the transcripts. Only bytes added since the last pass are read.
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { systemsOf, refsIn } = require('./graph.js')

const files = new Map() // file -> { offset, session, seen: message id -> tokens, total, context }
const owner = new Map() // message id -> the file that spent it
const days = {} // 'YYYY-MM-DD' -> { session id -> fresh tokens }

const localDay = (at) => new Date(at).toLocaleDateString('sv') // sv prints YYYY-MM-DD

/** What a tool call says about the conversation: systems used, files changed, tasks named. */
function noteWork(work, { name, input }) {
  for (const system of systemsOf(name, input)) work.systems[system] = (work.systems[system] || 0) + 1
  if (/^(Edit|Write|NotebookEdit)$/.test(name) && !/\/(tmp|scratchpad|memory)\//.test(input.file_path)) work.files.add(input.file_path || input.notebook_path)
  if (name.startsWith('mcp__')) for (const ref of refsIn(JSON.stringify(input))) work.refs.add(ref)
}

function countLine(line, entry) {
  if (!line.includes('"usage"')) return
  let d
  try {
    d = JSON.parse(line)
  } catch {
    return
  }
  const u = d.type === 'assistant' && d.message?.usage
  if (!u || !d.message.id) return
  const cached = u.cache_read_input_tokens || 0
  const sent = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0)
  const now = { fresh: sent + (u.output_tokens || 0), cached }
  if (entry.main && !d.isSidechain && sent + cached) entry.context = sent + cached
  // A copy of a conversation starts with its parent's replies, which were not spent again.
  // Some copies are not marked: there, the reply belongs to the file read first, which is the oldest.
  if (d.forkedFrom || (d.sessionId && d.sessionId !== entry.session)) return
  if (!owner.has(d.message.id)) owner.set(d.message.id, entry)
  if (owner.get(d.message.id) !== entry) return
  // One reply is written as several lines that repeat its usage: count the difference.
  const before = entry.seen.get(d.message.id) || { fresh: 0, cached: 0 }
  entry.seen.set(d.message.id, now)
  entry.total.fresh += now.fresh - before.fresh
  entry.total.cached += now.cached - before.cached
  for (const b of d.message.content || []) if (b.type === 'tool_use') noteWork(entry.work, b)
  if (d.timestamp) {
    const day = (days[localDay(d.timestamp)] ??= {})
    day[entry.session] = (day[entry.session] || 0) + now.fresh - before.fresh
  }
}

async function readNew(file, session, main) {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat) return
  let entry = files.get(file)
  if (!entry) files.set(file, (entry = { offset: 0, session, main, seen: new Map(), total: { fresh: 0, cached: 0 }, context: 0, work: { systems: {}, files: new Set(), refs: new Set() } }))
  if (stat.size <= entry.offset) return
  const stream = fs.createReadStream(file, { start: entry.offset, end: stat.size - 1 })
  let tail = 0
  stream.on('data', (chunk) => {
    const at = chunk.lastIndexOf(10)
    tail = at < 0 ? tail + chunk.length : chunk.length - at - 1
  })
  const lines = []
  for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
    if (line.includes('"usage"')) lines.push(line)
  }
  // An unfinished last line does not parse now and is read whole next time.
  lines.forEach((line) => countLine(line, entry))
  entry.offset = stat.size - tail
}

/** Reads what is new for these sessions: [{ id, file }]. Subagents count towards their session. */
async function updateUsage(sessions) {
  const born = (s) => fs.statSync(s.file, { throwIfNoEntry: false })?.birthtimeMs || 0
  for (const { id, file } of sessions.map((s) => ({ ...s, at: born(s) })).sort((a, b) => a.at - b.at)) {
    await readNew(file, id, true)
    const dir = path.join(file.slice(0, -6), 'subagents')
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir)) if (name.endsWith('.jsonl')) await readNew(path.join(dir, name), id, false)
  }
}

function usageBySession() {
  const out = {}
  for (const { session, main, total, context } of files.values()) {
    const sum = (out[session] ??= { fresh: 0, cached: 0, context: 0 })
    sum.fresh += total.fresh
    sum.cached += total.cached
    if (main) sum.context = context
  }
  return out
}

function workBySession() {
  const out = {}
  for (const { session, work } of files.values()) {
    const sum = (out[session] ??= { systems: {}, files: new Set(), refs: new Set() })
    for (const [name, n] of Object.entries(work.systems)) sum.systems[name] = (sum.systems[name] || 0) + n
    for (const f of work.files) sum.files.add(f)
    for (const r of work.refs) sum.refs.add(r)
  }
  return out
}

module.exports = { updateUsage, usageBySession, workBySession, days, localDay }
