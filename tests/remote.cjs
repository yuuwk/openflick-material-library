// Test transport for Web and Worker. No internet connection or authorization headers.
const { readFileSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { Readable, PassThrough } = require('node:stream')
const { EventEmitter } = require('node:events')
const childProcess = require('node:child_process')
const dns = require('node:dns/promises')
const undici = require('undici')
const originalSpawn = childProcess.spawn
function childDouble() {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = () => {
    child.killed = true
    return true
  }
  return child
}
childProcess.spawn = function (command, args, options) {
  if (command === 'yt-dlp') {
    const child = childDouble()
    if (args.includes('--dump-single-json')) {
      setImmediate(() => {
        child.stdout.end(
          JSON.stringify(
            String(args.at(-1)).includes('bilibili')
              ? { title: 'B站街道实拍', formats: [{ vcodec: 'h264' }] }
              : { title: '普通网页', formats: [{ vcodec: 'none' }] },
          ),
        )
        child.stderr.end()
        child.emit('close', 0)
      })
      return child
    }
    const template = args[args.indexOf('-o') + 1]
    const output = join(dirname(template), 'source.mp4')
    writeFileSync(output, readFileSync('runtime/fixtures/platform.mp4'))
    setImmediate(() => {
      child.stdout.end(output + '\n')
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  return originalSpawn.apply(this, arguments)
}
const resolve = dns.lookup
function body(data) {
  const stream = Readable.from([data])
  stream.dump = async () => undefined
  return stream
}
dns.lookup = async (name, ...options) =>
  name === 'example.org' ? { address: '8.8.8.8', family: 4 } : resolve(name, ...options)
undici.request = async (url) => {
  if (url.hostname !== 'example.org') throw new Error('Unexpected external call during local tests')
  if (url.pathname === '/scene.jpg')
    return {
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      body: body(readFileSync('runtime/fixtures/参考.png')),
    }
  if (url.pathname === '/history')
    return {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: body('<html><head><meta property="og:video" content="/embedded.mp4"></head></html>'),
    }
  if (url.pathname === '/library')
    return {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: body('<html><body>普通文章，没有视频</body></html>'),
    }
  if (url.pathname === '/embedded.mp4' || /^\/domestic-\d+\.mp4$/.test(url.pathname))
    return {
      statusCode: 200,
      headers: { 'content-type': 'video/mp4' },
      body: body(readFileSync('runtime/fixtures/clip.mp4')),
    }
  if (url.pathname === '/video.mp4')
    return {
      statusCode: 200,
      headers: { 'content-type': 'video/mp4' },
      body: body(readFileSync('runtime/fixtures/clip.mp4')),
    }
  if (url.pathname === '/open-video.mp4')
    return {
      statusCode: 200,
      headers: { 'content-type': 'video/mp4' },
      body: body(readFileSync('runtime/fixtures/commons.mp4')),
    }
  throw new Error('Unexpected download')
}
