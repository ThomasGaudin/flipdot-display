// Your own list of files, kept by this browser: the order of everything in it, and the
// sketches and videos of the project you removed from it (they stay in the project and
// in everybody else's list).
const KEY = 'flipdot-list'
const texts = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [])

export function createMyList({ onChange, signal } = {}) {
  let order = []
  let hidden = new Set()

  function load() {
    let saved
    try { saved = JSON.parse(localStorage.getItem(KEY)) } catch { /* Storage may be unavailable. */ }
    order = texts(saved?.order)
    hidden = new Set(texts(saved?.hidden))
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify({ order, hidden: [...hidden] })) } catch { /* For this visit only. */ }
  }

  load()
  // Changed in another tab.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return
    load()
    onChange?.()
  }, { signal })

  return {
    get order() { return order },
    setOrder(keys) {
      order = [...keys]
      save()
    },
    isHidden: (key) => hidden.has(key),
    hide(key) {
      hidden.add(key)
      save()
    },
  }
}
