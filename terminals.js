'use strict'
// Real shells for the terminal panels. They outlive a page reload, not the server.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

let pty = null
try {
  pty = require('node-pty')
  // The npm package ships this helper without its execute permission, and every spawn fails.
  const prebuilds = path.join(path.dirname(require.resolve('node-pty/package.json')), 'prebuilds')
  const helper = path.join(prebuilds, `${process.platform}-${process.arch}`, 'spawn-helper')
  if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
} catch {} // optional: without it only this panel is missing

// Browsers allow six connections per site, and each open terminal holds one.
const MAX = 4
const KEEP = 200000
const terminals = new Map() // id -> { shell, buffer, readers }

function open({ cwd = os.homedir(), command, env }) {
  if (!pty) throw new Error('no_terminal')
  if (terminals.size >= MAX) throw new Error('too_many_terminals')
  const id = crypto.randomUUID()
  const shell = pty.spawn(process.env.SHELL || '/bin/sh', ['-l'], { name: 'xterm-256color', cwd, env, cols: 100, rows: 20 })
  const terminal = { shell, buffer: '', readers: new Set() }
  terminals.set(id, terminal)
  shell.onData((data) => {
    terminal.buffer = (terminal.buffer + data).slice(-KEEP)
    for (const res of terminal.readers) res.write(data)
  })
  shell.onExit(() => {
    terminals.delete(id)
    for (const res of terminal.readers) res.end()
  })
  if (command) shell.write(command + '\r')
  return id
}

function attach(id, res) {
  const terminal = terminals.get(id)
  res.write(terminal.buffer)
  terminal.readers.add(res)
  res.on('close', () => terminal.readers.delete(res))
}

const size = (n, max) => Math.min(Math.max(Math.trunc(n) || 1, 1), max)

module.exports = {
  available: !!pty,
  has: (id) => terminals.has(id),
  open,
  attach,
  write: (id, data) => terminals.get(id)?.shell.write(String(data)),
  resize: (id, cols, rows) => terminals.get(id)?.shell.resize(size(cols, 500), size(rows, 300)),
  close: (id) => terminals.get(id)?.shell.kill()
}
