// The page. One page at a time can take control of the display.
// - "take control of display" not ticked: nothing you do changes the display. A file
//   you drop or choose plays on your screen only, and the options (flips, invert,
//   threshold, pause) change only that. Without a file of yours, the screen shows
//   the display, live.
// - ticked: the screen shows the display, live. What you drop or choose is sent to it,
//   and the options change it. Ticking it sends your files and the options you were
//   trying. If somebody else ticks it, you lose control.
// You can drop several files (videos and sketches): the first one plays and all are
// sent to the display computer, with or without control. It keeps them for you (for
// this browser), also after a restart, and playing one of them is instant. Nobody else
// sees or plays them. They are listed with the sketches and videos of the project, in
// the order you choose. ◁ ▷ play the one before or after.
import './style.css'
import { DOT_COLUMNS, DOT_ROWS, DISPLAY_OFFLINE, DISPLAY_LAYOUTS, DISPLAY_LAYOUT, setDotGrid } from '../engine/display-config.js'
import { sources as initialLibrary } from '../engine/source-catalog.js'
import { createSketchSource } from '../engine/sketch-source.js'
import { createVideoSource } from '../engine/video-source.js'
import { createFrameSampler, unpackBits } from '../engine/frame-sampler.js'
import { transformFrame } from '../engine/transform.js'
import { createFlipDotSound } from '../engine/flip-dot-sound.js'
import { createLivePreview } from './live-preview.js'
import { createServerLink } from './server-link.js'
import { installDrop, isPlayable } from './drop.js'
import { api, setClientId, uploadFile } from './api.js'
import { ensureUser } from './user.js'
import { createMyList } from './my-list.js'

const $ = (id) => document.getElementById(id)
const signal = new AbortController().signal
const on = (target, event, callback) => (typeof target === 'string' ? $(target) : target).addEventListener(event, callback, { signal })
// Before anything is asked from the display computer: whose files are whose.
ensureUser()
// Sketches play on a canvas of this many pixels per dot, like on the display.
const PIXELS_PER_DOT = 10

let state
let you = {}
let library = initialLibrary
// Files dropped or chosen on this page. `uploadId` is set once the display computer
// has the file.
const files = []
let lastFileId = 0
// Every file you sent, as listed by the display computer (in your order), and those
// that are not in `files` (the page was reloaded, or another tab sent them).
let uploads = []
let sentBefore = []
// The order of your list, and what you removed from it.
const myList = createMyList({ signal, onChange: () => renderPlaylist() })
let selected // The entry chosen last: a library item, or one of `files` or `sentBefore`.
let link
// Granted by the display server (the checkbox is ticked before the answer comes).
let controlling = false
// Without control, ▷II freezes your screen only (the display goes on).
let previewPaused = false
// The options while you do not have control: they change only your screen.
let localOptions = { flipH: true, flipV: true, invert: true, threshold: 128 }
let messageTimer

// Your file, playing on this computer (while you do not have control).
// `requested` is set at once, `entry` once it plays. `mirror`: it is not your file but
// what the display plays, replayed here because you look at another format.
const local = { source: undefined, entry: undefined, requested: undefined, mirror: false, mirrorKey: null, paused: false, version: 0, queue: Promise.resolve() }
const localStage = document.createElement('div')
localStage.hidden = true
document.body.append(localStage)
let sampler = createFrameSampler(DOT_COLUMNS, DOT_ROWS)
let transformed = new Uint8Array(DOT_COLUMNS * DOT_ROWS)
// The format you chose without control (an index in the display's layouts), or
// undefined: the display's own format.
let localLayout

// --- Options --------------------------------------------------------------------------

const sound = createFlipDotSound()
const makePreview = () => createLivePreview($('live-stage'), {
  effect: $('opt-effect').checked,
  onImpacts: (events, columns) => sound.play(events, columns),
})
let preview = makePreview()
if (!preview.hasEffect) {
  $('opt-effect').checked = false
  $('opt-effect').disabled = true
}

// Flip sounds need an AudioWorklet, which browsers only allow on localhost or https.
if (!window.isSecureContext) {
  $('opt-sound').disabled = true
  $('opt-sound').parentElement.title = 'Sound only plays on the display computer itself.'
}

function updateSound() {
  sound.setEnabled($('opt-effect').checked && $('opt-sound').checked && !document.hidden)
}

async function unlockSound() {
  if (!$('opt-effect').checked || !$('opt-sound').checked) return
  try { await sound.unlock() } catch (error) { console.error('Could not start flip-dot audio:', error) }
}

// The display's options when you have control, otherwise your own.
function currentOptions() {
  return controlling && state?.options ? state.options : localOptions
}

function setOptions(changes) {
  if (!controlling) {
    localOptions = { ...localOptions, ...changes }
    return
  }
  if (state?.options) state.options = { ...state.options, ...changes }
  void api('/api/options', { body: changes }).catch((error) => showMessage(error.message))
}

// --- Messages -------------------------------------------------------------------------

function showMessage(text, { keep = false } = {}) {
  clearTimeout(messageTimer)
  $('message').textContent = text
  if (!keep && text) messageTimer = setTimeout(() => { $('message').textContent = '' }, 6000)
}

// --- What the screen shows ---------------------------------------------------------------

// The screen shows a file played on this page: yours (without control), or what the
// display plays, replayed here (another format, or the original picture).
const showingLocal = () => Boolean(local.source) && (!controlling || local.mirror)
const effectOn = () => $('opt-effect').checked
// The invert the screen shows: yours, or the display's when you have control.
const viewInvert = () => Boolean(currentOptions().invert)

function closeLocal() {
  const request = ++local.version
  local.requested = undefined
  local.mirror = false
  local.mirrorKey = null
  local.queue = local.queue.then(async () => {
    const source = local.source
    local.source = undefined
    local.entry = undefined
    await source?.destroy()
    if (request === local.version) localStage.replaceChildren()
  }).catch((error) => console.error(error))
  renderPlayPause()
  renderPlaylist()
}

function openLocal(entry, { mirror = false, key = null } = {}) {
  const request = ++local.version
  local.requested = entry
  local.mirror = mirror
  local.mirrorKey = key
  local.paused = false
  local.queue = local.queue.then(async () => {
    const previous = local.source
    local.source = undefined
    await previous?.destroy()
    if (request !== local.version) return
    localStage.replaceChildren()
    sampler.reset()
    // A fresh URL for library sketches, so an edited file is loaded again.
    const url = entry.file || entry.type !== 'sketch' ? entry.url : `${entry.url}?v=${Date.now()}`
    const options = {
      url,
      width: DOT_COLUMNS * PIXELS_PER_DOT,
      height: DOT_ROWS * PIXELS_PER_DOT,
      parent: localStage,
      onError: (error) => { if (request === local.version) showMessage(error.message || 'This file cannot be played.') },
    }
    try {
      const source = entry.type === 'sketch'
        ? await createSketchSource({ ...options, isDotTextEnabled: () => true })
        : await createVideoSource({ ...options, onPlaybackChange: () => renderPlayPause() })
      if (request !== local.version) {
        await source.destroy()
        return
      }
      local.source = source
      local.entry = entry
    } catch (error) {
      if (request === local.version && error.name !== 'AbortError') showMessage(error.message || `Could not play ${entry.label}.`)
    }
    renderPlayPause()
  }).catch((error) => console.error(error))
}

// Your file, sampled to dots with the shared options, 30 times a second.
let lastLocalFrame = -Infinity
function localLoop(time) {
  requestAnimationFrame(localLoop)
  if (!showingLocal() || time - lastLocalFrame < 33) return
  lastLocalFrame = time
  // Flip-dot effect off: the original picture, not dots.
  if (!effectOn()) {
    preview.setImage(local.source.canvas, { invert: viewInvert() })
    return
  }
  const bits = sampler.sample(local.source.canvas, currentOptions().threshold)
  if (!bits) return
  // Not flipped: the flips only turn the panels, which hang upside down, upright.
  preview.setBits(transformFrame(bits, DOT_COLUMNS, DOT_ROWS, { invert: viewInvert() }, transformed))
}
requestAnimationFrame(localLoop)

// --- Sending ------------------------------------------------------------------------------

// What should play on the display: the choice made last. Choosing quickly only plays
// the last one.
let wanted
let asking = false
// Asked from the display, until it plays: its dot turns at once.
let pending
const uploadQueue = []
let uploading = false

async function playOnDisplay(entry) {
  wanted = entry
  if (entry.file && !entry.uploadId) {
    enqueue(entry, { first: true })
    return
  }
  pending = entry
  renderPlaylist()
  if (asking) return
  asking = true
  try {
    let asked
    while (wanted && wanted !== asked && (wanted.uploadId || !wanted.file)) {
      asked = wanted
      const { uploadId, id } = asked
      try {
        await api('/api/play', { body: uploadId ? { uploadId } : { libraryId: id } })
        if (wanted === asked) showMessage(`${asked.label} is on the display`)
      } catch (error) {
        if (pending === asked) pending = undefined
        // The display computer no longer has this file: send it again.
        if (error.status === 404 && asked.file && asked.uploadId === uploadId) {
          asked.uploadId = undefined
          enqueue(asked, { first: true })
        } else {
          showMessage(error.message)
        }
        renderPlaylist()
      }
    }
  } finally {
    asking = false
  }
}

function enqueue(entry, { first = false } = {}) {
  if (entry.uploadId || entry.uploading || entry.removed) return
  entry.error = undefined
  const index = uploadQueue.indexOf(entry)
  if (index >= 0) {
    if (!first) return
    uploadQueue.splice(index, 1)
  }
  if (first) uploadQueue.unshift(entry)
  else uploadQueue.push(entry)
  void sendFiles()
}

// Sends the files one after the other, with or without control: the display computer
// keeps them for you. What plays meanwhile does not change, except when the file chosen
// last has arrived.
async function sendFiles() {
  if (uploading) return
  uploading = true
  while (uploadQueue.length) {
    const entry = uploadQueue.shift()
    const progress = (value) => {
      entry.progress = value
      const others = uploadQueue.length ? ` (${uploadQueue.length} more)` : ''
      showMessage(`sending ${entry.label}… ${Math.round(value * 100)}%${others}`, { keep: true })
      renderFileStatus(entry)
    }
    entry.uploading = true
    entry.cancel = new AbortController()
    renderPlaylist()
    try {
      progress(0)
      const same = await sentAlready(entry)
      const id = same ? same.id : (await uploadFile(entry.file, { onProgress: progress, signal: entry.cancel.signal })).id
      if (entry.removed) {
        // Removed while it was being sent.
        if (!same) void api('/api/uploads/remove', { body: { id } }).catch(() => {})
      } else {
        entry.uploadId = id
        entry.listed = Boolean(same)
        showMessage(`${entry.label} is ready`)
      }
      linkUploads()
    } catch (error) {
      if (wanted === entry) wanted = undefined
      if (!entry.removed) {
        entry.error = error.message
        showMessage(`${entry.label}: ${error.message}`)
      }
    } finally {
      entry.uploading = false
      entry.cancel = undefined
    }
    renderPlaylist()
    if (controlling && entry === wanted && entry.uploadId) void playOnDisplay(entry)
  }
  uploading = false
}

// A sketch you already sent, with exactly the same code: it is not sent or listed
// twice. (Videos are recognised by name and size in linkUploads; a sketch can be
// edited without changing its size, so its code is compared. Sketches are small.)
async function sentAlready(entry) {
  if (entry.type !== 'sketch') return
  const taken = new Set(files.map((item) => item.uploadId).filter(Boolean))
  const candidates = uploads.filter((item) => !taken.has(item.id) && item.type === 'sketch'
    && item.label === entry.label && item.bytes === entry.file.size)
  if (!candidates.length) return
  const code = await entry.file.text()
  for (const item of candidates) {
    try {
      const response = await fetch(item.url, { cache: 'no-store' })
      if (response.ok && (await response.text()) === code) return item
    } catch { /* Sent again instead. */ }
  }
}

// Matches the files of this page with those the display computer has, so a file is
// not sent or listed twice.
function linkUploads() {
  const taken = new Set(files.map((entry) => entry.uploadId).filter(Boolean))
  for (const entry of files) {
    // Only videos: an edited sketch can have the same name and size.
    if (entry.uploadId || entry.type !== 'video') continue
    const same = uploads.find((item) => !taken.has(item.id) && item.label === entry.label && item.bytes === entry.file.size)
    if (!same) continue
    entry.uploadId = same.id
    entry.listed = true
    taken.add(same.id)
  }
  sentBefore = uploads.filter((item) => !taken.has(item.id))
    .map((item) => sentBefore.find((entry) => entry.uploadId === item.id)
      ?? { id: `upload/${item.id}`, uploadId: item.id, type: item.type, label: item.label, url: item.url })
  renderPlaylist()
}

// Your files, in your order: those the display computer keeps for you, then those
// still being sent.
function yourFiles() {
  const listed = new Set(uploads.map((item) => item.id))
  const linked = new Map(files.filter((entry) => entry.uploadId).map((entry) => [entry.uploadId, entry]))
  const kept = uploads.map((item) => linked.get(item.id) ?? sentBefore.find((entry) => entry.uploadId === item.id)).filter(Boolean)
  return [...kept, ...files.filter((entry) => !listed.has(entry.uploadId))]
}

// The whole list, in your order: your files and those of the project. Until you move
// something, yours come first. New files of yours go after the last of yours.
const keyOf = (entry) => entry.uploadId ?? entry.id
function listedFiles() {
  const yours = yourFiles()
  const shared = library.filter((entry) => !myList.isHidden(entry.id))
  const places = new Map(myList.order.map((key, index) => [key, index]))
  const placed = (entry) => places.has(keyOf(entry))
  const list = [...yours, ...shared].filter(placed).sort((a, b) => places.get(keyOf(a)) - places.get(keyOf(b)))
  const last = list.findLastIndex((entry) => yours.includes(entry))
  list.splice(last + 1, 0, ...yours.filter((entry) => !placed(entry)))
  return [...list, ...shared.filter((entry) => !placed(entry))]
}

// Only the files the display computer has can change place.
function keptFiles() {
  const kept = new Set([...uploads, ...library].map((item) => item.id))
  return listedFiles().filter((entry) => kept.has(keyOf(entry)))
}

// The list in a new order: shown at once, then saved. The display computer keeps the
// order of the files you sent, to play the next one.
function reorder(entries) {
  myList.setOrder(entries.map(keyOf))
  const ids = entries.map((entry) => entry.uploadId).filter(Boolean)
  const moved = ids.some((id, index) => uploads[index]?.id !== id)
  uploads = ids.map((id) => uploads.find((item) => item.id === id)).filter(Boolean)
  linkUploads()
  if (moved) void api('/api/uploads/order', { body: { ids } }).catch((error) => showMessage(error.message))
}

function moveEntry(entry, delta) {
  const list = keptFiles()
  const from = list.indexOf(entry)
  const to = from + delta
  if (from < 0 || to < 0 || to >= list.length) return
  list.splice(from, 1)
  list.splice(to, 0, entry)
  reorder(list)
}

// Dragged onto another file of the list: before or after it.
function placeEntry(entry, target, after) {
  const list = keptFiles().filter((item) => item !== entry)
  const index = list.indexOf(target)
  if (index < 0) return
  list.splice(index + (after ? 1 : 0), 0, entry)
  reorder(list)
}

// Removes a file from your list: yours from the display computer too, those of the
// project only from your list. When it plays on the display and you have control, the
// next one of the list plays instead.
async function removeEntry(entry) {
  const list = listedFiles()
  const others = list.filter((item) => item !== entry)
  const next = others.length ? others[Math.max(0, list.indexOf(entry)) % others.length] : undefined
  const shared = library.includes(entry)
  try {
    if (controlling && displayedEntry() === entry) {
      const body = next?.uploadId ? { uploadId: next.uploadId } : next && !next.file ? { libraryId: next.id } : undefined
      if (body) await api('/api/play', { body }).catch(() => {})
      // Nothing else to play: back to the idle sketch, unless it is what plays.
      else if (shared && !state.now.idle) await api('/api/stop', { body: {} })
    }
    if (entry.uploadId) await api('/api/uploads/remove', { body: { id: entry.uploadId } })
  } catch (error) {
    // Already gone there: remove it here too.
    if (error.status !== 404) {
      showMessage(error.message)
      return
    }
  }
  if (shared) myList.hide(entry.id)
  forgetEntry(entry, next)
  uploads = uploads.filter((item) => item.id !== entry.uploadId)
  linkUploads()
  showMessage(`${entry.label} removed`)
}

// A file that you removed (here or in another tab): stop sending it, and
// if it plays on your screen, play `next` instead (or show the display again).
function forgetEntry(entry, next) {
  if (selected === entry) selected = controlling ? undefined : next
  if (local.requested === entry && !local.mirror) {
    if (next && !controlling) openLocal(next)
    else {
      closeLocal()
      local.queue.then(showLive)
    }
  }
  if (entry.file) entry.removed = true
  entry.cancel?.abort()
  if (wanted === entry) wanted = undefined
  if (pending === entry) pending = undefined
  const queued = uploadQueue.indexOf(entry)
  if (queued >= 0) uploadQueue.splice(queued, 1)
  const index = files.indexOf(entry)
  if (index >= 0) files.splice(index, 1)
  sentBefore = sentBefore.filter((item) => item !== entry)
  if (entry.file) local.queue.then(() => URL.revokeObjectURL(entry.url))
}

// ◁ ▷: the file before or after the one chosen last in the list (after the last, the
// first again). With control it plays on the display, otherwise here.
function step(direction) {
  const list = listedFiles()
  if (!list.length) return
  const from = list.includes(selected) ? selected : playingEntry()
  const index = list.indexOf(from)
  choose(index < 0 ? list.at(direction > 0 ? 0 : -1) : list[(index + direction + list.length) % list.length])
}

// A file or a library item was chosen: play it on the display, or here.
function choose(entry) {
  selected = entry
  void unlockSound()
  if (controlling) {
    closeLocal()
    void playOnDisplay(entry)
  } else {
    openLocal(entry)
  }
  renderPlaylist()
}

function addFiles(list) {
  const playable = [...list].filter(isPlayable)
  if (!playable.length) {
    showMessage('Choose videos (MP4, WebM, MOV…) or p5 sketches (.js).')
    return
  }
  const entries = playable.map((file) => {
    const known = files.find((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)
    if (known) return known
    const entry = {
      id: `file/${++lastFileId}`,
      type: /\.js$/i.test(file.name) ? 'sketch' : 'video',
      label: file.name,
      url: URL.createObjectURL(file),
      file,
    }
    files.push(entry)
    return entry
  })
  linkUploads()
  // The first one plays (on the display with control, otherwise here). All are sent to
  // the display computer, which keeps them for you.
  choose(entries[0])
  for (const entry of entries) enqueue(entry)
}

// --- Rendering -------------------------------------------------------------------------------

const ICONS = {
  up: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 8 L6 4.5 L9.5 8" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>',
  down: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 4 L6 7.5 L9.5 4" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>',
  remove: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 3 L9 9 M9 3 L3 9" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>',
}

function fileStatus(entry) {
  if (!entry.file) return ''
  if (entry.error) return 'not sent'
  if (entry.uploading) return `${Math.round((entry.progress ?? 0) * 100)}%`
  return entry.uploadId ? '' : 'waiting'
}

// The progress of a file being sent, without drawing the whole list again.
function renderFileStatus(entry) {
  const status = rows.get(entry.id)?.querySelector('.item-status')
  if (status) status.textContent = fileStatus(entry)
}

// What plays: on the display when you have control or no file of yours plays here,
// otherwise on your screen.
function playingEntry() {
  if (!controlling && local.requested && !local.mirror) return local.requested
  if (controlling && pending) return pending
  return displayedEntry()
}

function displayedEntry() {
  const now = state?.now
  if (now?.uploadId) return yourFiles().find((entry) => entry.uploadId === now.uploadId)
  if (now?.libraryId) return library.find((entry) => entry.id === now.libraryId)
}

function makeIcon(action) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'icon'
  button.dataset.action = action
  button.innerHTML = ICONS[action]
  return button
}

// A click on the dot or on the name plays the file.
function makeRow(entry) {
  const row = document.createElement('li')
  row.dataset.key = entry.id
  const label = document.createElement('label')
  const dot = document.createElement('input')
  dot.type = 'radio'
  dot.name = 'playing'
  const name = document.createElement('span')
  name.className = 'item-name'
  label.append(dot, name)
  const status = document.createElement('span')
  status.className = 'item-status'
  row.append(label, status, makeIcon('up'), makeIcon('down'), makeIcon('remove'))
  return row
}

// The files: play one, move it, remove it. The rows stay the same elements, so the
// dots turn over when another file plays.
let dragging
let rows = new Map()
function renderPlaylist() {
  const list = listedFiles()
  const kept = keptFiles()
  $('files').hidden = !list.length
  $('previous').disabled = !list.length
  $('next').disabled = !list.length
  const playing = playingEntry()
  const next = new Map()
  for (const entry of list) {
    const row = rows.get(entry.id) ?? makeRow(entry)
    next.set(entry.id, row)
    row.querySelector('input').checked = entry.id === playing?.id
    const name = row.querySelector('.item-name')
    if (name.textContent !== entry.label) name.textContent = name.title = entry.label
    const index = kept.indexOf(entry)
    row.draggable = index >= 0 && kept.length > 1
    const status = row.querySelector('.item-status')
    status.textContent = fileStatus(entry)
    status.title = entry.error ?? ''
    const icon = (action, text, disabled = false) => {
      const button = row.querySelector(`[data-action="${action}"]`)
      button.title = text
      button.setAttribute('aria-label', `${text} ${entry.label}`)
      button.disabled = disabled
    }
    icon('up', 'Move up', index <= 0)
    icon('down', 'Move down', index < 0 || index === kept.length - 1)
    icon('remove', 'Remove')
  }
  rows = next
  // Not while a file is dragged, and only when the list changed: moving an element
  // would stop its dot from turning.
  const items = [...next.values()]
  const shown = $('playlist').children
  if (!dragging && (items.length !== shown.length || items.some((row, index) => row !== shown[index]))) {
    $('playlist').replaceChildren(...items)
  }
}

// Online: the flip-dot itself is plugged into the display computer (at least one of
// its USB adapters), not just this page connected to the server.
function renderStatus(connected) {
  const devices = state?.display?.devices ?? []
  const plugged = devices.filter((device) => device.connected).length
  const online = connected && plugged > 0
  $('status').dataset.online = String(online)
  $('status-text').textContent = online ? 'online' : 'offline'
  $('status').title = connected
    ? `${plugged} of ${devices.length} USB adapters of the flip-dot connected`
    : 'the display server does not answer'
  // The address of the display computer: the one this page was opened with, if it is
  // an IP address, otherwise the computer's own.
  const host = location.hostname
  const address = /^\d+\.\d+\.\d+\.\d+$/.test(host) && host !== '127.0.0.1' ? host : state?.addresses?.[0] ?? host
  $('server-address').textContent = address
}

function renderPlayPause() {
  const paused = controlling
    ? Boolean(state?.options?.paused)
    : showingLocal() ? (local.source.paused ?? local.paused) : previewPaused
  const button = $('play-pause')
  button.setAttribute('aria-pressed', String(Boolean(paused)))
  button.setAttribute('aria-label', paused ? 'Play' : 'Pause')
}

// The display formats (layouts in display.config.js). Without control, the one you
// choose only changes your screen.
function renderFormats() {
  const select = $('format-select')
  const items = layouts()
  if (select.dataset.count !== String(items.length)) {
    select.dataset.count = String(items.length)
    select.replaceChildren(...items.map((layout, index) => {
      const option = new Option(layout.label ?? layout.name, String(index))
      option.title = layout.name
      return option
    }))
  }
  select.value = String(shownLayout())
}

function renderOptions() {
  renderFormats()
  const options = currentOptions()
  $('opt-invert').checked = options.invert
  $('opt-flip-v').checked = options.flipV
  $('opt-flip-h').checked = options.flipH
  // Not while someone is dragging the slider on this page.
  if (document.activeElement !== $('opt-threshold')) $('opt-threshold').value = String(options.threshold)
}

// --- Format ------------------------------------------------------------------------------------

const layouts = () => state?.display?.layouts ?? DISPLAY_LAYOUTS
const displayLayout = () => state?.display?.layout ?? DISPLAY_LAYOUT
// The format the screen shows: the display's when you have control, else yours.
const shownLayout = () => (controlling ? displayLayout() : localLayout ?? displayLayout())
const showsDisplayFormat = () => shownLayout() === displayLayout()

// Redraws the screen with the grid of the format shown, if it changed.
// The screen keeps the room of the tallest format, so switching moves nothing else.
function sizeScreen() {
  const style = document.documentElement.style
  const ratios = layouts().map((layout) => layout.width / layout.height).filter(Number.isFinite)
  style.setProperty('--frame-ratio', String(Math.min(DOT_COLUMNS / DOT_ROWS, ...ratios)))
  style.setProperty('--grid-ratio', String(DOT_COLUMNS / DOT_ROWS))
}

function applyGrid() {
  const layout = layouts()[shownLayout()]
  sizeScreen()
  if (!layout || (layout.width === DOT_COLUMNS && layout.height === DOT_ROWS)) return
  setDotGrid(layout.width, layout.height)
  sizeScreen()
  preview.destroy()
  preview = makePreview()
  sampler = createFrameSampler(layout.width, layout.height)
  transformed = new Uint8Array(layout.width * layout.height)
  showLive()
  // Your file starts again in the new size (a sketch gets a canvas of the new size).
  if (local.requested) openLocal(local.requested, { mirror: local.mirror, key: local.mirrorKey })
}

// Without a file of yours, when you look at another format than the display's, or
// turned the flip-dot effect off (original picture): replay here what the display
// plays, when it comes from the library or from you. A file somebody else sent stays
// on the display computer (it is never run in other people's pages): its dots are
// shown instead, cropped to your format.
function syncMirror() {
  const reason = !effectOn() || (!controlling && !showsDisplayFormat())
  const wanted = reason && (!local.requested || local.mirror)
  const now = state?.now
  const entry = !wanted || !now ? undefined
    : now.libraryId ? library.find((item) => item.id === now.libraryId) : [...files, ...sentBefore].find((item) => item.uploadId && item.uploadId === now.uploadId)
  if (!entry) {
    if (local.mirror) {
      closeLocal()
      local.queue.then(showLive)
    }
    return
  }
  const key = `${now.id}:${now.startedAt}`
  if (local.mirror && local.mirrorKey === key) return
  openLocal(entry, { mirror: true, key })
  local.queue.then(followPause)
}

// With control, ▷II pauses the display: what is replayed here pauses with it.
function followPause() {
  const source = local.source
  if (!controlling || !local.mirror || !source) return
  const paused = Boolean(state?.options?.paused)
  if (source.play) {
    if (paused && !source.paused) source.pause()
    else if (!paused && source.paused) void source.play().catch(() => {})
  } else if (paused !== local.paused) {
    local.paused = paused
    source.pause(paused)
  }
}

// The display's last frame: the server sends a frame only when it changes, so a new
// grid draws this one at once.
let lastFrame

function showLive() {
  if (!lastFrame || showingLocal() || !state?.display) return
  const bits = fitFrame(lastFrame, state.display.width, state.display.height)
  if (viewInvert()) for (let i = 0; i < bits.length; i++) bits[i] ^= 1
  preview.setBits(bits)
}

// A frame of the display, cropped or padded around its center to the grid shown.
let displayBits
let fitted
function fitFrame(packed, width, height) {
  if (displayBits?.length !== width * height) displayBits = new Uint8Array(width * height)
  if (fitted?.length !== DOT_COLUMNS * DOT_ROWS) fitted = new Uint8Array(DOT_COLUMNS * DOT_ROWS)
  unpackBits(packed, displayBits)
  fitted.fill(0)
  const dx = Math.floor((width - DOT_COLUMNS) / 2)
  const dy = Math.floor((height - DOT_ROWS) / 2)
  for (let y = 0; y < DOT_ROWS; y++) {
    const sy = y + dy
    if (sy < 0 || sy >= height) continue
    for (let x = 0; x < DOT_COLUMNS; x++) {
      const sx = x + dx
      if (sx >= 0 && sx < width) fitted[y * DOT_COLUMNS + x] = displayBits[sy * width + sx]
    }
  }
  return fitted
}

function chooseFormat(layout) {
  if (controlling) {
    showMessage('changing the format…', { keep: true })
    void api('/api/settings', { body: { layout } })
      .then(() => showMessage(''))
      .catch((error) => {
        showMessage(error.message)
        renderFormats()
      })
    return
  }
  localLayout = layout === displayLayout() ? undefined : layout
  applyGrid()
  syncMirror()
  renderFormats()
}

// --- Wiring ----------------------------------------------------------------------------------

// The display server answered: you have control, or not (any more).
function onControl({ yours, by }) {
  const had = controlling
  controlling = Boolean(yours)
  $('opt-control').checked = controlling
  if (controlling && !had) {
    previewPaused = false
    // Send what you were trying: your format, your options, then your file.
    if (localLayout !== undefined && localLayout !== displayLayout()) {
      void api('/api/settings', { body: { layout: localLayout } }).catch((error) => showMessage(error.message))
    }
    localLayout = undefined
    const { flipH, flipV, invert, threshold } = localOptions
    setOptions({ flipH, flipV, invert, threshold })
    if (local.requested && !local.mirror) void playOnDisplay(local.requested)
    for (const entry of files) enqueue(entry)
    closeLocal()
  } else if (!controlling && had) {
    wanted = undefined
    pending = undefined
    // Keep the display's options as yours, so nothing jumps.
    if (state?.options) {
      const { flipH, flipV, invert, threshold } = state.options
      localOptions = { flipH, flipV, invert, threshold }
    }
    if (by) showMessage(`${by} took control of the display`)
  } else if (!controlling && by && $('opt-control').dataset.asked === 'true') {
    showMessage(`${by} has control of the display`)
  }
  delete $('opt-control').dataset.asked
  applyGrid()
  syncMirror()
  local.queue.then(showLive)
  renderOptions()
  renderPlayPause()
  renderPlaylist()
}

link = createServerLink({
  getHello: () => ({}),
  onWelcome(message) {
    const before = you.id
    you = message.you ?? you
    setClientId(you.id)
    // A new connection (Wi-Fi hiccup, server restart): ask for control again if
    // nobody else took it meanwhile.
    if (you.id !== before && $('opt-control').checked) {
      controlling = false
      link?.send({ type: 'control', take: true, ifFree: true })
    }
  },
  onControl,
  onState(next) {
    // The server was unreachable when the page opened: start again properly.
    if (next.display && DISPLAY_OFFLINE) {
      location.reload()
      return
    }
    const before = state?.now?.uploadId
    state = next
    if (pending && pending.id === displayedEntry()?.id) pending = undefined
    // Another of your files went on the display (your next one after a removal, or
    // from another tab): it is the one chosen, unless you wait for one being sent.
    const now = state.now?.uploadId
    if (controlling && now && now !== before && !(wanted && !wanted.uploadId)) {
      const entry = yourFiles().find((item) => item.uploadId === now)
      if (entry && entry !== selected) {
        selected = entry
      }
    }
    applyGrid()
    syncMirror()
    followPause()
    showLive()
    renderStatus(true)
    renderOptions()
    renderPlayPause()
    renderPlaylist()
  },
  onFrame(packed) {
    // Without a file of yours: the display live, cropped if you look at another format.
    if (!previewPaused || controlling) lastFrame = packed
    showLive()
  },
  onUploads({ items }) {
    uploads = items
    // Removed there (from another tab, or to make room): removed here too. A file just
    // sent may not be in this list yet: only those listed before are removed.
    for (const entry of [...files]) {
      if (!entry.uploadId) continue
      if (uploads.some((item) => item.id === entry.uploadId)) entry.listed = true
      else if (entry.listed) forgetEntry(entry)
    }
    linkUploads()
    syncMirror()
  },
  onNotice: ({ message }) => showMessage(message),
  onLibrary({ items, changed }) {
    library = items
    if (selected && !selected.file && !selected.uploadId) selected = library.find((item) => item.id === selected.id)
    renderPlaylist()
    // The library file playing here was edited: load it again.
    if (local.entry && !local.mirror && !local.entry.file && !local.entry.uploadId && (!changed || changed === local.entry.id) && selected) openLocal(selected)
    syncMirror()
  },
  onConnection: (connected) => renderStatus(connected),
})

installDrop({
  signal,
  onDragChange: (active) => { $('drop-overlay').hidden = !active },
  onFiles: addFiles,
})

on('upload', 'click', () => $('file-input').click())
on('file-input', 'change', () => {
  if ($('file-input').files.length) addFiles($('file-input').files)
  $('file-input').value = ''
})

on('format-select', 'change', () => chooseFormat(Number($('format-select').value)))

on('previous', 'click', () => step(-1))
on('next', 'click', () => step(1))

const entryFor = (row) => row && listedFiles().find((entry) => entry.id === row.dataset.key)
on('playlist', 'change', (event) => {
  const entry = entryFor(event.target.closest('li'))
  if (entry) choose(entry)
})
on('playlist', 'click', (event) => {
  const button = event.target.closest('button')
  const entry = entryFor(button?.closest('li'))
  if (!entry) return
  const action = button.dataset.action
  if (action === 'remove') void removeEntry(entry)
  else moveEntry(entry, action === 'up' ? -1 : 1)
  // From the keyboard: stay on the same button of the file that moved.
  if (event.detail === 0 && (action === 'up' || action === 'down')) {
    const row = rows.get(entry.id)
    const again = row?.querySelector(`[data-action="${action}"]`)
    ;(again && !again.disabled ? again : row?.querySelector('input'))?.focus()
  }
})

// Drag a file of the list to move it (the files on their way are not moved).
function dropMark() {
  return $('playlist').querySelector('.drop-before, .drop-after')
}
function endDrag() {
  dropMark()?.classList.remove('drop-before', 'drop-after')
  dragging = undefined
  renderPlaylist()
}
on('playlist', 'dragstart', (event) => {
  const row = event.target.closest?.('li')
  const entry = entryFor(row)
  if (!entry) return
  dragging = entry
  row.classList.add('dragging')
  event.dataTransfer.effectAllowed = 'move'
  // Firefox only starts a drag with some data.
  event.dataTransfer.setData('text/plain', entry.label)
})
on('playlist', 'dragover', (event) => {
  if (!dragging) return
  const row = event.target.closest?.('li[draggable="true"]')
  if (!row) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  const box = row.getBoundingClientRect()
  const mark = event.clientY > box.top + box.height / 2 ? 'drop-after' : 'drop-before'
  if (row.classList.contains(mark)) return
  dropMark()?.classList.remove('drop-before', 'drop-after')
  row.classList.add(mark)
})
on('playlist', 'drop', (event) => {
  if (!dragging) return
  event.preventDefault()
  const row = dropMark()
  const entry = dragging
  const target = entryFor(row)
  const after = Boolean(row?.classList.contains('drop-after'))
  endDrag()
  if (target && target !== entry) placeEntry(entry, target, after)
})
on('playlist', 'dragend', () => { if (dragging) endDrag() })

on('opt-control', 'change', () => {
  const take = $('opt-control').checked
  $('opt-control').dataset.asked = 'true'
  link.send({ type: 'control', take })
})

on('play-pause', 'click', async () => {
  if (controlling) {
    setOptions({ paused: !state?.options?.paused })
    followPause()
  } else if (showingLocal()) {
    const source = local.source
    if (source.play) {
      try {
        if (source.paused) await source.play()
        else source.pause()
      } catch (error) {
        showMessage(error.message)
      }
    } else {
      local.paused = !local.paused
      source.pause(local.paused)
    }
  } else {
    previewPaused = !previewPaused
  }
  renderPlayPause()
})

on('opt-invert', 'change', () => {
  setOptions({ invert: $('opt-invert').checked })
  showLive()
})
on('opt-flip-v', 'change', () => setOptions({ flipV: $('opt-flip-v').checked }))
on('opt-flip-h', 'change', () => setOptions({ flipH: $('opt-flip-h').checked }))
let thresholdTimer
on('opt-threshold', 'input', () => {
  const threshold = Number($('opt-threshold').value)
  if (!controlling) {
    setOptions({ threshold })
    return
  }
  if (state?.options) state.options.threshold = threshold
  clearTimeout(thresholdTimer)
  thresholdTimer = setTimeout(() => setOptions({ threshold }), 60)
})
on('opt-effect', 'change', () => {
  preview.setEffect(effectOn())
  syncMirror()
  showLive()
  updateSound()
  void unlockSound()
})
on('opt-sound', 'change', () => {
  updateSound()
  void unlockSound()
})
// With control, the keys you press go to the sketch on the display too (sketches can
// have hotkeys). Not while you type in a field of the page.
const heldKeys = new Map()
function sendKey(kind, event) {
  link.send({ type: 'key', kind, key: event.key, code: event.code, keyCode: event.keyCode || event.which || 0 })
}
const TYPING = 'select, textarea, input[type="text"], input[type="range"], input[type="radio"], input:not([type])'
on(window, 'keydown', (event) => {
  if (!controlling || event.metaKey || event.ctrlKey || event.target.closest?.(TYPING)) return
  // Keep the page from scrolling when the sketch uses the arrows or the space bar.
  if (event.key.startsWith('Arrow') || event.key === ' ') event.preventDefault()
  heldKeys.set(event.code || event.key, { key: event.key, code: event.code, keyCode: event.keyCode })
  sendKey('down', event)
})
on(window, 'keyup', (event) => {
  if (!heldKeys.delete(event.code || event.key)) return
  sendKey('up', event)
})
// After a mouse click on a box or a button, or a choice in a list, the keyboard goes
// back to the page: otherwise the space bar would tick the box or pause again.
on(document, 'click', (event) => {
  if (event.detail === 0) return
  setTimeout(() => {
    if (document.activeElement?.matches?.('button, input[type="checkbox"], input[type="radio"]')) document.activeElement.blur()
  })
})
on(document, 'change', (event) => {
  if (event.target.matches?.('select')) event.target.blur()
})
// Keys still held when the page loses focus would stay down on the display.
on(window, 'blur', () => {
  for (const key of heldKeys.values()) sendKey('up', key)
  heldKeys.clear()
})

on(document, 'pointerdown', () => { void unlockSound() })
on(document, 'visibilitychange', updateSound)

sizeScreen()
renderPlaylist()
renderStatus(false)
renderOptions()
renderPlayPause()
updateSound()
