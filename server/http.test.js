// Run with: npm test
// Each person's files, through the API: requests come from other computers on the
// network (not the display computer itself, which is admin).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createApi } from './http.js'
import { createUploads } from './uploads.js'
import { createScheduler } from './scheduler.js'

const ALICE = 'a'.repeat(32)
const BOB = 'b'.repeat(32)

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flipdot-api-'))
  t.after(() => {
    scheduler.close()
    fs.rmSync(folder, { recursive: true, force: true })
  })
  const scheduler = createScheduler({
    queue: { sketchSeconds: null, videoMaxSeconds: null },
    getIdle: () => ({ id: 'idle', idle: true, kind: 'sketch', label: 'Idle', playedMs: 0 }),
    startSource: () => ({ frame: () => undefined, stop() {} }),
  })
  scheduler.start()
  const uploads = createUploads({ folder, keepBytes: 1e6, keepFiles: 50, isPlaying: (id) => scheduler.current?.uploadId === id })
  const handle = createApi({
    config: { uploads: { maxVideoMB: 1, maxSketchKB: 1 } },
    paths: { uploads: folder },
    library: { items: [], get: () => undefined, fileFor: () => undefined },
    uploads,
    scheduler,
    probeVideo: async () => ({ duration: 2 }),
    checkPassword: () => false,
    getState: () => ({}),
    makeItem: (fields) => ({ playedMs: 0, ...fields }),
    onSettings: () => {},
    setOptions: () => {},
    // The page with this id has control of the display.
    hasControl: (id) => id === 'control',
    log: () => {},
  })

  // A request from another computer: `user` is its browser's key (or none).
  async function request(method, url, { user, ip = '10.0.0.7', body, file, control = false } = {}) {
    const data = file ?? (body === undefined ? '' : JSON.stringify(body))
    const req = Readable.from(data ? [Buffer.from(data)] : [])
    Object.assign(req, {
      method, url, complete: true,
      socket: { remoteAddress: `::ffff:${ip}` },
      headers: {
        'content-type': file ? 'application/octet-stream' : 'application/json',
        ...(user ? { cookie: `theme=dark; flipdot-user=${user}` } : {}),
        ...(control ? { 'x-flipdot-client': 'control' } : {}),
      },
    })
    const res = await new Promise((resolve) => {
      const response = {
        headersSent: false,
        writeHead(status) { this.status = status; this.headersSent = true },
        end(text) { resolve({ status: this.status, body: text && text[0] === '{' ? JSON.parse(text) : text }) },
        on() {}, once() {}, emit() {}, write() { return true }, destroy() { resolve({ status: 'destroyed' }) },
      }
      void handle(req, response)
    })
    return res
  }
  const send = async (name, user, ip) => (await request('POST', `/api/upload?filename=${name}`, { user, ip, file: name })).body.id
  const names = (user) => uploads.listFor(user).map((item) => item.label)
  return { request, send, names, uploads, scheduler }
}

test('files are sent without control and kept for their sender only', async (t) => {
  const { request, send, names, uploads } = setup(t)
  const a1 = await send('one.mp4', ALICE)
  await send('two.mp4', ALICE)
  await send('mine.mp4', BOB)
  assert.deepEqual(names(ALICE), ['one.mp4', 'two.mp4'])
  assert.deepEqual(names(BOB), ['mine.mp4'])

  // Bob cannot play, remove or download Alice's file, even with control.
  const play = await request('POST', '/api/play', { user: BOB, body: { uploadId: a1 }, control: true })
  assert.equal(play.status, 404)
  assert.equal((await request('POST', '/api/uploads/remove', { user: BOB, body: { id: a1 } })).status, 404)
  const url = uploads.get(a1).url
  assert.equal((await request('GET', url, { user: BOB })).status, 404)
  assert.equal(names(ALICE).length, 2)

  // Alice can, from another address too (her IP changed): the key is what counts.
  assert.equal((await request('POST', '/api/play', { user: ALICE, ip: '10.0.0.99', body: { uploadId: a1 }, control: true })).status, 200)
})

test('without the cookie, the IP address stands in', async (t) => {
  const { send, names } = setup(t)
  await send('old.mp4', undefined, '10.0.0.3')
  assert.deepEqual(names('ip:10.0.0.3'), ['old.mp4'])
  assert.deepEqual(names(ALICE), [])
})

test('your files can be put in another order', async (t) => {
  const { request, send, names } = setup(t)
  const ids = [await send('1.mp4', ALICE), await send('2.mp4', ALICE), await send('3.mp4', ALICE)]
  const answer = await request('POST', '/api/uploads/order', { user: ALICE, body: { ids: [ids[2], ids[0], ids[1]] } })
  assert.equal(answer.status, 200)
  assert.deepEqual(names(ALICE), ['3.mp4', '1.mp4', '2.mp4'])
  assert.equal((await request('POST', '/api/uploads/order', { user: ALICE, body: { ids: 'nope' } })).status, 400)
})

test('removing the file on the display plays your next one; the last one goes back to idle', async (t) => {
  const { request, send, names, scheduler } = setup(t)
  const [a, b] = [await send('a.mp4', ALICE), await send('b.mp4', ALICE)]
  await request('POST', '/api/play', { user: ALICE, body: { uploadId: b }, control: true })
  assert.equal(scheduler.current.uploadId, b)

  // It plays on the display: control is needed to remove it.
  assert.equal((await request('POST', '/api/uploads/remove', { user: ALICE, body: { id: b } })).status, 403)
  assert.equal((await request('POST', '/api/uploads/remove', { user: ALICE, body: { id: b }, control: true })).status, 200)
  assert.equal(scheduler.current.uploadId, a, 'after the last one: the first')
  assert.deepEqual(names(ALICE), ['a.mp4'])

  assert.equal((await request('POST', '/api/uploads/remove', { user: ALICE, body: { id: a }, control: true })).status, 200)
  assert.equal(scheduler.current.idle, true)
  assert.deepEqual(names(ALICE), [])
})

test('sketches are kept, ordered, played and removed like videos', async (t) => {
  const { request, names, uploads, scheduler } = setup(t)
  const sketch = (name, code) => request('POST', `/api/upload?filename=${name}`, { user: ALICE, file: code })
  const clip = (await request('POST', '/api/upload?filename=clip.mp4', { user: ALICE, file: 'clip' })).body.id
  const dots = (await sketch('dots.js', 'function draw() { background(0) }')).body.id
  assert.equal((await sketch('broken.js', 'function draw( {')).status, 400, 'a sketch with an error is not kept')
  assert.deepEqual(names(ALICE), ['clip.mp4', 'dots.js'])
  assert.deepEqual(uploads.listFor(ALICE).map((item) => item.type), ['video', 'sketch'])
  assert.deepEqual(names(BOB), [])
  assert.equal((await request('GET', uploads.get(dots).url, { user: BOB })).status, 404, 'nobody else can load it')

  await request('POST', '/api/uploads/order', { user: ALICE, body: { ids: [dots, clip] } })
  assert.deepEqual(names(ALICE), ['dots.js', 'clip.mp4'])
  await request('POST', '/api/play', { user: ALICE, body: { uploadId: dots }, control: true })
  assert.equal(scheduler.current.kind, 'sketch')
  await request('POST', '/api/uploads/remove', { user: ALICE, body: { id: dots }, control: true })
  assert.equal(scheduler.current.uploadId, clip, 'the next one plays, a video after a sketch')
  assert.deepEqual(names(ALICE), ['clip.mp4'])
})
