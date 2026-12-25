'use strict'
// Pure logic: transcript lines in, messages and status out. No I/O, no AI.

const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')

/** The last question in the closing lines of a reply, or null. */
function closingQuestion(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4)
  return lines.reverse().find((l) => /\?["'”»)*_`]*$/.test(l)) || null
}

const plain = (md) =>
  md
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[\s>#|-]+/gm, '')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** How Crupier tells Claude about the files that go with a message. */
const withFiles = (text, files) => [text, files.length && `Attached files:\n${files.map((f) => `- ${f}`).join('\n')}`].filter(Boolean).join('\n\n')

/** The paths an answer names as code or as a link: `/a/b.zip`, `~/b.zip` or [b](/a/b.zip:12). They may not exist. */
const pathsIn = (text) => [...new Set([...text.matchAll(/`(~?\/[^`\n]+)`|\]\(<?(~?\/[^)>\n]+)>?\)/g)].map((m) => (m[1] || m[2]).replace(/(:\d+)+$/, '')))]

/** A message as the person sees it: the words, and apart the files that go with it. */
function written(text, content, uuid) {
  const files = []
  const blocks = Array.isArray(content) ? content : []
  // The image itself can weigh megabytes, so only say where it is.
  blocks.forEach((b, n) => b.type === 'image' && b.source?.type === 'base64' && files.push({ name: `image-${n + 1}.${b.source.media_type.split('/')[1]}`, uuid, n }))
  if (files.length) text = text.replace(/^(\s*\[Image #\d+\])+|(\[Image #\d+\]\s*)+$/g, '')
  text = text.replace(/(?:^|\n\n)Attached files:((?:\n- \/.+)+)/g, (_, list) => {
    for (const line of list.trim().split('\n')) files.push({ name: line.split('/').pop(), path: line.slice(2) })
    return ''
  })
  return { text: text.trim(), files }
}

/**
 * Marks: `user`, `result` (how a turn ended), `question`, `error`, and `step`
 * (what the agent said on the way, which the UI folds).
 */
function parseTranscript(raw) {
  const messages = []
  const cwds = new Set()
  let title = null
  let customTitle = null
  let model = null
  let updatedAt = 0
  let open = false // the last turn has not ended
  let asking = false // a question tool is still unanswered
  let turnStart = 0

  const closeTurn = () => {
    const last = messages.slice(turnStart).filter((m) => m.mark === 'step').pop()
    if (last) {
      last.mark = 'result'
      const question = closingQuestion(last.text)
      if (question) Object.assign(last, { mark: 'question', question })
    }
  }

  for (const line of raw.split('\n')) {
    let d
    try {
      d = JSON.parse(line)
    } catch {
      continue // cut first line of a tail read, or a line still being written
    }
    if (d.cwd) cwds.add(d.cwd)
    if (d.type === 'ai-title') title = d.aiTitle
    if (d.type === 'custom-title') customTitle = d.customTitle
    if (d.isSidechain) continue
    const at = Date.parse(d.timestamp) || 0
    // A message that reached Claude in the middle of a turn. It is part of that turn.
    const steer = d.type === 'attachment' && d.attachment?.type === 'queued_command' && d.attachment
    if (steer && steer.commandMode === 'prompt' && !steer.isMeta && (steer.origin?.kind ?? 'human') === 'human') {
      const { text, files } = written(textOf(steer.prompt), steer.prompt, d.uuid)
      if (text || files.length) messages.push({ mark: 'user', text, files, at })
      updatedAt = at
    }
    if ((d.type !== 'user' && d.type !== 'assistant') || !d.message) continue

    const content = d.message?.content
    if (d.type === 'user') {
      if (Array.isArray(content) && content.some((b) => b.type === 'tool_result')) {
        open = true
        asking = false
        updatedAt = at
        continue
      }
      if (d.isMeta || d.isCompactSummary) continue
      let text = textOf(content)
      if (text.startsWith('[Request interrupted')) {
        open = asking = false
        updatedAt = at
        continue
      }
      const automatic = d.origin && d.origin.kind !== 'human'
      text = text
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
        .replace(/<\/?pasted_content[^>]*>/g, '')
        .trim()
      // Local commands (/model, !ls) are written as user lines but start no turn.
      if (/^<(command-|local-command|bash-)/.test(text)) continue
      if (!open) closeTurn()
      turnStart = messages.length
      const { text: words, files } = written(text, content, d.uuid)
      if ((words || files.length) && !automatic) messages.push({ mark: 'user', text: words, files, at })
      open = true
      asking = false
      updatedAt = at
      continue
    }

    updatedAt = at
    if (d.message.model?.startsWith('claude-')) model = d.message.model
    const text = textOf(content).trim()
    if (text) messages.push({ mark: d.isApiErrorMessage ? 'error' : 'step', text, at })
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type !== 'tool_use' || !ASKING_TOOLS.has(b.name)) continue
      asking = true
      const question = (b.input?.questions || []).map((q) => q.question).join('\n') || b.input?.plan || b.name
      messages.push({ mark: 'question', text: question, question, at })
    }
    // Lines of one reply share a stop_reason; null means it is still streaming.
    open = !d.isApiErrorMessage && (!d.message.stop_reason || d.message.stop_reason === 'tool_use')
  }
  if (!open) closeTurn()
  return { messages, cwds: [...cwds], title: customTitle || title, model, updatedAt, open, asking }
}

/**
 * needs | working | review | done, with the reason a person is needed.
 * `live` is the session's row in `claude agents --json`; `run` is Crupier's own process.
 */
function statusOf({ topic, live, run, saved = {}, since = 0, now = Date.now() }) {
  if (run?.active) return { status: 'working' }
  if (live?.status === 'busy') return { status: 'working' }
  if (live?.status && live.status !== 'idle') return { status: 'needs', reason: 'permission' }
  const updatedAt = Math.max(topic.updatedAt, run?.endedAt || 0)
  if (updatedAt <= (saved.doneAt ?? since)) return { status: 'done' }
  if (run?.error) return { status: 'needs', reason: 'error' }
  if (run?.denied?.length) return { status: 'needs', reason: 'denied' }
  if (topic.asking) return { status: 'needs', reason: 'question' }
  if (topic.open) {
    // A session can be a few seconds old before it shows up as live.
    return now - updatedAt < 15000 ? { status: 'working' } : { status: 'needs', reason: 'cut' }
  }
  const last = topic.messages.at(-1)
  if (last?.mark === 'error' || last?.mark === 'question') return { status: 'needs', reason: last.mark }
  return { status: saved.muted ? 'done' : 'review' }
}

/**
 * Which Orca chat shows each conversation: Map of session id -> Orca id. Orca does not say, so compare
 * the last reply. While a chat writes, its process names it instead (`started`: session id -> Orca id).
 * Anything that is not a single match is left out: a message must never reach the wrong chat.
 */
function pairChats(topics, chats, started = new Map()) {
  const flat = (text) => text.replace(/\s+/g, ' ').trim()
  const lasts = topics.map(({ id, messages }) => [id, flat(messages.findLast((m) => m.mark !== 'user')?.text || '')])
  const out = new Map()
  for (const { orcaSessionId, lastAssistantMessage } of chats) {
    const last = flat(lastAssistantMessage || '')
    let ids = last.length < 20 ? [] : lasts.filter(([, text]) => text.startsWith(last)).map(([id]) => id)
    if (ids.length !== 1) ids = [...started].filter(([, orca]) => orca === orcaSessionId).map(([id]) => id)
    if (ids.length === 1) out.set(ids[0], out.has(ids[0]) ? null : orcaSessionId)
  }
  for (const [id, orca] of out) if (!orca) out.delete(id)
  return out
}

/** Whether a message left in Orca ({ text, at }) is already written in the conversation. */
function arrived(sent, messages) {
  const flat = (text) => text.replace(/\s+/g, ' ').trim()
  const text = flat(written(sent.text).text)
  return messages.some((m) => m.mark === 'user' && m.at >= sent.at - 1000 && flat(m.text).includes(text))
}

module.exports = { arrived, parseTranscript, statusOf, plain, pairChats, withFiles, written, pathsIn }
