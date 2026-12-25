'use strict'
// The files that go with a message: keeping them, reading them and drawing a preview.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const readline = require('node:readline')
const { execFile } = require('node:child_process')

const MAX = 50 * 2 ** 20

/** Keeps a copy with its own name, in a folder of its own, for Claude to open by its path. */
async function save(dir, name, stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > MAX) throw new Error('file_too_large')
    chunks.push(chunk)
  }
  // The name ends up in a message and on disk: no folders, no line breaks, no hidden files.
  const safe = String(name || '').replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(-80).replace(/^\.+/, '') || 'file'
  const folder = path.join(dir, crypto.randomUUID())
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = path.join(folder, safe)
  fs.writeFileSync(file, Buffer.concat(chunks), { mode: 0o600 })
  return { name: safe, path: file }
}

function read(file) {
  const stat = path.isAbsolute(file) && fs.statSync(file, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) return null
  if (stat.size > MAX) throw new Error('file_too_large')
  return fs.readFileSync(file)
}

/** An image pasted in a conversation, which lives inside its transcript. */
async function pasted(transcript, uuid, n) {
  if (!transcript || !uuid) return null
  const lines = readline.createInterface({ input: fs.createReadStream(transcript), crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line.includes(`"uuid":"${uuid}"`)) continue
    const d = JSON.parse(line)
    const { source } = (d.message?.content || d.attachment?.prompt)?.[n] || {}
    return source?.type === 'base64' ? Buffer.from(source.data, 'base64') : null
  }
  return null
}

/** The first page of an Office file and many others, drawn by macOS. Null when it cannot. */
async function preview(file) {
  if (process.platform !== 'darwin' || !read(file)) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crupier-preview-'))
  try {
    await new Promise((resolve) => execFile('/usr/bin/qlmanage', ['-t', '-s', '1600', '-o', dir, file], { timeout: 20000 }, resolve))
    const [png] = fs.readdirSync(dir)
    return png ? fs.readFileSync(path.join(dir, png)) : null
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

module.exports = { save, read, pasted, preview }
