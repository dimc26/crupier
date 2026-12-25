'use strict'
/** h('p', { className }, ...children). Text always goes in as text, never as HTML. */
const h = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...children.flat().filter((c) => c != null && c !== false))
  return el
}
const byId = (id) => document.getElementById(id)
const button = (label, onclick, className = '') => h('button', { type: 'button', onclick, className }, label)
const stored = (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') ?? fallback
const store = (key, value) => localStorage.setItem(key, JSON.stringify(value))

if (location.hash) {
  localStorage.setItem('crupier-token', location.hash.slice(1))
  history.replaceState(null, '', '/')
}
const headers = () => ({ 'x-crupier-token': localStorage.getItem('crupier-token') || '' })

async function call(path, body) {
  let res
  try {
    res = await fetch(path, { method: body ? 'POST' : 'GET', headers: headers(), body: body && JSON.stringify(body) })
  } catch {
    throw new Error(t.offline)
  }
  const data = await res.json()
  if (!res.ok) throw new Error(t[data.error] || data.error)
  return data
}

/** Shows a problem, or with an action [label, fn] a passing message that offers it. An empty action only informs. */
let noticeTimer
const notice = (text, action) => {
  clearTimeout(noticeTimer)
  const el = byId('notice')
  el.replaceChildren(text || '', ...(action?.length ? [button(action[0], () => attempt(action[1]))] : []))
  el.className = action ? 'toast' : ''
  el.hidden = !text
  if (action) noticeTimer = setTimeout(() => (el.hidden = true), 8000)
}
const attempt = async (fn) => {
  try {
    await fn()
  } catch (e) {
    notice(e.message)
  }
}

const relative = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' })
const when = (at) => {
  const minutes = Math.round((at - Date.now()) / 6e4)
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute')
  if (Math.abs(minutes) < 1440) return relative.format(Math.round(minutes / 60), 'hour')
  return relative.format(Math.round(minutes / 1440), 'day')
}
const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 })
const STATUSES = ['needs', 'working', 'review', 'done']
const SOURCES = ['orca', 'claude-desktop', 'automation', 'cli', 'crupier', 'sdk-cli']
const inOrder = (sources) => [...new Set(sources)].sort((a, b) => SOURCES.indexOf(a) - SOURCES.indexOf(b))
const sourceName = (source) => t.sources[source] || source
const dot = (source) => {
  const el = h('i', { className: 'dot', title: sourceName(source) })
  el.style.setProperty('--source', `var(--${source})`)
  return el
}

// ---- Markdown, only what replies use ----

function inline(text) {
  const out = []
  const re = /`([^`]+)`|\*\*(.+?)\*\*|!?\[([^\]]+)\]\((https?:\/\/[^\s)]+|<?\/[^)>]+>?)\)|(?<![\w*])\*([^\s*][^*]*)\*(?![\w*])/g
  let from = 0
  for (const m of text.matchAll(re)) {
    out.push(text.slice(from, m.index))
    if (m[1]) out.push(h('code', {}, m[1]))
    else if (m[2]) out.push(h('strong', {}, inline(m[2])))
    else if (m[5]) out.push(h('em', {}, inline(m[5])))
    else if (/^<?\//.test(m[4])) {
      const path = m[4].replace(/^<|>$|(:\d+)+>?$/g, '')
      out.push(button(m[3], () => view({ path, name: path.split('/').pop() }), 'local'))
    } else out.push(h('a', { href: m[4], target: '_blank', rel: 'noreferrer' }, m[3]))
    from = m.index + m[0].length
  }
  return [...out, text.slice(from)]
}

function markdown(text) {
  const out = []
  let block = null // open list, table or code block
  const into = (tag) => {
    if (block?.localName !== tag) out.push((block = h(tag)))
    return block
  }
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      if (block?.localName === 'pre') block = null
      else into('pre')
    } else if (block?.localName === 'pre') block.append(line + '\n')
    else if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue
    else if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().slice(1, -1).split('|')
      into('table').append(h('tr', {}, cells.map((c) => h('td', {}, inline(c.trim())))))
    } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const [, mark, rest] = line.match(/^\s*([-*]|\d+\.)\s+(.*)/) || [null, '-', '']
      const number = parseInt(mark)
      // Keep the written number: a list can be cut by a paragraph and go on.
      into(number ? 'ol' : 'ul').append(h('li', number ? { value: number } : {}, inline(rest)))
    } else if (/^\s*>\s?/.test(line)) {
      into('blockquote').append(h('p', {}, inline(line.replace(/^\s*>\s?/, ''))))
    } else {
      block = null
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) out.push(h('hr'))
      else if (/^#+\s/.test(line)) out.push(h('h3', {}, inline(line.replace(/^#+\s/, ''))))
      else if (line.trim()) out.push(h('p', {}, inline(line)))
    }
  }
  return out
}

// ---- What is on screen ----

let data = { topics: [], projects: [] }
let board = null // quota, automations, tokens per day
let tasks = null
let openId = null // the topic in the chat, or null for all of them
let hidden = new Set(stored('crupier-hidden', [])) // sources filtered out
let picked = null // [board, status] chosen in the tasks panel
const visible = () => data.topics.filter((x) => !hidden.has(x.source))

const drawn = new Map() // element -> what it shows, to leave focus and scroll alone when nothing changed
function redraw(el, key, build) {
  key = JSON.stringify(key)
  if (drawn.get(el) === key) return
  drawn.set(el, key)
  const focused = el.contains(document.activeElement) && document.activeElement.dataset.key
  const folds = new Map([...el.querySelectorAll('details[data-key]')].map((d) => [d.dataset.key, d.open]))
  el.replaceChildren(...build().flat().filter(Boolean))
  for (const d of el.querySelectorAll('details[data-key]')) if (folds.has(d.dataset.key)) d.open = folds.get(d.dataset.key)
  if (focused) [...el.querySelectorAll('[data-key]')].find((x) => x.dataset.key === focused)?.focus()
}
const keyed = (key, el) => {
  el.dataset.key = key
  return el
}
const panel = (className = '') => h('div', { className: `panel ${className}` })
const ui = { summary: panel(), topics: panel(), usage: panel(), tasks: panel(), automations: panel() }

/** Marks the gear while some environment is hidden. */
function drawSources() {
  const sources = inOrder(data.topics.map((x) => x.source))
  const gear = byId('menu').firstElementChild
  const some = sources.some((source) => hidden.has(source))
  gear.classList.toggle('filtered', some)
  gear.title = gear.ariaLabel = some ? `${t.settings} (${t.someHidden})` : t.settings
}

function meter(label, window) {
  const track = h('i')
  track.style.width = `${window.used}%`
  const el = h('div', { className: `meter ${window.used >= 80 ? 'high' : ''}` },
    h('div', {}, h('span', {}, label), h('b', {}, `${window.used} %`)),
    h('div', { className: 'track' }, track),
    h('small', {}, t.resets(when(window.resetsAt))))
  return el
}

function drawSummary() {
  const topics = visible()
  const sources = inOrder(topics.map((x) => x.source))
  const rows = sources.map((source) => {
    const mine = topics.filter((x) => x.source === source)
    return [source, mine.filter((x) => x.status !== 'done').length, mine.length]
  })
  redraw(ui.summary, rows, () => [
    h('section', {}, h('h2', {}, t.openBySource),
      h('table', {},
        h('tr', {}, h('th'), h('th', { className: 'n' }, t.open), h('th', { className: 'n' }, t.inDays)),
        rows.map(([source, open, all]) => h('tr', { title: t.sourceHints[source] || source },
          h('td', {}, dot(source), sourceName(source)),
          h('td', { className: 'n' }, open ? h('b', { className: 'on' }, String(open)) : '0'),
          h('td', { className: 'n' }, String(all)))))),
  ])
  const el = byId('quota')
  const windows = [[t.session, board?.quota?.session], [t.weekly, board?.quota?.weekly]].filter(([, w]) => w)
  el.hidden = !windows.length
  if (el.hidden) return
  el.style.setProperty('--used', windows[0][1].used)
  el.classList.toggle('high', windows.some(([, w]) => w.used >= 80))
  el.ariaLabel = `${t.quota}. ${windows.map(([label, w]) => `${label}: ${w.used} %, ${t.resets(when(w.resetsAt))}`).join('. ')}`
  redraw(el.lastElementChild, [windows, Math.floor(Date.now() / 6e4)], () => windows.map(([label, w]) => meter(label, w)))
}

function card(topic) {
  const el = h('div', { className: `card ${topic.status}` },
    keyed(topic.id, button([
      h('strong', {}, topic.title),
      topic.reason && h('span', { className: 'why' }, t[topic.reason]),
      h('p', {}, topic.summary),
      h('small', {}, dot(topic.source),
        [topic.project, when(topic.updatedAt), topic.older && t.older(topic.older), topic.muted && t.muted].filter(Boolean).join(', '))
    ], () => attempt(() => openTopic(topic.id)))),
    (topic.status === 'needs' || topic.status === 'review') && h('button', {
      type: 'button', className: 'check', title: t.markDone, ariaLabel: `${t.markDone}: ${topic.title}`, onclick: () => markDone([topic.id])
    }, '✓'))
  el.setAttribute('aria-current', topic.id === openId)
  return el
}

const markDone = (ids) => attempt(async () => {
  for (const id of ids) await call('/api/mark', { id, done: true })
  await refresh()
  notice(t.markedDone(ids.length), [t.undo, async () => {
    for (const id of ids) await call('/api/mark', { id, done: false })
    notice()
    await refresh()
  }])
})

const list = {
  search: h('input', { type: 'search', placeholder: t.search, ariaLabel: t.search, oninput: () => drawTopics() }),
  tabs: h('div', { className: 'segments' }),
  rows: h('div', { className: 'rows' })
}
ui.topics.classList.add('list')
ui.topics.append(h('div', { className: 'top' }, list.search, list.tabs), list.rows)
let segment = null // the status listed, or null to start with whatever needs you

function drawTopics() {
  const topics = visible()
  const count = (status) => topics.filter((x) => x.status === status).length
  const shown = segment || ['needs', 'review'].find(count) || 'done'
  const query = list.search.value.trim().toLowerCase()
  redraw(list.tabs, [STATUSES.map(count), shown, !!query], () => STATUSES.map((status) => {
    const el = keyed(status, button([h('b', {}, String(count(status))), t[status]], () => {
      segment = status
      list.search.value = ''
      list.rows.scrollTop = 0
      drawTopics()
    }, status))
    el.setAttribute('aria-pressed', !query && status === shown)
    return el
  }))
  const rows = topics.filter((x) => (query ? `${x.title} ${x.project} ${x.summary}`.toLowerCase().includes(query) : x.status === shown))
  const key = rows.map((x) => [x.id, x.title, x.status, x.reason, x.summary, x.older, x.muted, when(x.updatedAt)])
  redraw(list.rows, [key, openId, query, shown], () => [
    !rows.length && h('p', { className: 'hint' }, query ? t.notFound : t.nothing),
    ...rows.map(card),
    !query && shown === 'review' && rows.length > 1 && button(t.markAllDone(rows.length), () => markDone(rows.map((x) => x.id)), 'all')
  ])
}

// ---- Usage ----

const tip = h('div', { id: 'tip', hidden: true })
document.body.append(tip)

function dayBar({ day, sources }, max) {
  const total = Object.values(sources).reduce((a, b) => a + b, 0)
  const parts = inOrder(Object.keys(sources)).map((source) => [source, sources[source]])
  const date = new Date(`${day}T12:00`)
  const stack = h('div', { className: 'stack' }, parts.map(([source, n]) => {
    const el = dot(source)
    el.className = ''
    el.title = ''
    el.style.height = `${(n / max) * 100}%`
    return el
  }))
  const rows = parts.map(([source, n]) => `${sourceName(source)}: ${compact.format(n)}`)
  const label = [date.toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' }), ...rows, `${t.total}: ${compact.format(total)}`]
  const el = h('div', { tabIndex: 0, role: 'img', ariaLabel: label.join('. ') },
    h('small', {}, total ? compact.format(total) : ''), stack,
    h('small', {}, date.toLocaleDateString(lang, { weekday: 'short' })))
  const show = () => {
    tip.replaceChildren(...label.map((line, i) => h(i ? 'div' : 'b', {}, line)))
    tip.hidden = false
    const box = el.getBoundingClientRect()
    tip.style.left = `${Math.min(box.left, innerWidth - tip.offsetWidth - 8)}px`
    tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 6)}px`
  }
  const hide = () => (tip.hidden = true)
  Object.assign(el, { onmouseenter: show, onfocus: show, onmouseleave: hide, onblur: hide })
  return el
}

function drawUsage() {
  const perDay = (board?.perDay || []).map(({ day, sources }) => ({
    day, sources: Object.fromEntries(Object.entries(sources).filter(([s]) => !hidden.has(s)))
  }))
  const max = Math.max(1, ...perDay.map((d) => Object.values(d.sources).reduce((a, b) => a + b, 0)))
  const used = inOrder(perDay.flatMap((d) => Object.keys(d.sources)))
  const chats = visible().filter((x) => x.usage?.fresh).sort((a, b) => b.usage.fresh - a.usage.fresh).slice(0, 50)
  const all = visible().filter((x) => x.usage?.fresh)
  const sum = (list, key) => list.reduce((total, x) => total + x.usage[key], 0)
  const folders = [...Map.groupBy(all, (x) => x.cwd).values()].map((list) => ({ name: list[0].project, cwd: list[0].cwd, count: list.length, fresh: sum(list, 'fresh'), cached: sum(list, 'cached') }))
    .sort((a, b) => b.fresh - a.fresh).slice(0, 12)
  redraw(ui.usage, [perDay, folders, chats.map((x) => [x.id, x.title, x.usage])], () => {
    tip.hidden = true
    if (!chats.length) return [h('p', { className: 'hint' }, t.counting)]
    return [
      h('section', {}, h('h2', {}, t.tokensPerDay),
        h('div', { className: 'bars' }, perDay.map((d) => dayBar(d, max))),
        used.length > 1 && h('p', { className: 'hint' }, used.map((s) => [dot(s), ` ${sourceName(s)}  `]).flat().map((x) => {
          if (x.style) x.style.display = 'inline-block'
          return x
        }))),
      h('section', {}, h('h2', {}, t.tokensPerProject),
        h('table', {},
          h('tr', {}, h('th', {}, t.project), [t.chatsColumn, t.fresh, t.share, t.cached].map((x) => h('th', { className: 'n' }, x))),
          folders.map((f) => h('tr', { title: f.cwd }, h('td', {}, f.name),
            [String(f.count), compact.format(f.fresh), `${Math.round((f.fresh / sum(all, 'fresh')) * 100)} %`, compact.format(f.cached)].map((x) => h('td', { className: 'n' }, x)))))),
      h('section', {}, h('h2', {}, t.tokensPerChat),
        h('table', {},
          h('tr', {}, h('th', {}, t.chatColumn), h('th', { className: 'n' }, t.fresh), h('th', { className: 'n' }, t.cached), h('th', { className: 'n' }, t.context)),
          chats.map((x) => h('tr', {},
            h('td', {}, dot(x.source), keyed(x.id, button(x.title, () => attempt(() => openTopic(x.id)), 'link'))),
            [x.usage.fresh, x.usage.cached, x.usage.context].map((n) => h('td', { className: 'n' }, compact.format(n)))))),
        h('p', { className: 'hint' }, t.usageHint))
    ]
  })
}

// ---- Tasks and automations ----

function taskRow(task) {
  const today = new Date().toLocaleDateString('sv')
  const due = task.due && h('span', { className: task.due.slice(0, 10) <= today ? 'late' : '' }, `${t.due} ${new Date(task.due).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}`)
  const safe = /^https:\/\//.test(task.url)
  return h('div', { className: 'task' },
    h('div', {},
      safe ? h('a', { href: task.url, target: '_blank', rel: 'noreferrer' }, task.title) : task.title,
      h('small', {}, [task.project, task.priority].filter(Boolean).join(', '), due)),
    button(t.startChat, () => startChat(task.title, t.taskMessage(task))))
}

/** Leaves a new topic written, for the person to check and send. */
function startChat(title, text, cwd = data.projects[0]) {
  showPanel('chat')
  openId = null
  parts = [{ topic: 'new', cwd, title, text }]
  drawAll()
  drawParts()
  chat.parts.querySelector('textarea').focus()
}

function taskTiles(b, onPick) {
  const groups = Map.groupBy(b.rows, (r) => r.status || t.noStatus)
  return h('div', { className: 'tiles' }, [...groups].map(([status, rows]) => {
    const isPicked = picked?.[0] === b.name && picked[1] === status
    const el = keyed(`${b.name}/${status}`, button([h('b', {}, String(rows.length)), status], () => onPick(status, isPicked)))
    el.setAttribute('aria-pressed', isPicked)
    return el
  }))
}

function drawTasks() {
  redraw(ui.tasks, [tasks, picked, tasks?.at && when(tasks.at)], () => {
    if (!tasks) return []
    if (!tasks.configured) return [h('p', { className: 'hint' }, t.tasksSetup)]
    const sections = (tasks.boards || []).map((b) => {
      const chosen = picked?.[0] === b.name && b.rows.filter((r) => (r.status || t.noStatus) === picked[1])
      return h('section', {}, h('h2', {}, b.name),
        b.error && h('p', { className: 'late' }, b.error),
        !b.rows.length && !b.error && h('p', { className: 'hint' }, t.noTasks),
        taskTiles(b, (status, isPicked) => {
          picked = isPicked ? null : [b.name, status]
          drawTasks()
        }),
        chosen && chosen.map(taskRow),
        b.more && h('p', { className: 'hint' }, t.more))
    })
    const refreshButton = keyed('refresh', button(tasks.loading ? t.updating : t.refresh, () => attempt(async () => {
      tasks = await call('/api/tasks', {})
      drawTasks()
    })))
    refreshButton.disabled = !!tasks.loading
    return [...sections, h('p', { className: 'hint' }, refreshButton, ' ', tasks.at ? t.updated(when(tasks.at)) : '')]
  })
}

function drawAutomations() {
  const list = board?.automations
  redraw(ui.automations, [list, Math.floor(Date.now() / 6e4)], () => {
    if (!board) return []
    const create = !!list && keyed('new', button(`+ ${t.newAutomation}`, newAutomation, 'create'))
    if (!list?.length) return [create, h('p', { className: 'hint' }, t.noAutomations)]
    return [create, ...[...list].sort((a, b) => a.nextRunAt - b.nextRunAt).map((a) => h('div', { className: 'task' },
      h('div', {}, a.name, h('small', {},
        [a.enabled ? a.nextRunAt && `${t.next} ${when(a.nextRunAt)}` : t.paused, a.lastRunAt && `${t.last} ${when(a.lastRunAt)}`].filter(Boolean).join(', ')))))]
  })
}

const form = h('dialog', { id: 'form' })
document.body.append(form)
/** Asks for the least Orca needs. Everything else is changed there. */
function newAutomation() {
  if (!board.folders.length) return notice(t.noFolders)
  const labelled = (label, el) => h('label', {}, label, el)
  const options = (entries) => entries.map(([value, label]) => h('option', { value }, label))
  const name = h('input', { required: true, maxLength: 80 })
  const prompt = h('textarea', { required: true, rows: 4, placeholder: t.instructionHint })
  const cwd = h('select', {}, options(board.folders.map((p) => [p, p.split('/').slice(-2).join('/')])))
  const every = h('select', { onchange: () => fit() }, options(Object.entries(t.schedules)))
  const time = h('input', { type: 'time', value: '09:00', required: true })
  const weekday = new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' })
  const day = h('select', {}, options([1, 2, 3, 4, 5, 6, 0].map((n) => [n, weekday.format(Date.UTC(2023, 0, 1 + n))]))) // that day was a Sunday
  const cron = h('input', { placeholder: '0 9 * * 1-5', required: true })
  const model = h('select', {}, options([['', t.ownModel], ...models.filter((m) => !m.older).map((m) => [m.id, m.name])]))
  const go = h('button', { className: 'primary' }, t.create)
  const extra = [[time, t.time, ['daily', 'weekdays', 'weekly']], [day, t.day, ['weekly']], [cron, t.cron, ['cron']]].map(([el, label, when]) => [el, labelled(label, el), when])
  const fit = () => {
    for (const [el, box, when] of extra) box.hidden = el.disabled = !when.includes(every.value) // disabled, or it would still be required
  }
  const problem = h('p', { className: 'late', role: 'alert' })
  const submit = async (e) => {
    e.preventDefault()
    go.disabled = true
    go.textContent = t.creating
    problem.textContent = ''
    try {
      await call('/api/automation', { name: name.value, prompt: prompt.value, cwd: cwd.value, every: every.value, time: time.value, day: day.value, cron: cron.value.trim(), model: model.value })
      form.close()
      notice(t.created, [])
      board = await call('/api/dashboard')
      drawAutomations()
    } catch (error) {
      problem.textContent = error.message
    }
    go.disabled = false
    go.textContent = t.create
  }
  const chosenOf = (select) => select.selectedOptions[0].textContent
  const help = () => {
    form.close()
    const filled = [
      [t.name, name.value.trim()], [t.folder, cwd.value], [t.instruction, prompt.value.trim()], [t.often, chosenOf(every)],
      ...extra.filter(([el]) => !el.disabled).map(([el, box]) => [box.firstChild.data, el === day ? chosenOf(day) : el.value.trim()]),
      [t.model, model.value]
    ].filter(([, value]) => value)
    // A chat with Orca can only open where there have been conversations. The message names the folder anyway.
    const { orcaProjects } = data
    startChat(t.newAutomation, t.automationHelp(filled.map(([label, value]) => `- ${label}: ${value}`).join('\n')), orcaProjects.includes(cwd.value) ? cwd.value : orcaProjects[0])
  }
  form.replaceChildren(h('form', { onsubmit: submit }, h('h1', {}, t.newAutomation),
    labelled(t.name, name), labelled(t.folder, cwd), labelled(t.instruction, prompt),
    h('div', { className: 'pair' }, labelled(t.often, every), extra.map(([, box]) => box), labelled(t.model, model)),
    h('p', { className: 'hint' }, t.automationHint), problem,
    h('div', { className: 'row' }, button(t.helpMe, help, 'aside'), button(t.cancel, () => form.close()), go)))
  fit()
  form.showModal()
}

// ---- Settings: how it looks, kept in this browser ----

const DEFAULTS = { mode: 'dark', theme: 'graphite', size: 1, font: 'serif', accent: '', border: '', sources: {} }
let settings = { ...DEFAULTS, ...stored('crupier-settings', {}) }
const screens = new Set() // open terminals, as functions that set their text size
function applySettings() {
  const { dataset, style } = document.documentElement
  Object.assign(dataset, { theme: settings.theme, font: settings.font })
  style.colorScheme = settings.mode === 'system' ? 'light dark' : settings.mode
  style.setProperty('--zoom', settings.size)
  style.setProperty('--pick', settings.accent)
  style.setProperty('--border', settings.border)
  dataset.accent = settings.accent ? 'own' : ''
  for (const source of SOURCES) style.setProperty(`--${source}`, settings.sources[source] || '')
  for (const resize of screens) resize()
}
applySettings()
const change = (values) => {
  settings = { ...settings, ...values }
  store('crupier-settings', settings)
  applySettings()
}

/** The colour on screen, as the colour field wants it. */
function hexOf(source) {
  const el = dot(source)
  document.body.append(el)
  const [r, g, b] = getComputedStyle(el).backgroundColor.match(/\d+/g)
  el.remove()
  return '#' + [r, g, b].map((n) => Number(n).toString(16).padStart(2, '0')).join('')
}

/** A row with a switch: the whole row turns it on and off. */
const toggle = (id, props, ...label) => h('label', { className: 'setting', htmlFor: id }, label, h('input', { id, type: 'checkbox', className: 'switch', role: 'switch', ...props }))

function drawSettings() {
  const row = (title, role, control) => h('div', { className: 'setting', role, ariaLabel: title }, h('span', {}, title), control)
  const choice = (title, key, names) => row(title, 'radiogroup',
    h('div', { className: 'pick' }, Object.entries(names).sort(([a], [b]) => (key === 'size' ? a - b : 0)).map(([value, label]) => h('label', {},
      h('input', { type: 'radio', name: key, value, checked: String(settings[key]) === value, onchange: () => { change({ [key]: key === 'size' ? Number(value) : value }); if (key === 'mode') drawSettings() } }), label))))
  const look = byId('look')
  const colours = (title, key, names, usual) => {
    const own = !(settings[key] in names)
    const custom = h('label', { className: `custom ${own ? 'on' : ''}`, title: t.otherColour }, h('input', { type: 'color', ariaLabel: `${title}: ${t.otherColour}`, value: own ? settings[key] : '#8ab4f8', oninput: (e) => {
      change({ [key]: e.target.value })
      for (const el of look.querySelectorAll(`[name=${key}]`)) el.checked = false
      custom.classList.add('on')
      custom.style.setProperty('--swatch', e.target.value)
    } }))
    if (own) custom.style.setProperty('--swatch', settings[key])
    return row(title, 'group', h('div', { className: 'swatches' }, Object.entries(names).map(([value, label]) => {
      const el = h('input', { type: 'radio', name: key, value, title: label, ariaLabel: label, checked: settings[key] === value, onchange: () => { change({ [key]: value }); custom.classList.remove('on') } })
      el.style.setProperty('--swatch', value || usual)
      return el
    }), custom))
  }
  look.replaceChildren(
    h('section', {}, h('h2', {}, t.show), h('div', { className: 'group two' }, SOURCES.map((source) => {
      const el = toggle(`show-${source}`, { checked: !hidden.has(source), onchange: (e) => {
        if (e.target.checked) hidden.delete(source)
        else hidden.add(source)
        store('crupier-hidden', [...hidden])
        drawAll()
      } }, h('input', { type: 'color', value: hexOf(source), title: t.changeColour, ariaLabel: `${t.changeColour}: ${sourceName(source)}`, oninput: (e) => change({ sources: { ...settings.sources, [source]: e.target.value } }) }), h('span', {}, sourceName(source)))
      el.title = t.sourceHints[source] || ''
      return el
    }))),
    h('section', {}, h('h2', {}, t.look), h('div', { className: 'group' },
      choice(t.mode, 'mode', t.modes), choice(t.theme, 'theme', t.themes), choice(t.size, 'size', t.sizes), choice(t.font, 'font', t.fonts),
      colours(t.accent, 'accent', t.accents, '#8ab4f8'),
      colours(t.border, 'border', { ...t.accents, '': t.grey, '#8ab4f8': t.accents[''] }, '#959ca6'))),
    h('footer', {}, h('p', { className: 'hint' }, t.settingsHint), button(t.restore, () => { change(DEFAULTS); drawSettings() })))
}

// ---- Chat: every conversation as one, or a single topic ----

const chat = {
  head: h('header'), log: h('div', { className: 'log', tabIndex: 0 }), parts: h('div'),
  text: h('textarea', { rows: 1, ariaLabel: t.message }), files: h('div'),
  picker: h('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { attach(e.target.files); e.target.value = '' } }),
  add: button('+', () => chat.picker.click(), 'attach'), now: button(t.sendNow, () => submit(false, true)),
  cancel: button(t.cancel, () => { parts = null; drawParts() }), sort: button(t.sort, () => submit(true)),
  go: h('button', { className: 'primary' }), splitter: h('div', { className: 'splitter' }), heavy: h('div')
}
chat.form = h('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); submit() } },
  h('div', { className: 'box' }, chat.parts, chat.heavy, chat.files, chat.text, h('div', { className: 'row' }, chat.picker, chat.add, chat.splitter, chat.cancel, chat.sort, chat.now, chat.go)))
chat.add.title = chat.add.ariaLabel = t.attach
ui.chat = panel('chat')
ui.chat.append(chat.head, chat.log, chat.form)

let models = [{ id: 'haiku', name: 'Haiku' }] // until the real list arrives
const modelName = (full) => models.find((m) => m.full === full)?.name || full

/** A line with a ball, from less to more effort. Until it is moved it is grey, and Claude Code decides. */
function slider(levels, effort, onpick) {
  const now = h('b')
  const reset = button(t.efforts[''], () => { show(''); onpick(''); input.focus() })
  const input = h('input', { type: 'range', min: 0, max: levels.length - 1, step: 1, ariaLabel: t.effort, oninput: () => { show(levels[input.value]); onpick(levels[input.value]) } })
  // Pressing the ball where it already is chooses that level too.
  input.onclick = input.oninput
  const show = (level) => {
    input.value = level ? levels.indexOf(level) : Math.floor((levels.length - 1) / 2)
    input.style.setProperty('--at', input.value / (levels.length - 1))
    input.classList.toggle('unset', !level)
    input.setAttribute('aria-valuetext', t.efforts[level] || level)
    now.textContent = t.efforts[level] || level
    now.className = level ? 'on' : ''
    reset.hidden = !level
  }
  show(effort)
  return [h('h2', { className: 'effort' }, `${t.effort} `, now, reset),
    h('div', { className: 'slider' }, h('div', { className: 'dots' }, levels.map(() => h('i'))), input),
    h('div', { className: 'ends' }, h('small', {}, t.faster), h('small', {}, t.deeper))]
}

/** One quiet button for model and effort, with a menu above it. `own` is the model used when none is picked. */
const menu = h('div', { id: 'engines', popover: 'auto' })
document.body.append(menu)
function engine(label, get, set, own) {
  const el = h('button', { type: 'button', className: 'engine', title: `${t.model}, ${t.effort.toLowerCase()}` })
  el.popoverTargetElement = menu
  const draw = () => {
    const { model, effort } = get()
    const name = models.find((m) => m.id === model)?.name || (own ? modelName(own) : t.ownModel)
    el.replaceChildren(...[label && h('small', {}, label), h('span', {}, name), effort && h('small', { className: 'on' }, t.efforts[effort] || effort)].filter(Boolean))
  }
  const pick = (model, effort) => {
    set(model, hasEffort(model || own, effort) ? effort : '')
    draw()
    fill()
  }
  const fill = () => {
    const { model, effort } = get()
    const group = document.activeElement?.name
    const row = (name, value, current, text, onpick) =>
      h('label', { title: models.find((m) => m.id === value)?.hint || '' }, h('input', { type: 'radio', name, value, checked: value === current, onchange: onpick }), text)
    const option = (m) => row('engine', m.id, model, m.name, () => pick(m.id, effort))
    const older = models.filter((m) => m.older)
    const levels = models.find((m) => m.id === (model || own) || m.full === (model || own))?.efforts || []
    menu.replaceChildren(...[
      h('h2', {}, label || t.model),
      h('div', { className: 'choices' },
        (own || own === null) && row('engine', '', model, own ? `${t.ownModel}: ${modelName(own)}` : t.ownModel, () => pick('', effort)),
        models.filter((m) => !m.older).map(option)),
      older.length && h('details', { open: older.some((m) => m.id === model) || menu.querySelector('details')?.open }, h('summary', {}, t.olderModels), h('div', { className: 'choices' }, older.map(option))),
      levels.length ? slider(levels, effort, (level) => { set(model, level); draw() }) : [h('h2', {}, t.effort), h('p', { className: 'hint' }, t.noEffort)]
    ].flat().filter(Boolean))
    if (group) menu.querySelector(`input[name="${group}"]:checked`)?.focus()
  }
  el.onclick = () => {
    const box = el.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - 348))}px`
    menu.style.bottom = `${innerHeight - box.top + 6}px`
    menu.style.maxHeight = `${box.top - 14}px`
    menu.replaceChildren()
    fill()
  }
  draw()
  return el
}
const hasEffort = (model, effort) => !!models.find((m) => m.id === model || m.full === model)?.efforts?.includes(effort)

// ---- Files: in a message, and in the one you are writing ----

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf' }
const TEXT = /^(txt|md|csv|tsv|json|jsonl|log|xml|ya?ml|toml|ini|html?|css|sql|sh|py|js|ts|tsx|jsx|swift|java|go|rs|rb|php|tf)$/
const MAX_FILE = 50 * 2 ** 20 // the same limit as in files.js
const extension = (file) => file.name.match(/\.(\w+)$/)?.[1].toLowerCase() || ''
const isImage = (file) => /^image/.test(TYPES[extension(file)])

const loaded = new Map() // address -> its content, kept for the thumbnails
/** A file has a path on disk, or is an image inside a conversation (id, uuid and n). `fresh` reads it again: it may have changed. */
function fetchFile(file, preview, fresh) {
  const where = file.path ? { path: file.path, ...(preview && { preview: 1 }) } : { id: file.id, uuid: file.uuid, n: file.n }
  const address = `/api/file?${new URLSearchParams(where)}`
  if (fresh || !loaded.has(address)) {
    const content = fetch(address, { headers: headers() }).then(async (res) => {
      if (!res.ok) throw new Error(t[(await res.json()).error] || t.no_file)
      // The type comes from this short list, never from the file, so it cannot run anything here.
      return new Blob([await res.arrayBuffer()], { type: preview ? 'image/png' : TYPES[extension(file)] || 'application/octet-stream' })
    })
    content.catch(() => loaded.delete(address))
    loaded.set(address, content.then((blob) => ({ blob, url: URL.createObjectURL(blob) })))
    loaded.get(address).catch(() => {})
  }
  return loaded.get(address)
}

const viewer = h('dialog', { id: 'viewer', onclick: (e) => e.target === viewer && viewer.close() })
document.body.append(viewer)
/** Images, PDF and text as they are. For the rest, the first page as macOS draws it. */
async function view(file) {
  const body = h('div', { className: 'body' }, h('p', { className: 'hint' }, t.loading))
  const actions = h('div', { className: 'actions' }, button(t.close, () => viewer.close()))
  viewer.replaceChildren(h('header', {}, h('h1', {}, file.name), actions), body)
  if (!viewer.open) viewer.showModal()
  try {
    const { blob, url } = await fetchFile(file, false, true)
    actions.prepend(h('a', { href: url, download: file.name }, t.download))
    const picture = (src) => h('img', { src, alt: file.name })
    if (isImage(file)) body.replaceChildren(picture(url))
    else if (extension(file) === 'pdf') body.replaceChildren(h('iframe', { src: url, title: file.name }))
    else if (TEXT.test(extension(file))) body.replaceChildren(h('pre', {}, await blob.slice(0, 300000).text()))
    else {
      const first = await fetchFile(file, true, true).catch(() => null)
      body.replaceChildren(...(first ? [h('p', { className: 'hint' }, t.firstPage), picture(first.url)] : [h('p', { className: 'hint' }, t.noPreview)]))
    }
  } catch (e) {
    body.replaceChildren(h('p', { className: 'hint' }, e.message))
  }
}

const download = (file) => attempt(async () => h('a', { href: (await fetchFile(file, false, true)).url, download: file.name }).click())

function fileChip(file, remove) {
  const open = button(isImage(file) ? '' : [h('b', {}, extension(file) || '·'), h('span', {}, file.name)], () => view(file), isImage(file) ? 'thumb' : 'doc')
  open.title = file.name
  open.ariaLabel = `${t.preview}: ${file.name}`
  if (isImage(file)) {
    fetchFile(file).then(({ url }) => open.append(h('img', { src: url, alt: '' })), () => open.append(file.name))
  }
  return h('span', { className: 'file' }, open,
    !remove && h('button', { type: 'button', className: 'save', title: t.download, ariaLabel: `${t.download}: ${file.name}`, onclick: () => download(file) }, '↓'),
    remove && h('button', { type: 'button', className: 'drop', title: t.remove, ariaLabel: `${t.remove}: ${file.name}`, onclick: remove }, '×'))
}
const chips = (files, remove) => !!files?.length && h('div', { className: 'files' }, files.map((f) => fileChip(f, remove && (() => remove(f)))))

let attached = [] // the files of the message being written
let uploading = 0
function drawAttached() {
  chat.files.replaceChildren(...[chips(attached, (f) => { attached = attached.filter((x) => x !== f); drawAttached() }),
    uploading > 0 && h('small', {}, t.uploading)].filter(Boolean))
  chat.go.disabled = chat.now.disabled = chat.sort.disabled = uploading > 0 // or it would go without them
}
const attach = (list) => attempt(async () => {
  const files = [...list]
  if (files.some((f) => f.size > MAX_FILE)) throw new Error(t.file_too_large)
  uploading++
  drawAttached()
  try {
    for (const file of files) {
      const res = await fetch(`/api/upload?${new URLSearchParams({ name: file.name })}`, { method: 'POST', headers: headers(), body: file })
      const answer = await res.json()
      if (!res.ok) throw new Error(t[answer.error] || answer.error)
      attached.push(answer)
    }
  } finally {
    uploading--
    drawAttached()
  }
})
chat.text.addEventListener('paste', (e) => {
  // Excel and Word copy a picture along with the text: there the text is what you want.
  if (!e.clipboardData.files.length || e.clipboardData.types.includes('text/plain')) return
  e.preventDefault()
  attach(e.clipboardData.files)
})
const carriesFiles = (e) => !parts && e.dataTransfer.types.includes('Files')
ui.chat.addEventListener('dragover', (e) => {
  if (!carriesFiles(e)) return
  e.preventDefault()
  ui.chat.classList.add('dropping')
})
ui.chat.addEventListener('dragleave', (e) => !ui.chat.contains(e.relatedTarget) && ui.chat.classList.remove('dropping'))
ui.chat.addEventListener('drop', (e) => {
  ui.chat.classList.remove('dropping')
  if (!carriesFiles(e)) return
  e.preventDefault()
  attach(e.dataTransfer.files)
})
// Dropped anywhere else, the browser would leave Crupier to open the file.
for (const type of ['dragover', 'drop']) addEventListener(type, (e) => e.dataTransfer?.types.includes('Files') && e.preventDefault())

const bubble = (m, id) => {
  const files = chips(m.files?.map((f) => ({ ...f, id })))
  return h('div', { className: `msg ${m.mark}` },
    (m.mark === 'question' || m.mark === 'error') && h('div', { className: 'tag' }, t[m.mark]),
    m.mark === 'user' ? [m.text && h('div', { className: 'text' }, m.text), files, m.pending && h('small', { className: `pending ${m.pending}` }, t.pendings[m.pending])] : [...markdown(m.text), files])
}

function topicLog({ messages, truncated }, id) {
  const out = truncated ? [h('p', { className: 'hint' }, t.truncated)] : []
  let steps = null
  for (const m of messages) {
    if (m.mark !== 'step') {
      steps = null
      out.push(bubble(m, id))
      continue
    }
    if (!steps) out.push((steps = keyed(`steps${m.at}`, h('details', { className: 'steps' }, h('summary')))))
    steps.append(bubble(m))
    steps.firstChild.textContent = t.steps(steps.children.length - 1)
  }
  return out
}

/** What you asked, and in one line how it went. The answer itself is read in its conversation. */
function feedLog({ messages }) {
  const out = []
  let previous = null
  for (const m of messages.filter((x) => !hidden.has(x.source))) {
    const open = () => data.topics.some((x) => x.id === m.id) && attempt(() => openTopic(m.id))
    if (m.id !== previous) {
      out.push(h('div', { className: 'where' },
        button([dot(m.source), m.title], open), h('small', {}, `${m.project}, ${when(m.at)}`)))
    }
    previous = m.id
    out.push(bubble(m, m.id))
    const topic = m.last && data.topics.find((x) => x.id === m.id)
    if (!topic && !m.reply) continue // it went on with the next message
    const status = topic ? topic.status : 'answered'
    const text = topic?.reason && topic.reason !== 'question' ? topic.summary : m.reply
    out.push(keyed(`${m.id}/${m.at}`, button([
      h('b', {}, t[topic?.reason] || t[status]), text && h('span', {}, text)
    ], open, `answer ${status}`)))
  }
  return out
}

/** Where a message ends up, and whether anyone can be asked for permission there. */
const movesToOrca = (topic) => !topic.orca && data.orcaProjects.includes(topic.cwd)
const whereTo = (topic) => h('p', { className: 'hint' }, topic.orca ? t.inOrca : movesToOrca(topic) ? t.movesToOrca : topic.elsewhere ? t.elsewhere : t.noWindow)

function drawHead(topic) {
  if (!topic) return redraw(chat.head, null, () => [h('h1', {}, t.everything)])
  const mark = (change) => () => attempt(async () => {
    await call('/api/mark', { id: topic.id, ...change })
    await refresh()
  })
  redraw(chat.head, [topic.id, topic.title, topic.status, topic.muted, topic.live, topic.elsewhere, topic.orca, topic.stoppable], () => [
    h('h1', {}, topic.title),
    h('p', { className: 'hint', title: topic.cwd }, `${t.project}: ${topic.cwd.split('/').slice(-2).join('/')}`),
    h('div', { className: 'actions' },
      button(`← ${t.all}`, showAll),
      topic.stoppable && button(t.stop, () => attempt(() => call('/api/stop', { id: topic.id }))),
      (topic.status === 'needs' || topic.status === 'review') && button(t.markDone, mark({ done: true })),
      topic.status === 'done' && !topic.muted && button(t.reopen, mark({ done: false })),
      button(topic.muted ? t.unmute : t.mute, mark({ muted: !topic.muted })),
      !topic.live && !topic.orca && button(t.inTerminal, () => attempt(() => newTerminal(topic)))),
    topic.muted && h('p', { className: 'hint' }, t.muteHint),
    whereTo(topic)
  ])
}

// Moving the blocks changes the height of the text: stay at the end if you were there.
let atEnd = true
chat.log.addEventListener('scroll', () => (atEnd = chat.log.scrollHeight - chat.log.scrollTop - chat.log.clientHeight < 40))
new ResizeObserver(() => atEnd && (chat.log.scrollTop = chat.log.scrollHeight)).observe(chat.log)

let logOf // which conversation the log shows
async function drawChat() {
  const id = openId
  const topic = data.topics.find((x) => x.id === id)
  drawHead(topic)
  const key = topic ? [id, topic.updatedAt, topic.status, topic.pending] : ['all', data.opening, visible().map((x) => [x.id, x.updatedAt, x.status, x.reason, x.summary, x.muted, x.pending])]
  if (drawn.get(chat.log) === JSON.stringify(key)) return
  const answer = await call(topic ? `/api/topic?id=${id}` : '/api/feed')
  if (id !== openId) return // another topic was opened meanwhile
  const { log } = chat
  const toEnd = logOf !== id || log.scrollHeight - log.scrollTop - log.clientHeight < 40
  const top = log.scrollTop
  log.classList.toggle('feed', !topic)
  redraw(log, key, () => (topic ? topicLog(answer, id) : feedLog(answer)))
  log.scrollTop = toEnd ? log.scrollHeight : top
  logOf = id
}

async function openTopic(id) {
  if (id !== openId) here = { model: '', effort: '' }
  openId = id
  showPanel('chat')
  drawTopics()
  drawComposer()
  await drawChat()
}
const showAll = () => attempt(() => openTopic(null))

// Write, check where each part goes, send.
let parts = null
let here = { model: '', effort: '' } // for the topic open in the chat

/** The model and effort picked under the message box, to split or for new topics. */
function chosen(use, model = stored(`crupier-${use}-model`, 'haiku')) {
  const effort = stored(`crupier-${use}-effort`, 'high')
  return { model, effort: hasEffort(model, effort) ? effort : '' }
}

function drawComposer() {
  // In a chat of Orca that is working, a message waits for its turn, unless you send it now.
  const waits = (id) => data.topics.some((x) => x.id === id && x.orca && x.status === 'working')
  const canWait = parts ? parts.some((p) => waits(p.topic)) : waits(openId)
  chat.go.textContent = canWait ? t.queue : parts ? t.send : openId ? t.sendHere : t.sort
  chat.now.hidden = !canWait
  chat.add.hidden = chat.files.hidden = !!parts
  chat.sort.hidden = !!parts || !openId
  chat.cancel.hidden = !parts
  chat.text.hidden = !!parts
  chat.text.placeholder = openId ? t.reply : t.placeholder
  chat.splitter.hidden = !!parts
  const topic = data.topics.find((x) => x.id === openId)
  const common = (label, use) => engine(label, () => chosen(use), (model, effort) => {
    store(`crupier-${use}-model`, model)
    store(`crupier-${use}-effort`, effort)
  })
  redraw(chat.splitter, [models, openId, topic?.model, topic?.orca], () => openId
    ? [!topic?.orca && engine('', () => here, (model, effort) => (here = { model, effort }), topic?.model || null)]
    : [common(t.splitWith, 'split'), common(t.newWith, 'new')])
  redraw(chat.heavy, [!parts && openId, topic?.usage?.context], () => [!parts && topic && heavy(topic, async () => {
    parts = [{ ...(await inNew(topic, chat.text.value.trim())), files: filesOf(attached) }]
    clearDraft()
    drawParts()
  })])
}

// The same limit as in graph.js. From here on, every message rereads too much.
const BIG_CONTEXT = 200000
/** Warns that a conversation is expensive to go on with, and offers a new one. The person decides. */
const isHeavy = (topic) => !movesToOrca(topic) && topic.usage?.context >= BIG_CONTEXT
const heavy = (topic, move) => isHeavy(topic) &&
  h('div', { className: 'heavy' }, h('span', {}, t.heavy(compact.format(topic.usage.context))), button(t.moveOn, () => attempt(move)))

/** A new topic that takes along the last question and answer, copied without any model. */
async function inNew(topic, text) {
  const { messages, file } = await call(`/api/topic?id=${topic.id}`)
  const last = (...marks) => messages.findLast((m) => marks.includes(m.mark))?.text
  const [, name, n] = topic.title.match(/^(.*?)(?: \((\d+)\))?$/s)
  const model = models.find((m) => m.full === topic.model)?.id // the same as it had
  return { topic: 'new', ...(model && chosen('new', model)), cwd: topic.cwd, title: `${name} (${Number(n || 1) + 1})`, text: t.carryOver(topic.title, last('user')?.slice(0, 1500), last('result', 'question')?.slice(0, 6000), text, file) }
}

const filesOf = (list) => list.map((f) => f.path)
function clearDraft() {
  chat.text.value = ''
  attached = []
  drawAttached()
}

function drawParts() {
  drawComposer()
  const field = (tag, ariaLabel, props, ...children) => h(tag, { ariaLabel, ...props }, ...children)
  const option = (value, label, current) => h('option', { value, selected: value === current }, label)
  chat.parts.replaceChildren(...(parts || []).map((part, i) => {
    const topic = part.topic !== 'new' && data.topics.find((x) => x.id === part.topic)
    // A new topic starts with the model chosen under the message box. A conversation keeps its own unless you change it.
    if (!topic && !part.model) Object.assign(part, chosen('new'))
    return h('div', { className: 'part' },
      h('div', { className: 'line' },
        field('select', t.topicLabel, { onchange: (e) => { Object.assign(part, { topic: e.target.value, model: '', effort: '' }); drawParts() } },
          option('new', t.newTopic, part.topic),
          data.topics.map((x) => option(x.id, `${x.title} (${x.project})`, part.topic))),
        !topic && field('input', t.title, { value: part.title, placeholder: t.title, oninput: (e) => (part.title = e.target.value) }),
        field('button', t.remove, { type: 'button', className: 'drop', title: t.remove, onclick: () => { parts.splice(i, 1); if (!parts.length) parts = null; drawParts() } }, '×')),
      field('textarea', t.message, { value: part.text, rows: Math.min(part.text.split('\n').length, 8), oninput: (e) => (part.text = e.target.value) }),
      chips(part.files?.map((path) => ({ path, name: path.split('/').pop() })), (f) => { part.files = part.files.filter((x) => x !== f.path); drawParts() }),
      topic ? whereTo(topic) : h('p', { className: 'hint' }, data.orcaProjects.includes(part.cwd) ? t.newInOrca : t.noWindow),
      topic && heavy(topic, async () => { parts[i] = { ...(await inNew(topic, part.text)), files: part.files }; drawParts() }),
      h('div', { className: 'line' },
        topic ? h('small', {}, `${topic.project}, ${when(topic.updatedAt)}`)
          : field('select', t.project, { className: 'folder', title: part.cwd, onchange: (e) => { part.cwd = e.target.value; drawParts() } },
            data.projects.map((p) => option(p, p.split('/').slice(-2).join('/'), part.cwd))),
        !(topic && topic.orca) && engine('', () => ({ model: part.model || '', effort: part.effort || '' }), (model, effort) => Object.assign(part, { model, effort }), topic ? topic.model || null : undefined)))
  }))
}

/** Why the person should look before a sorted message goes, or null if it can go alone: one part, a clear place and nothing to warn about. */
function whyAsk({ failed, parts }) {
  if (failed) return t.splitFailed
  if (parts.length > 1) return ''
  if (!parts[0].sure) return t.notSure
  if (byId('quota').classList.contains('high')) return t.quotaHigh
  const topic = data.topics.find((x) => x.id === parts[0].topic)
  return topic && isHeavy(topic) ? '' : null // the part itself says it is heavy
}

async function submit(sort, now) {
  const text = chat.text.value.trim()
  if (uploading || (!parts && !text && !attached.length)) return
  if (!parts && !text && (!openId || sort)) return notice(t.empty) // files alone do not say where they go
  const controls = [chat.go, chat.now, chat.sort, chat.text]
  controls.forEach((el) => (el.disabled = true))
  await attempt(async () => {
    notice()
    let going = parts
    if (!going && (sort || !openId)) {
      chat[openId ? 'sort' : 'go'].textContent = t.sorting
      const answer = await call('/api/split', { text, ...chosen('split') })
      // Nobody knows yet which part they go with: they start in all, and you take them out where they do not belong.
      going = answer.parts.map((part) => ({ ...part, ...(part.topic === 'new' && chosen('new')), files: filesOf(attached) }))
      const why = whyAsk(answer)
      if (why !== null) {
        parts = going
        return notice(why)
      }
    }
    const list = (going || [{ topic: openId, text, files: filesOf(attached), ...here }]).map(async (part) => {
      const topic = data.topics.find((x) => x.id === part.topic)
      if (!topic || !movesToOrca(topic)) return part
      return { ...(await inNew(topic, part.text)), files: part.files, from: topic.id, ...(part.model && { model: part.model, effort: part.effort }) }
    })
    const { ids, opened } = await call('/api/send', { now, copyName: t.copyName, parts: await Promise.all(list) }).catch((e) => {
      parts = going // if it cannot go, it is shown, to change it or try again
      throw e
    })
    if (opened.length) notice(t.openedInOrca([...new Set(opened)].join(', ')), [])
    parts = null
    clearDraft()
    if (openId) openId = ids[0] || null // stay where you were: a copy, if it was open elsewhere
    await refresh()
  })
  controls.forEach((el) => (el.disabled = false))
  chat.sort.textContent = t.sort
  drawParts()
  ;(parts ? chat.go : chat.text).focus()
}
chat.text.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    chat.form.requestSubmit()
  }
}

// ---- Terminals ----

function terminalPanel() {
  const element = panel('term')
  let id = null
  let stop = null

  async function connect(api) {
    if (!id) {
      id = (await call('/api/term/open', {})).id
      api.updateParameters({ id })
    }
    const res = await fetch(`/api/term/stream?id=${id}`, { headers: headers(), signal: (stop = new AbortController()).signal })
    if (!res.ok) {
      id = null // Crupier restarted since: start a fresh shell
      return connect(api)
    }
    element.replaceChildren()
    const term = new Terminal({ fontSize: 13 * settings.size, theme: { background: '#0d0e10' }, scrollback: 5000 })
    const fit = new FitAddon.FitAddon()
    term.loadAddon(fit)
    term.open(element)
    fit.fit() // before the replay, or old lines wrap at the wrong width
    let queue = Promise.resolve() // one request at a time, so keys arrive in order
    const post = (path, body) => (queue = queue.then(() => call(path, { id, ...body })).catch((e) => notice(e.message)))
    term.onData((text) => post('/api/term/write', { data: text }))
    term.onResize(({ cols, rows }) => post('/api/term/resize', { cols, rows }))
    const refit = () => element.clientHeight > 20 && fit.fit()
    const setSize = () => {
      if (term.options.fontSize === 13 * settings.size) return
      term.options.fontSize = 13 * settings.size
      refit()
    }
    screens.add(setSize)
    const resize = new ResizeObserver(refit)
    resize.observe(element)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    try {
      for (let chunk; !(chunk = await reader.read()).done; ) term.write(chunk.value)
    } catch {} // the panel was closed, or Crupier stopped
    resize.disconnect()
    screens.delete(setSize)
    term.dispose()
    id = null
    element.replaceChildren(h('p', { className: 'hint' }, t.ended, ' ', button(t.reopenTerminal, () => attempt(() => connect(api)))))
  }

  return {
    element,
    init({ params, api }) {
      id = params.id || null
      attempt(() => connect(api))
    },
    dispose() {
      if (id && !leaving) call('/api/term/close', { id }).catch(() => {})
      stop?.abort()
    }
  }
}
let leaving = false
addEventListener('pagehide', () => (leaving = true))

async function newTerminal(topic, group) {
  const { id } = await call('/api/term/open', { topic: topic?.id })
  const open = dock.panels.filter((p) => p.id.startsWith('terminal'))
  const beside = group ? group.activePanel : open[0]
  let n = open.length + 1
  while (open.some((p) => p.title === `${t.terminal} ${n}`)) n++
  dock.addPanel({
    id: `terminal-${id}`, component: 'terminal', title: topic?.title.slice(0, 30) || `${t.terminal} ${n}`, params: { id },
    position: beside ? { referencePanel: beside.id } : dock.getPanel('chat') ? { referencePanel: 'chat', direction: 'below' } : undefined
  })
}

// ---- Blocks ----

const ICONS = {
  graph: 'M5 5l10 3M5 5l3 10M15 8l-7 7M5 3a2 2 0 1 0 .01 0zM15 6a2 2 0 1 0 .01 0zM8 13a2 2 0 1 0 .01 0z',
  chat: 'M3 4h14v9H9l-4 4v-4H3z', summary: 'M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z',
  topics: 'M3 5h2M8 5h9M3 10h2M8 10h9M3 15h2M8 15h9', usage: 'M4 17V10M10 17V3M16 17v-9',
  tasks: 'M3 3h14v14H3zM6.500 10l2.500 2.500 4.500-5', automations: 'M10 5v5l3 2M10 2.500a7.500 7.500 0 1 0 .01 0z', terminal: 'M4 5l5 5-5 5M11 15h6'
}
function blockIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', ICONS[kind] || ICONS.terminal)
  svg.append(path)
  return svg
}
function tabWithIcon() {
  const element = h('div', { className: 'tab' })
  return {
    element,
    init({ api, title: saved }) {
      const kind = api.id.split('-')[0]
      const title = (kind !== 'terminal' && t[kind]) || saved // a saved layout keeps old names
      element.classList.add(`is-${kind}`)
      const close = button('×', (e) => { e.stopPropagation(); api.close() }, 'close')
      close.setAttribute('aria-label', `${t.close} ${title}`)
      close.onpointerdown = (e) => e.stopPropagation() // or pressing it starts a drag
      element.append(blockIcon(kind), h('span', {}, title), close)
    }
  }
}

const dock = window['dockview-core'].createDockview(byId('dock'), {
  theme: { name: 'crupier', className: 'dockview-theme-dark crupier-dock', gap: 6 },
  defaultRenderer: 'always', // keeps scroll and terminals while their tab is hidden
  defaultTabComponent: 'tab',
  createTabComponent: () => tabWithIcon(),
  // Every block has the button; the styles show it only next to terminals.
  createLeftHeaderActionComponent: (group) => {
    const add = button('+', () => attempt(() => newTerminal(null, group)), 'add')
    add.title = add.ariaLabel = t.newTerminal
    return { element: add, init() {}, dispose() {} }
  },
  createComponent: ({ name }) => (name === 'terminal' ? terminalPanel() : { element: ui[name] || h('div'), init() {} })
})

function defaultLayout() {
  dock.clear()
  const add = (name, position, size) => dock.addPanel({ id: name, component: name, title: t[name], position, ...size })
  const { clientWidth: width, clientHeight: height } = byId('dock')
  add('chat')
  add('graph', { referencePanel: 'chat' }, { inactive: true })
  add('topics', { referencePanel: 'chat', direction: 'left' }, { initialWidth: width / 4 })
  if (board?.terminal !== false) add('terminal', { referencePanel: 'chat', direction: 'below' }, { initialHeight: height / 4 })
  add('summary', { referencePanel: 'topics', direction: 'above' }, { initialHeight: Math.min(340, height * 0.45) })
  // Two blocks with tabs, not five short ones that each need scrolling.
  add('tasks', { referencePanel: 'topics' }, { inactive: true })
  for (const name of ['usage', 'automations']) add(name, { referencePanel: 'summary' }, { inactive: true })
  requestAnimationFrame(() => (chat.log.scrollTop = chat.log.scrollHeight)) // moving it lost the scroll
}

function showPanel(name) {
  const existing = dock.getPanel(name)
  if (existing) return existing.api.setActive()
  const first = dock.panels[0]
  dock.addPanel({
    id: name, component: name, title: t[name],
    position: name === 'graph' && dock.getPanel('chat') ? { referencePanel: 'chat' } : first && { referencePanel: first.id, direction: name === 'chat' ? 'right' : 'left' }
  })
}

function drawMenu() {
  const menu = byId('menu')
  const item = (label, fn) => button(label, () => {
    menu.open = false
    attempt(async () => fn())
  })
  byId('blocks').previousElementSibling.textContent = t.settings
  byId('blocks').replaceChildren(h('h2', {}, t.blocks), h('div', { className: 'group two' },
    ['chat', 'graph', 'summary', 'topics', 'usage', 'tasks', 'automations'].map((name) =>
      toggle(`block-${name}`, { value: name, onchange: (e) => (e.target.checked ? showPanel(name) : dock.removePanel(dock.getPanel(name))) }, blockIcon(name), h('span', {}, t[name])))),
  h('div', { className: 'actions' }, item(t.newTerminal, () => newTerminal()), item(t.reset, defaultLayout)))
}
/** Ticks the blocks that are on screen, however they got there. */
function tickBlocks() {
  for (const el of byId('blocks').querySelectorAll('input')) el.checked = !!dock.getPanel(el.value)
}
addEventListener('click', (e) => { // by its path: a button that redraws itself is no longer inside
  if (!e.composedPath().includes(byId('menu'))) byId('menu').open = false
})
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.closest?.('.term, #engines, dialog')) return
  if (byId('menu').open) byId('menu').open = false
  else if (openId) showAll()
})

// ---- Start ----

function drawAll() {
  drawSources()
  drawSummary()
  drawTopics()
  drawUsage()
  drawTasks()
  drawAutomations()
  drawGraph()
  drawComposer()
  const waiting = visible().filter((x) => x.status === 'needs').length
  document.title = waiting ? `(${waiting}) Crupier` : 'Crupier'
  attempt(drawChat)
}
async function refresh() {
  data = await call('/api/topics')
  drawAll()
}

let failing = false
async function loop() {
  try {
    await refresh()
    if (data.warning) notice(`${t.warning}: ${data.warning}`)
    else if (failing) notice()
    failing = !!data.warning
  } catch (e) {
    failing = true
    notice(e.message)
  }
  setTimeout(loop, 3000)
}
async function slowLoop() {
  try {
    ;[board, tasks] = await Promise.all([call('/api/dashboard'), call('/api/tasks')])
    if (dock.getPanel('graph')) graph.data = await call('/api/graph')
    drawAll()
  } catch {} // the main loop already says what is wrong
  setTimeout(slowLoop, tasks?.loading ? 2000 : 10000)
}

addEventListener('DOMContentLoaded', () => { // once graph.js has added its block
  drawMenu()
  drawSettings()
  drawParts()
  try {
    dock.fromJSON(stored('crupier-layout'))
  } catch {
    defaultLayout() // first visit, or a layout from an older version
  }
  tickBlocks()
  dock.onDidLayoutChange(() => {
    store('crupier-layout', dock.toJSON())
    tickBlocks()
  })
  loop()
  slowLoop()
  attempt(async () => {
    const list = (await call('/api/models')).models
    if (list.length) models = list
    drawParts()
  })
})
