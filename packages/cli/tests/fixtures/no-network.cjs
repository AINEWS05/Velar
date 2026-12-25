// Loaded with NODE_OPTIONS=--require into a command and every node process it
// starts (init-offline.test.ts). Writes down each attempt to use the network
// or to open a browser, and lets none of them through. The command is told it
// runs in a real terminal, where it could ask or open something.
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const dns = require('node:dns')
const dgram = require('node:dgram')
const childProcess = require('node:child_process')

const file = process.env.VELAR_TEST_NET_LOG
const note = (what) => fs.appendFileSync(file, what + '\n')
fs.appendFileSync(file + '.loaded', process.argv.slice(1).join(' ') + '\n')

net.Socket.prototype.connect = function () {
  note('connect')
  process.nextTick(() => this.destroy(new Error('blocked by the test')))
  return this
}
for (const api of [dns, dns.promises]) {
  for (const name of Object.keys(api).filter((k) => /^(?:lookup|resolve)/.test(k) && typeof api[k] === 'function')) {
    api[name] = (...args) => {
      note('dns ' + name)
      const err = new Error('blocked by the test')
      const callback = args[args.length - 1]
      if (typeof callback === 'function') process.nextTick(callback, err)
      else return Promise.reject(err)
    }
  }
}
dgram.Socket.prototype.send = function () {
  note('udp')
}
const { spawn } = childProcess
childProcess.spawn = function (command, ...rest) {
  if (!/^(?:xdg-open|open|start|rundll32(?:\.exe)?)$/i.test(path.basename(String(command)))) return spawn.call(this, command, ...rest)
  note('browser')
  return spawn.call(this, process.execPath, ['-e', ''], { stdio: 'ignore' })
}
for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { value: true, configurable: true })
