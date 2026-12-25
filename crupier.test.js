'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { arrived, parseTranscript, statusOf, pairChats, withFiles, written, pathsIn } = require('./lib.js')
const { updateUsage, usageBySession, days } = require('./usage.js')
const { systemsOf, buildGraph } = require('./graph.js')
const { boardQuery, triggerArgs } = require('./panels.js')

const at = '2026-01-01T10:00:00.000Z'
const user = (content, extra) => ({ type: 'user', timestamp: at, cwd: '/w', message: { content }, ...extra })
const said = (text, stop_reason = 'end_turn', extra) => ({
  type: 'assistant', timestamp: at, cwd: '/w', message: { stop_reason, content: [{ type: 'text', text }] }, ...extra
})
const uses = (name, input = {}) => ({
  type: 'assistant', timestamp: at, message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name, input }] }
})
const toolResult = user([{ type: 'tool_result', content: 'ok' }])
const parse = (...lines) => parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'))
const status = (topic, extra) => statusOf({ topic, ...extra })

test('folds the steps and keeps how the turn ended', () => {
  const topic = parse(user('do it'), said('Looking', 'tool_use'), uses('Bash'), toolResult, said('All done.'))
  assert.deepEqual(topic.messages.map((m) => m.mark), ['user', 'step', 'result'])
  assert.deepEqual(status(topic), { status: 'review' })
})

test('a question needs you, even when muted', () => {
  const topic = parse(user('do it'), said('Ready.\n\n**Shall I send it?**\n\n*Nothing changed.*'))
  assert.deepEqual(status(topic, { saved: { muted: true } }), { status: 'needs', reason: 'question' })
  const tool = parse(user('x'), uses('AskUserQuestion', { questions: [{ question: 'Red or blue?' }] }))
  assert.equal(status(tool).reason, 'question')
  assert.equal(tool.messages.at(-1).text, 'Red or blue?')
})

test('errors and cut turns need you; a turn you interrupted does not', () => {
  assert.equal(status(parse(user('x'), said('API Error', 'stop_sequence', { isApiErrorMessage: true }))).reason, 'error')
  assert.equal(status(parse(user('x'), uses('Bash'))).reason, 'cut')
  assert.equal(status(parse(user('x'), uses('Bash'), user('[Request interrupted by user]'))).status, 'review')
})

test('done lasts until something new happens', () => {
  const topic = parse(user('x'), said('Done.'))
  assert.equal(status(topic, { saved: { doneAt: Date.parse(at) } }).status, 'done')
  assert.equal(status(topic, { saved: { doneAt: Date.parse(at) - 1 } }).status, 'review')
  assert.equal(status(topic, { saved: { muted: true } }).status, 'done')
  assert.equal(status(topic, { since: Date.now() }).status, 'done')
  assert.equal(status(topic, { since: Date.now(), saved: { doneAt: 0 } }).status, 'review')
})

test('live state wins over the transcript', () => {
  const topic = parse(user('x'), said('Done.'))
  assert.equal(status(topic, { live: { status: 'busy' } }).status, 'working')
  assert.equal(status(topic, { live: { status: 'waiting' } }).status, 'needs')
})

test('ignores broken lines, subagents and local commands', () => {
  const lines = [user('hi'), { type: 'assistant' }, said('Done.'), said('inner', 'end_turn', { isSidechain: true }), user('<command-name>/model')]
  const topic = parseTranscript('{"cut\n' + lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.deepEqual(topic.messages.map((m) => m.text), ['hi', 'Done.'])
  assert.equal(topic.open, false)
})

test('keeps the files of a message apart, and shows one sent in the middle of a turn', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }
  const steer = (extra) => ({ type: 'attachment', uuid: 's', timestamp: at, attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'and this', origin: { kind: 'human' }, ...extra } })
  const topic = parse(user([image, { type: 'text', text: 'like [Image #1] here [Image #1]' }], { uuid: 'u' }), said('Looking', 'tool_use'), steer(), steer({ commandMode: 'task-notification' }), steer({ origin: { kind: 'peer' } }), said('Done.'))
  assert.deepEqual(topic.messages.map((m) => [m.mark, m.text]), [['user', 'like [Image #1] here'], ['step', 'Looking'], ['user', 'and this'], ['result', 'Done.']])
  assert.deepEqual(topic.messages[0].files, [{ name: 'image-1.png', uuid: 'u', n: 0 }])
  assert.equal(parse(user([image], { uuid: 'u' })).messages.length, 1) // an image alone is a message too
  const sent = withFiles('look', ['/a/my file.pdf', '/b.xlsx'])
  assert.deepEqual(written(sent + '\n\nFolder: /w'), { text: 'look\n\nFolder: /w', files: [{ name: 'my file.pdf', path: '/a/my file.pdf' }, { name: 'b.xlsx', path: '/b.xlsx' }] })
  assert.deepEqual(written(withFiles('', ['/b.xlsx'])).text, '')
  assert.deepEqual(pathsIn('In `/a/my b.zip`, [c](/c.js:12), `~/d.pdf` and `/a/my b.zip`, not `npm test` or [x](https://x.y/z)'), ['/a/my b.zip', '/c.js', '~/d.pdf'])
})

test('counts tokens once per reply, once per fork, and only what is new', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crupier-usage-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const reply = (id, output, extra) => JSON.stringify({
    type: 'assistant', timestamp: at, message: { id, usage: { input_tokens: 10, cache_read_input_tokens: 100, output_tokens: output } }, ...extra
  }) + '\n'
  const [a, b] = ['a', 'b'].map((id) => ({ id, file: path.join(dir, id + '.jsonl') }))
  fs.writeFileSync(a.file, reply('m1', 1) + reply('m1', 5) + reply('m2', 5).slice(0, 40)) // the last line is half written
  await updateUsage([a])
  assert.deepEqual(usageBySession().a, { fresh: 15, cached: 100, context: 110 })
  fs.appendFileSync(a.file, reply('m2', 5).slice(40))
  fs.writeFileSync(b.file, reply('m0', 5, { forkedFrom: {} }) + reply('m1', 5, { sessionId: 'a' }) + reply('m2', 5, { sessionId: 'b' }) + reply('m3', 5, { sessionId: 'b' })) // a copy: marked in both ways, and not marked
  await updateUsage([a, b])
  assert.equal(usageBySession().a.fresh, 30)
  assert.equal(usageBySession().b.fresh, 15)
  assert.deepEqual(Object.values(days), [{ a: 30, b: 15 }])
})

test('an Orca chat is paired only when there is no doubt', () => {
  const topic = (id, text) => ({ id, messages: [{ mark: 'user', text: 'x' }, { mark: 'result', text }] })
  const chat = (orcaSessionId, lastAssistantMessage) => ({ orcaSessionId, lastAssistantMessage })
  const long = 'The report is ready\n\nand nothing was sent.'
  const pairs = (...args) => [...pairChats(...args)]
  assert.deepEqual(pairs([topic('a', long), topic('b', 'Done.')], [chat('A', 'The report is ready and'), chat('B', 'Done.')]), [['a', 'A']])
  assert.deepEqual(pairs([topic('a', long), topic('b', long)], [chat('A', long)]), [])
  assert.deepEqual(pairs([topic('a', long)], [chat('A', long), chat('B', long)]), [])
  assert.deepEqual(pairs([topic('a', 'Working')], [chat('A', 'x')], new Map([['a', 'A']])), [['a', 'A']])
})

test('Notion names cannot break out of the query', () => {
  const query = boardQuery({ id: 'x', title: 'a"b', status: 'S', done: ["it's"] })
  assert.equal(query, `SELECT url, "a""b" AS "title", "S" AS "status" FROM "collection://x" WHERE "S" IS NULL OR "S" NOT IN ('it''s')`)
})

test('an automation only takes a schedule that makes sense', () => {
  assert.deepEqual(triggerArgs({ every: 'weekly', time: '08:30', day: '0' }), ['--trigger=weekly', '--time=08:30', '--day=0'])
  assert.deepEqual(triggerArgs({ every: 'cron', cron: '*/10 9-18 * * MON-FRI' }), ['--trigger=*/10 9-18 * * MON-FRI'])
  for (const bad of [{}, { every: 'daily', time: '25:00' }, { every: 'weekly', time: '08:00', day: '7' }, { every: 'cron', cron: '* * * *' }, { every: 'cron', cron: '--x * * * * *' }]) assert.equal(triggerArgs(bad), null)
})

test('the graph links conversations, tasks and systems, and points out waste', () => {
  assert.deepEqual(systemsOf('Bash', { command: 'cd x && git status\necho "docker "; npm test' }), ['git', 'npm'])
  assert.deepEqual(systemsOf('mcp__0a1b2c3d-1111__notion-fetch'), ['Notion'])
  assert.deepEqual(systemsOf('Read'), [])
  const page = '0123456789abcdef0123456789abcdef'
  const chat = (id, title, more) => ({ id, title, cwd: '/w', project: 'w', source: 'cli', status: 'review', usage: { fresh: 10, context: 5 }, ...more })
  const { nodes, links, findings } = buildGraph({
    topics: [chat('a', 'A', { usage: { fresh: 1, context: 300000 } }), chat('b', 'B', { text: 'see ABC-123' }), chat('h', 'Reread', { status: 'done', cwd: '/h', project: 'h', usage: { fresh: 5, cached: 1000 } }), ...'cdefg'.split('').map((id) => chat(id, 'Run', { status: 'done' }))],
    work: {
      a: { systems: { git: 2 }, files: new Set(['/w/x']), refs: new Set([page]) },
      b: { systems: { git: 1 }, files: new Set(['/w/x']), refs: new Set() }
    },
    tasks: [{ title: 'ABC-123 Fix', url: `https://notion.so/${page}`, project: 'W' }]
  })
  assert.equal(nodes.filter((n) => n.kind === 'chat').length, 4) // the five runs are one
  assert.equal(nodes.filter((n) => n.kind === 'project').length, 2) // the task's project is the folder /w; /h has one chat but spent the most
  assert.ok(links.some(([a, b, n]) => a === 'a' && b === 's:git' && n === 2))
  assert.deepEqual(findings.map((f) => [f.type, f.n]), [['spent', 5], ['manyRuns', 50], ['sameTask', 2], ['overlap', 1], ['spent', 10], ['bigContext', 300000]]) // by cost
})

test('server: refuses strangers, resumes closed sessions and copies open ones', async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crupier-')))
  const [closed, opened, inOrca] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333']
  const dir = path.join(home, '.claude/projects', home.replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  for (const id of [closed, opened]) {
    const lines = [user('hi', { cwd: home }), said('Done.', 'end_turn', { cwd: home })]
    fs.writeFileSync(path.join(dir, id + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'))
  }
  fs.mkdirSync(path.join(home, '.crupier'))
  fs.writeFileSync(path.join(home, '.crupier/state.json'), '{}') // its key is missing: it must make one, not let everyone in
  // A stand-in for `claude` that logs its arguments and message.
  fs.writeFileSync(path.join(home, 'claude'), `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === 'agents') console.log(JSON.stringify([{ sessionId: '${opened}', status: 'idle' }]))
else if (!args.includes('--input-format')) { // asked for its models, it lists none
  const text = require('fs').readFileSync(0, 'utf8')
  require('fs').appendFileSync('${home}/log', JSON.stringify({ args, text }) + '\\n')
  console.log(JSON.stringify({ type: 'result', is_error: false, permission_denials: [{ tool_name: 'Bash' }] }))
}`, { mode: 0o755 })
  // A stand-in for `orca` with one chat.
  const reply = 'This one lives in Orca.'
  fs.writeFileSync(path.join(home, 'orca'), `#!${process.execPath}
const args = process.argv.slice(2)
if (/send|launch|create/.test(args[1])) require('fs').appendFileSync('${home}/orca-log', JSON.stringify(args) + '\\n')
const agents = [{ kind: 'chat', orcaSessionId: 'o1', lastAssistantMessage: '${reply}' }]
const worktrees = [{ id: 'old', path: '${home}', displayName: 'Old', lastActivityAt: 1 }, { id: 'new', path: '${home}', displayName: 'New', lastActivityAt: 2 }]
const automations = [{ name: 'Nightly', prompt: 'Long run', runContext: { path: '${home}/inner' } }]
console.log(JSON.stringify({ ok: /agent|worktree/.test(args[0]) || args[1] === 'list' || args.includes('--name=--Good'), error: { message: 'Not today' }, result: { agents, worktrees, automations } }))`, { mode: 0o755 })
  const port = 20000 + (process.pid % 20000)
  const env = { ...process.env, HOME: home, PATH: home, CRUPIER_PORT: port, CLAUDE_CONFIG_DIR: path.join(home, '.claude') }
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env })
  t.after(() => {
    server.kill()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const banner = await new Promise((resolve) => server.stdout.once('data', (d) => resolve(String(d))))
  const token = banner.match(/#(\w+)/)[1]
  const call = async (url, body, headers = { 'x-crupier-token': token }) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) })
    return { code: res.status, ...(await res.json()) }
  }

  assert.equal((await call('/api/topics', null, {})).code, 401)
  const raw = (method, url, headers, ...chunks) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'x-crupier-token': token, ...headers } }, (res) => resolve(res.resume().statusCode))
    req.on('error', reject)
    chunks.forEach((chunk, i) => setTimeout(() => req.write(chunk), i * 50))
    setTimeout(() => req.end(), chunks.length * 50)
  })
  assert.equal(await raw('GET', '/api/topics', { host: `evil.example:${port}` }), 403) // DNS rebinding, even with the key
  assert.equal((await call('/api/topics')).topics.length, 2)
  // Same folder and title: one card to review, and marking or muting it covers both.
  const statuses = async () => (await call('/api/topics')).topics.map((x) => x.status).sort()
  await call('/api/mark', { id: closed, done: false })
  await call('/api/mark', { id: opened, done: false })
  assert.deepEqual(await statuses(), ['done', 'review'])
  const { id } = (await call('/api/topics')).topics.find((x) => x.status === 'review')
  await call('/api/mark', { id, muted: true })
  assert.deepEqual(await statuses(), ['done', 'done'])
  await call('/api/mark', { id, muted: false })
  await call('/api/mark', { id, done: true })
  assert.deepEqual(await statuses(), ['done', 'done'])
  assert.equal((await call('/api/send', { parts: [{ topic: 'new', cwd: '/etc', text: 'x' }] })).error, 'unknown_project')

  assert.equal((await call('/api/send', { parts: [{ topic: closed, text: 'x', model: '--evil' }] })).error, 'unknown_model')
  assert.equal((await call('/api/send', { parts: [{ topic: closed, text: 'x', effort: '--evil' }] })).error, 'unknown_model')

  const sent = await call('/api/send', {
    parts: [{ topic: closed, text: '--help' }, { topic: closed, text: 'and this' }, { topic: opened, text: 'go', model: 'haiku', effort: 'low' }]
  })
  assert.equal(sent.ids.length, 2)
  let topics
  for (let i = 0; i < 50; i++) {
    topics = (await call('/api/topics')).topics
    if (!topics.some((x) => x.status === 'working')) break
    await new Promise((r) => setTimeout(r, 100))
  }
  const log = fs.readFileSync(path.join(home, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const resumed = log.find((l) => l.args.includes(closed))
  assert.equal(resumed.text, '--help\n\nand this')
  assert.ok(!resumed.args.includes('--fork-session'))
  assert.ok(!resumed.args.includes('--model'))
  assert.equal(log.find((l) => l.args.includes(opened)).args.join(' ').includes('--model haiku --effort low'), true)
  assert.ok(log.find((l) => l.args.includes(opened)).args.includes('--fork-session'))
  assert.equal(topics.find((x) => x.id === closed).reason, 'denied')

  // A chat of Orca gets the message there: no copy, no second process.
  const lines = [user('hi', { cwd: home }), said(reply, 'end_turn', { cwd: home })]
  fs.writeFileSync(path.join(dir, inOrca + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.deepEqual((await call('/api/send', { parts: [{ topic: inOrca, text: '--now' }] })).ids, [inOrca])
  const orcaLog = () => JSON.parse(fs.readFileSync(path.join(home, 'orca-log'), 'utf8').trim().split('\n').at(-1))
  assert.deepEqual(orcaLog(), ['agent', 'send', 'orca_session_id:o1', '--text=--now', '--json'])
  assert.ok(!fs.readFileSync(path.join(home, 'log'), 'utf8').includes(inOrca))
  // Until the conversation shows it, it counts as working and cannot be sent twice.
  const waiting = async () => (({ status, pending }) => [status, pending])((await call('/api/topics')).topics.find((x) => x.id === inOrca))
  assert.deepEqual(await waiting(), ['working', ['sending']])
  assert.equal((await call('/api/send', { parts: [{ topic: inOrca, text: '--now' }] })).error, 'already_sent')
  assert.equal((await call(`/api/topic?id=${inOrca}`)).messages.at(-1).pending, 'sending')
  // With a file, and without waiting for its turn.
  const upload = (name, body = 'a,b') => fetch(`http://127.0.0.1:${port}/api/upload?${new URLSearchParams({ name })}`, { method: 'POST', headers: { 'x-crupier-token': token }, body }).then((r) => r.json())
  const file = await upload('../../ev\nil.csv')
  assert.equal(path.dirname(path.dirname(file.path)), path.join(home, '.crupier/files'))
  assert.equal(fs.readFileSync(file.path, 'utf8'), 'a,b')
  assert.ok(!file.name.includes('/') && !file.name.includes('\n'))
  await call('/api/send', { now: true, parts: [{ topic: inOrca, text: '', files: [file.path] }] })
  assert.deepEqual(orcaLog(), ['agent', 'send', 'orca_session_id:o1', `--text=Attached files:\n- ${file.path}`, '--now', '--json'])
  assert.equal((await call('/api/send', { parts: [{ topic: inOrca, text: 'x', files: ['/nope'] }] })).error, 'no_file')
  const get = (query, headers = { 'x-crupier-token': token }) => fetch(`http://127.0.0.1:${port}/api/file?${new URLSearchParams(query)}`, { headers })
  assert.equal(await (await get({ path: file.path })).text(), 'a,b')
  assert.equal((await get({ path: file.path }, {})).status, 401)
  assert.equal((await get({ path: home })).status, 404)
  const pasted = user([{ type: 'text', text: 'see' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }], { cwd: home, uuid: 'u1' })
  fs.appendFileSync(path.join(dir, inOrca + '.jsonl'), '\n' + JSON.stringify(pasted))
  assert.equal(await (await get({ id: inOrca, uuid: 'u1', n: 1 })).text(), 'hi')
  // A file named in an answer is offered, unless it does not exist.
  fs.appendFileSync(path.join(dir, inOrca + '.jsonl'), '\n' + JSON.stringify(said(`Left in \`${file.path}\`, not in \`/nope.zip\`.`, 'end_turn', { cwd: home })))
  assert.deepEqual((await call(`/api/topic?id=${inOrca}`)).messages.findLast((m) => !m.pending).files, [{ name: file.name, path: file.path }])
  // All the conversations: what was asked, with a line about the answer.
  const said1 = (await call('/api/feed')).messages.filter((m) => m.id === inOrca && !m.pending)
  assert.deepEqual(said1.map((m) => [m.text, m.reply, m.last]), [['hi', reply, false], ['see', `Left in ${file.path}, not in /nope.zip.`, true]])
  // Once it is written down, it no longer waits.
  const timestamp = new Date().toISOString()
  for (const text of ['--now', `Attached files:\n- ${file.path}`]) fs.appendFileSync(path.join(dir, inOrca + '.jsonl'), '\n' + JSON.stringify({ ...user(text, { cwd: home }), timestamp }))
  assert.deepEqual((await waiting())[1], [])
  // A new topic opens there too, in the workspace used last.
  assert.deepEqual(await call('/api/send', { parts: [{ topic: 'new', cwd: home, text: '--new', model: 'haiku', effort: 'low' }] }), { code: 200, ids: [], opened: ['New'] })
  assert.equal(orcaLog().join(' '), 'agent launch --agent claude --surface chat --worktree id:new --model haiku --effort low --prompt=--new --json')
  // An automation goes to that same workspace, and Orca's reason is shown if it says no.
  const automation = { name: '--Good', prompt: 'go', cwd: home, every: 'daily', time: '08:00', model: 'haiku' }
  assert.equal((await call('/api/automation', automation)).code, 200)
  assert.equal(orcaLog().join('|'), 'automations|create|--name=--Good|--prompt=go|--provider=claude|--workspace=id:new|--workspace-mode=existing|--trigger=daily|--time=08:00|--extra-agent-args=--model haiku|--json')
  assert.equal((await call('/api/automation', { ...automation, name: 'Bad' })).error, 'Not today')
  assert.equal((await call('/api/automation', { ...automation, cwd: '/etc' })).error, 'unknown_project')
  assert.equal((await call('/api/automation', { ...automation, prompt: ' ' })).error, 'incomplete')
  // A letter cut between two chunks arrives whole.
  const accented = Buffer.from(JSON.stringify({ ...automation, name: 'ñ' }))
  const middle = accented.indexOf('ñ') + 1
  await raw('POST', '/api/automation', {}, accented.subarray(0, middle), accented.subarray(middle))
  assert.ok(orcaLog().includes('--name=ñ'))
  // Also from a folder inside it, and the conversation it goes on with is left as done.
  const inner = path.join(home, 'inner')
  fs.mkdirSync(inner)
  const innerDir = path.join(home, '.claude/projects', inner.replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(innerDir)
  const old = '44444444-4444-4444-8444-444444444444'
  fs.writeFileSync(path.join(innerDir, old + '.jsonl'), [user('hi', { cwd: inner }), said('Done.', 'end_turn', { cwd: inner })].map((l) => JSON.stringify(l)).join('\n'))
  await call('/api/mark', { id: old, done: false })
  await call('/api/send', { parts: [{ topic: 'new', cwd: inner, text: 'more', from: old }] })
  assert.ok(orcaLog().includes(`--prompt=more\n\nFolder: ${inner}`) && orcaLog().includes('id:new'))
  assert.equal((await call('/api/topics')).topics.find((x) => x.id === old).status, 'done')
  // A transcript too long to read whole is still known by how it started.
  const long = '55555555-5555-4555-8555-555555555555'
  fs.writeFileSync(path.join(innerDir, long + '.jsonl'), [user('Long run', { cwd: inner }), said('x'.repeat(2 ** 21), 'end_turn', { cwd: inner }), user('go on', { cwd: inner }), said('Done.', 'end_turn', { cwd: inner })].map((l) => JSON.stringify(l)).join('\n'))
  const run = (await call('/api/topics')).topics.find((x) => x.id === long)
  assert.deepEqual([run.source, run.automation, run.title], ['automation', 'Nightly', 'Long run'])
})

test('a message left in Orca stops waiting once the conversation shows it', () => {
  const sent = { text: 'do  it\n\nAttached files:\n- /tmp/a.png', at: 5000 }
  const user = (text, at) => ({ mark: 'user', text, at })
  assert.equal(arrived(sent, [user('do it', 6000)]), true)
  assert.equal(arrived(sent, [user('do it', 1000)]), false) // the same words, but from before
  assert.equal(arrived(sent, [user('something else', 6000), { mark: 'result', text: 'do it', at: 7000 }]), false)
})
