// A place with a network of its own, for hook-network.test.ts:
//   unshare -rmn node net-place.cjs <silent-dns|no-route|slow-server|refused> <resolv.conf> <program> <args…>
// Only loopback exists here. The name server (127.0.0.1:53) takes every question:
//   silent-dns   and never answers
//   others       and answers with an address
// <resolv.conf> takes the place of /etc/resolv.conf, in this mount namespace only.
// Runs the program with this one's stdin, and ends with its exit code.
const { spawn, execFileSync } = require('node:child_process')
const dgram = require('node:dgram')
const fs = require('node:fs')
const net = require('node:net')

const [mode, resolv, program, ...args] = process.argv.slice(2)
// An address that packets are sent to and nothing comes back from: a route into a device that drops them.
const NOWHERE = [192, 0, 2, 1]

execFileSync('ip', ['link', 'set', 'lo', 'up'])
if (mode === 'no-route') {
  execFileSync('ip', ['link', 'add', 'dead0', 'type', 'dummy'])
  execFileSync('ip', ['addr', 'add', '198.51.100.1/24', 'dev', 'dead0'])
  execFileSync('ip', ['link', 'set', 'dead0', 'up'])
  execFileSync('ip', ['route', 'add', 'default', 'dev', 'dead0'])
}
fs.writeFileSync(resolv, 'nameserver 127.0.0.1\n')
execFileSync('mount', ['--bind', resolv, '/etc/resolv.conf'])

const dns = dgram.createSocket('udp4')
dns.on('message', (q, from) => {
  if (mode === 'silent-dns') return
  // The question back, with one A record for it; none for other types.
  const end = q.indexOf(0, 12) + 5
  const isA = q.readUInt16BE(end - 4) === 1
  const head = Buffer.from(q.subarray(0, end))
  head.writeUInt16BE(0x8180, 2)
  head.writeUInt16BE(isA ? 1 : 0, 6)
  head.writeUInt16BE(0, 8)
  head.writeUInt16BE(0, 10)
  const address = mode === 'no-route' ? NOWHERE : [127, 0, 0, 1]
  dns.send(isA ? Buffer.concat([head, Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...address])]) : head, from.port, from.address)
})
dns.bind(53, '127.0.0.1', () => {
  // Takes the connection and never says a word.
  const slow = net.createServer(() => {})
  const start = () => {
    const child = spawn(program, args, { stdio: 'inherit' })
    child.on('close', (code, signal) => process.exit(signal ? 128 : code))
  }
  if (mode === 'slow-server') slow.listen(443, '127.0.0.1', start)
  else start()
})
