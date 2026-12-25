'use strict'
// Data for the side panels: plan quota and automations (Orca), tasks (Notion).
const fs = require('node:fs')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')

/** What an `orca … --json` command prints, { ok, result, error }, or null when Orca is not there. */
const askOrca = (...args) =>
  new Promise((resolve) => {
    execFile('orca', [...args, '--json'], { timeout: 10000, maxBuffer: 2 ** 24 }, (_, stdout) => {
      try {
        resolve(JSON.parse(stdout))
      } catch {
        resolve(null)
      }
    })
  })

const orca = async (...args) => {
  const answer = await askOrca(...args)
  return answer?.ok ? answer.result : null
}

const every = (ms, load) => {
  let last = { at: 0 }
  return (fresh) => {
    if (fresh || Date.now() - last.at > ms) last = { at: Date.now(), value: load() }
    return last.value
  }
}

// ---- Quota: from Orca, or from what Claude reports with each reply ----

let reported = null
function noteRateLimit(event) {
  const windows = event.rate_limit_info?.unifiedWindows
  if (!windows) return
  const of = (w) => w && { used: Math.round(w.utilization * 100), resetsAt: w.resetsAt * 1000 }
  reported = { at: Date.now(), session: of(windows.five_hour), weekly: of(windows.seven_day) }
}

const orcaQuota = every(60000, async () => {
  const claude = (await orca('account', 'list'))?.rateLimits?.claude
  if (!claude?.session && !claude?.weekly) return null
  const of = (w) => w && { used: w.usedPercent, resetsAt: w.resetsAt }
  return { at: claude.updatedAt, session: of(claude.session), weekly: of(claude.weekly) }
})

async function quota() {
  const fromOrca = await orcaQuota()
  return [fromOrca, reported].filter(Boolean).sort((a, b) => b.at - a.at)[0] || null
}

const automations = every(60000, async () => {
  const list = (await orca('automations', 'list'))?.automations
  return list?.map(({ id, name, enabled, nextRunAt, lastRunAt, prompt, runContext }) => ({
    id, name, enabled, nextRunAt, lastRunAt, prompt, path: runContext?.path
  })) || null
})

/** When an automation runs, as arguments for Orca, or null if it makes no sense. */
function triggerArgs({ every: often, time, day, cron }) {
  if (often === 'hourly') return ['--trigger=hourly']
  if (often === 'workhours') return ['--trigger=0 9-18 * * 1-5']
  if (often === 'cron') return /^[\d*/,\-a-z]+( [\d*/,\-a-z]+){4}$/i.test(cron || '') ? [`--trigger=${cron}`] : null
  if (!['daily', 'weekdays', 'weekly'].includes(often) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time || '')) return null
  if (often === 'weekly' && !/^[0-6]$/.test(day)) return null
  return [`--trigger=${often}`, `--time=${time}`, ...(often === 'weekly' ? [`--day=${day}`] : [])]
}

/** Creates an automation that runs in a folder of Orca. Answers why not, or nothing. */
async function createAutomation({ name, prompt, cwd, model, ...when }) {
  const trigger = triggerArgs(when)
  if (!trigger) return 'bad_schedule'
  const workspace = lastUsed(await workspaces(), cwd)
  if (!workspace) return 'unknown_project'
  const extra = model.length ? [`--extra-agent-args=${model.join(' ')}`] : []
  const answer = await askOrca('automations', 'create', `--name=${name}`, `--prompt=${prompt}`, '--provider=claude', `--workspace=id:${workspace.id}`, '--workspace-mode=existing', ...trigger, ...extra)
  automations(true)
  return answer?.ok ? null : answer?.error?.message || 'automation_unsure'
}

// ---- Chats open in Orca ----

const orcaChats = every(2000, async () => ((await orca('agent', 'list'))?.agents || []).filter((a) => a.kind === 'chat'))

/** Leaves a message in a chat of Orca: behind the turn it is working on, or in it with `now`. False if Orca did not take it. */
const sendToOrca = async (id, text, now) => !!(await orca('agent', 'send', `orca_session_id:${id}`, `--text=${text}`, ...(now ? ['--now'] : [])))

const workspaces = async () => (await orca('worktree', 'list'))?.worktrees || []
const lastUsed = (all, cwd) => all.filter((w) => w.path === cwd).sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))[0]
/** The folders to pick from, the last used first. Agents leave many in the temporary one. */
const folderList = every(60000, async () => {
  const all = (await workspaces()).sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))
  return [...new Set(all.map((w) => w.path))].filter((p) => !/^(\/private)?\/tmp\//.test(p) && fs.existsSync(p))
})
const orcaFolders = every(60000, async () => new Set((await workspaces()).map((w) => w.path)))

/** The folder open in Orca that is this one or holds it, the closest first. */
const orcaHome = (cwd, folders) => [...folders].filter((f) => cwd === f || cwd.startsWith(f + path.sep)).sort((a, b) => b.length - a.length)[0]

/** Opens a chat in Orca, in the workspace of that folder used last. Answers its name, or null if Orca did not confirm. */
async function openInOrca(cwd, text, model) {
  const all = await workspaces()
  const home = orcaHome(cwd, new Set(all.map((w) => w.path)))
  if (home !== cwd) text += `\n\nFolder: ${cwd}`
  const last = lastUsed(all, home)
  if (!last) return null
  const done = await orca('agent', 'launch', '--agent', 'claude', '--surface', 'chat', '--worktree', `id:${last.id}`, ...model, `--prompt=${text}`)
  return done && last.displayName
}

const orcaIds = new Map() // process -> the Orca chat that started it
/** Orca names the chat in the environment of the `claude` it starts. Nothing else is read from there. */
function orcaIdOf({ pid, startedAt }) {
  const key = `${pid}:${startedAt}`
  if (!orcaIds.has(key)) {
    orcaIds.set(key, new Promise((resolve) => {
      execFile('ps', ['eww', '-o', 'command=', '-p', String(pid)], (_, stdout) => resolve(stdout?.match(/ ORCA_AGENT_SESSION_ID=([\w-]+)/)?.[1]))
    }))
  }
  return orcaIds.get(key)
}

// ---- Models ----

let models = null
/** The models this account can use, as Claude Code lists them. It asks no model anything. */
function listModels(cwd, env) {
  models ??= new Promise((resolve) => {
    // Something in Orca's terminals shortens the list, so only what is needed to sign in goes along.
    const needed = /^(HOME|USER|PATH|CLAUDE_CONFIG_DIR|ANTHROPIC_.*|AWS_.*|GOOGLE_.*|CLAUDE_CODE_.*)$/
    const bare = Object.fromEntries(Object.entries(env).filter(([k]) => needed.test(k)))
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
    const child = spawn('claude', [...args, '--no-session-persistence', '--safe-mode'], { cwd, env: bare, timeout: 20000 })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      out += chunk
      for (const line of out.split('\n').slice(0, -1)) {
        const list = line.includes('"control_response"') && JSON.parse(line).response?.response?.models
        if (!list) continue
        child.kill()
        const named = list.filter((m) => m.value !== 'default')
        resolve(named.map((m) => ({ id: m.value, full: m.resolvedModel, name: m.displayName, hint: m.description, older: !!m.overflow, efforts: m.supportedEffortLevels || [] })))
      }
    })
    child.on('error', () => resolve([]))
    child.on('close', () => resolve([])) // does nothing if already resolved
    child.stdin.on('error', () => {})
    child.stdin.write('{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}\n')
  }).then((list) => {
    if (!list.length) models = null // try again next time
    return list
  })
  return models
}

// ---- Tasks: Notion, through the connector Claude Code already has ----

const NOTION_TOOL = 'mcp__claude_ai_Notion__notion-query-data-sources'

/** `notion` in ~/.crupier/config.json: [{ name, id, title, status, project, priority, due, done }] */
function notionBoards(dir) {
  const file = path.join(dir, 'config.json')
  if (!fs.existsSync(file)) return []
  const boards = JSON.parse(fs.readFileSync(file, 'utf8')).notion || []
  for (const b of boards) {
    if (!/^[0-9a-f-]{32,36}$/.test(b.id) || !b.name || !b.title || !b.status) {
      throw new Error('config.json: each Notion board needs name, id, title and status')
    }
  }
  return boards
}

const column = (name) => `"${name.replaceAll('"', '""')}"`
const literal = (value) => `'${value.replaceAll("'", "''")}'`

function boardQuery(b) {
  const fields = { title: b.title, status: b.status, project: b.project, priority: b.priority, due: b.due && `date:${b.due}:start` }
  const used = Object.entries(fields).filter(([, name]) => name)
  const done = (b.done || []).map(literal).join(', ')
  return (
    `SELECT url, ${used.map(([key, name]) => `${column(name)} AS "${key}"`).join(', ')} FROM "collection://${b.id}"` +
    (done && ` WHERE ${column(b.status)} IS NULL OR ${column(b.status)} NOT IN (${done})`)
  )
}

/**
 * A small model makes the call and we read the tool's own answer, so it never retypes the data.
 * Task text can come from strangers: only this read-only tool is allowed, and the process is
 * stopped as soon as the rows arrive, before the model can act on them.
 */
function readBoard(board, cwd, env) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--model', 'haiku', '--no-session-persistence', '--permission-mode', 'dontAsk']
    args.push('--output-format', 'stream-json', '--verbose', '--tools', 'ToolSearch', '--allowedTools', `${NOTION_TOOL},ToolSearch`)
    const child = spawn('claude', args, { cwd, env, timeout: 60000 })
    let rest = ''
    let why = 'Notion did not answer'
    const read = (line) => {
      let d
      try {
        d = JSON.parse(line)
      } catch {
        return
      }
      if (d.type === 'rate_limit_event') noteRateLimit(d)
      if (d.type === 'result') why = d.result || why
      if (d.type !== 'user' || !Array.isArray(d.message?.content)) return
      for (const block of d.message.content) {
        const { content } = block
        const text = typeof content === 'string' ? content : (content || []).map((c) => c.text || '').join('')
        if (block.is_error) why = text.slice(0, 300)
        try {
          const { results, has_more: more } = JSON.parse(text)
          if (!Array.isArray(results)) continue
          child.kill()
          resolve({ rows: results, more: !!more })
        } catch {} // the tool search answer, not the rows
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      lines.forEach(read)
    })
    child.on('error', reject)
    child.on('close', () => reject(new Error(why))) // does nothing if already resolved
    child.stdin.on('error', () => {})
    child.stdin.end(
      `Call ${NOTION_TOOL} exactly once, in sql mode, with data_source_urls ["collection://${board.id}"] and exactly this query:\n${boardQuery(board)}`
    )
  })
}

async function readTasks(boards, cwd, env) {
  return Promise.all(
    boards.map(async (board) => {
      try {
        const { rows, more } = await readBoard(board, cwd, env)
        return { name: board.name, rows, more }
      } catch (e) {
        return { name: board.name, rows: [], error: e.message }
      }
    })
  )
}

module.exports = { listModels, orcaChats, orcaIdOf, sendToOrca, orcaFolders, orcaHome, openInOrca, quota, noteRateLimit, automations, triggerArgs, createAutomation, folderList, notionBoards, boardQuery, readTasks }
