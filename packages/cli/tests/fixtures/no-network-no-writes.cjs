// Loaded with `node --require` in front of the CLI: any use of the network, and any write outside the folder
// named in ALLOW_WRITES_IN, is noted on stderr and refused. The tests look for the word.
const fs = require('node:fs')
const net = require('node:net')
const dns = require('node:dns')
const dgram = require('node:dgram')
const path = require('node:path')

const refuse = (what) => {
  process.stderr.write(`FORBIDDEN ${what}\n`)
  process.exitCode = 99
  throw new Error(`forbidden in this test: ${what}`)
}
net.Socket.prototype.connect = () => refuse('network: connect')
dns.lookup = () => refuse('network: dns')
dgram.createSocket = () => refuse('network: udp')
globalThis.fetch = () => refuse('network: fetch')

const allowed = process.env.ALLOW_WRITES_IN
const inside = (p) => allowed && typeof p === 'string' && path.resolve(p).startsWith(path.resolve(allowed) + path.sep)
for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'mkdtempSync', 'renameSync', 'copyFileSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'symlinkSync', 'chmodSync', 'truncateSync', 'utimesSync', 'writeFile', 'appendFile', 'mkdir', 'rename', 'rm', 'unlink', 'createWriteStream']) {
  const real = fs[name]
  fs[name] = (p, ...rest) => (inside(p) ? real(p, ...rest) : refuse(`write: ${name}`))
}
for (const name of Object.keys(fs.promises)) if (/^(?:write|append|mk|rename|copy|rm|unlink|symlink|chmod|truncate|utimes)/.test(name)) fs.promises[name] = () => refuse(`write: promises.${name}`)
const open = fs.openSync
fs.openSync = (p, flags = 'r', ...rest) => (typeof flags === 'string' && flags !== 'r' && !inside(p) ? refuse('write: openSync') : open(p, flags, ...rest))
