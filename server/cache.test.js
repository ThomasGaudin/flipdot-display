// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createVideoCache } from './sources/cache.js'
import { createUploads } from './uploads.js'

// Videos of 2 × 1 dots: 2 bytes per frame, 25 frames per second.
function setup(t, maxBytes = 1e6) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flipdot-test-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const jobs = []
  const start = (_program, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { this.killed = true } })
    jobs.push({
      child,
      name: path.basename(args[args.indexOf('-i') + 1]),
      send: (...bytes) => child.stdout.emit('data', Buffer.from(bytes)),
      end: (code = 0) => child.emit('close', code),
    })
    return child
  }
  const cache = createVideoCache({ ffmpeg: 'ffmpeg', maxBytes, start })
  const video = (name, fields = {}) => {
    const file = path.join(folder, name)
    if (!fs.existsSync(file)) fs.writeFileSync(file, name)
    return { file, label: name, width: 2, height: 1, duration: 1, ...fields }
  }
  return { cache, jobs, video, folder }
}
const show = (source, count) => Array.from({ length: count }, () => source.frame()?.join('') ?? '-')

test('a video plays while it is converted, then loops from memory without decoding again', (t) => {
  const { cache, jobs, video } = setup(t)
  const source = cache.open(video('a'), {})
  assert.deepEqual(show(source, 1), ['-'])
  // Chunks do not stop at the end of a frame.
  jobs[0].send(255, 0, 0)
  assert.deepEqual(show(source, 2), ['10', '-'])
  jobs[0].send(255)
  jobs[0].end()
  assert.deepEqual(show(source, 4), ['01', '10', '01', '10'])
  source.stop()
  assert.equal(source.frame(), undefined)
  assert.deepEqual(show(cache.open(video('a'), {}), 2), ['10', '01'])
  assert.equal(jobs.length, 1)
})

test('the threshold applies to frames already converted', (t) => {
  const { cache, jobs, video } = setup(t)
  let level = 128
  const source = cache.open(video('a'), { getThreshold: () => level })
  jobs[0].send(100, 200)
  jobs[0].end()
  assert.deepEqual(show(source, 1), ['01'])
  level = 50
  assert.deepEqual(show(source, 1), ['11'])
})

test('videos are made ready one by one; the one that plays does not wait', (t) => {
  const { cache, jobs, video } = setup(t)
  cache.prepare([video('a'), video('b'), video('c')])
  assert.deepEqual(jobs.map((job) => job.name), ['a'])
  cache.open(video('c'), {})
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'c'])
  for (const job of [...jobs]) { job.send(1, 2); job.end() }
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'c', 'b'])
})

test('each format is converted; those of the other format are abandoned', (t) => {
  const { cache, jobs, video } = setup(t)
  cache.prepare([video('a')])
  cache.prepare([video('a', { width: 3 })])
  assert.equal(jobs[0].child.killed, true)
  assert.equal(jobs.length, 2)
})

// Room for two videos of 1 second (26 frames of 2 bytes expected each).
const fill = (job) => { job.send(...new Array(52).fill(255)); job.end() }
// Converts the first `count` videos; each one starts when the one before is done.
const fillFirst = (jobs, count) => { for (let i = 0; i < count; i++) fill(jobs[i]) }

test('memory is limited: what plays goes first, then the videos wanted most', (t) => {
  const { cache, jobs, video } = setup(t, 110)
  cache.prepare([video('a'), video('b'), video('c')])
  fillFirst(jobs, 2)
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'b'], 'c does not push out the others')
  cache.open(video('c'), {})
  assert.equal(cache.has(video('a')), true, 'a is wanted most')
  assert.equal(cache.has(video('b')), false, 'b is wanted least')
  assert.equal(cache.open(video('long', { duration: 60 }), {}), undefined, 'too long to keep: decoded as it plays')
})

test('videos not wanted any more go first, the one used longest ago first', (t) => {
  const { cache, jobs, video } = setup(t, 110)
  cache.prepare([video('a'), video('b')])
  fillFirst(jobs, 2)
  cache.open(video('a'), {}).stop()
  cache.prepare([])
  cache.open(video('c'), {})
  assert.equal(cache.has(video('a')), true)
  assert.equal(cache.has(video('b')), false)
})

test('the videos of somebody who comes back are made ready before the others', (t) => {
  const { cache, jobs, video } = setup(t, 110)
  cache.prepare([video('a'), video('b'), video('c')])
  fillFirst(jobs, 2)
  assert.equal(cache.has(video('c')), false, 'no room for c')
  // The person who sent c opens their page: c is now wanted most.
  cache.prepare([video('c'), video('a'), video('b')])
  assert.equal(cache.has(video('b')), false, 'b, wanted least, makes room')
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'b', 'c'])
  fill(jobs[2])
  assert.equal(cache.has(video('c')), true)
  assert.equal(cache.has(video('a')), true)
  assert.equal(jobs.length, 3, 'b waits for room: nothing is converted again and again')
})

test('a video that resumes further than what is converted is decoded as it plays', (t) => {
  const { cache, jobs, video } = setup(t)
  assert.equal(cache.open(video('a', { duration: 60 }), { startSeconds: 30 }), undefined)
  assert.equal(jobs.length, 1, 'and is converted meanwhile')
})

test('a video that cannot be converted is reported once', (t) => {
  const { cache, jobs, video } = setup(t)
  const errors = []
  cache.prepare([video('a')])
  cache.open(video('a'), { onError: (error) => errors.push(error.message) })
  jobs[0].child.stderr.emit('data', 'bad file')
  jobs[0].end(1)
  assert.deepEqual(errors, ['bad file'])
  cache.prepare([video('a')])
  assert.equal(jobs.length, 1)
})

// Uploads in a folder that stays between two starts of the server.
function setupUploads(t, options = {}) {
  const { folder } = setup(t)
  const kept = path.join(folder, 'uploads')
  const open = (more = {}) => createUploads({ folder: kept, keepFiles: 10, keepBytes: 1000, ...options, ...more })
  const add = (uploads, id, user = 'u1', bytes = 1, kind = 'video') => {
    const file = path.join(kept, `${id.padStart(16, '0')}.mp4`)
    fs.writeFileSync(file, id)
    return uploads.add({ id: id.padStart(16, '0'), kind, label: id, file, user, owner: '10.0.0.1', bytes, duration: 2 })
  }
  const ids = (list) => list.map((item) => item.label)
  return { kept, open, add, ids }
}

test('files are kept until there are too many, except the one that plays', (t) => {
  const { kept, open, add, ids } = setupUploads(t, { keepFiles: 2, isPlaying: (id) => id === 'a'.padStart(16, '0') })
  const uploads = open()
  add(uploads, 'a'); add(uploads, 'b'); add(uploads, 'c', 'u2')
  assert.deepEqual(ids(uploads.all), ['a', 'c'])
  assert.deepEqual(fs.readdirSync(kept).filter((name) => name !== 'index.json').map((name) => name.slice(-5)).sort(), ['a.mp4', 'c.mp4'])
  assert.deepEqual(uploads.listFor('u1').map((item) => item.label), ['a'], 'each person sees only their own files')
  add(uploads, 'd', 'u1', 1000)
  assert.deepEqual(ids(uploads.all), ['a', 'd'])
})

test('files stay after a restart, for the same person only, in their order', (t) => {
  const { kept, open, add, ids } = setupUploads(t)
  const first = open()
  add(first, 'a'); add(first, 'b', 'u2'); add(first, 'c'); add(first, 'd')
  first.reorder('u1', ['d'.padStart(16, '0'), 'a'.padStart(16, '0')])
  assert.deepEqual(ids(first.of('u1')), ['d', 'a', 'c'], 'left out: after the others')
  // An unfinished upload, and a file the list does not know: both removed at the start.
  fs.writeFileSync(path.join(kept, `${'e'.padStart(16, '0')}.mp4.part`), 'e')
  fs.writeFileSync(path.join(kept, `${'f'.padStart(16, '0')}.mp4`), 'f')

  const again = open()
  assert.deepEqual(ids(again.of('u1')), ['d', 'a', 'c'])
  assert.deepEqual(ids(again.of('u2')), ['b'])
  assert.deepEqual(ids(again.all), ['d', 'b', 'a', 'c'], 'the others keep their place')
  assert.equal(again.get('c'.padStart(16, '0')).duration, 2)
  assert.deepEqual(fs.readdirSync(kept).length, 5, '4 files and the list')
})

test('removing a file: gone from the disk and from the list; the next one follows it', (t) => {
  const { kept, open, add, ids } = setupUploads(t)
  const changes = []
  const uploads = open({ onChange: (item) => changes.push(item.label) })
  const a = add(uploads, 'a'); const b = add(uploads, 'b'); const c = add(uploads, 'c'); add(uploads, 'e', 'u2')
  assert.equal(uploads.after(a), b)
  assert.equal(uploads.after(c), a, 'after the last: the first')
  uploads.remove(b)
  assert.deepEqual(ids(uploads.of('u1')), ['a', 'c'])
  assert.equal(fs.existsSync(b.file), false)
  assert.deepEqual(changes, ['a', 'b', 'c', 'e', 'b'])
  assert.equal(uploads.reorder('u1', [c.id, a.id, 'e'.padStart(16, '0')]), true, 'files of others are ignored')
  assert.deepEqual(ids(uploads.all), ['c', 'a', 'e'])
  assert.equal(uploads.reorder('u1', [c.id]), false, 'nothing moved')
  uploads.remove(a)
  uploads.remove(c)
  assert.equal(uploads.after(uploads.get('e'.padStart(16, '0'))), undefined, 'alone: no next one')
  assert.deepEqual(ids(open().all), ['e'])
  assert.deepEqual(fs.readdirSync(kept).sort(), [`${'e'.padStart(16, '0')}.mp4`, 'index.json'])
})

test('sketches stay after a restart too', (t) => {
  const { kept, open } = setupUploads(t)
  const id = '5'.padStart(16, '0')
  const file = path.join(kept, `${id}.js`)
  open().add({ id, kind: 'sketch', label: 'dots.js', file, user: 'u1', owner: '10.0.0.1', bytes: 18 })
  fs.writeFileSync(file, 'function draw() {}')
  const again = open()
  assert.deepEqual(again.listFor('u1').map(({ type, label, url }) => ({ type, label, url })),
    [{ type: 'sketch', label: 'dots.js', url: `/media/upload/${id}.js` }])
  assert.ok(Number.isNaN(again.get(id).duration), 'a sketch has no length')
})
