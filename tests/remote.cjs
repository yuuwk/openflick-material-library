// Worker-only test transport. No internet connection or authorization headers.
const { readFileSync } = require('node:fs')
const { Readable } = require('node:stream')
const dns = require('node:dns/promises')
const undici = require('undici')
const resolve = dns.lookup
dns.lookup = async (name, ...options) =>
  name === 'example.org' ? { address: '8.8.8.8', family: 4 } : resolve(name, ...options)
undici.request = async (url) => {
  if (url.hostname !== 'example.org') throw new Error('Unexpected external call during local tests')
  if (url.pathname === '/scene.jpg')
    return {
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      body: Readable.from([readFileSync('runtime/fixtures/参考.png')]),
    }
  if (url.pathname === '/video.mp4')
    return {
      statusCode: 200,
      headers: { 'content-type': 'video/mp4' },
      body: Readable.from([readFileSync('runtime/fixtures/clip.mp4')]),
    }
  throw new Error('Unexpected download')
}
