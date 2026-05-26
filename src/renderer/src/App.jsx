// ── Phase 3 & 4 & 5: Navigation bar, <webview> viewport, tabs, loading ──────

import { useState, useRef, useCallback, useEffect } from 'react'

const HOME = 'https://www.google.com'
let seq = 1  // monotonically-increasing tab ID seed

function makeTab(url = HOME) {
  return { id: seq++, title: 'New Tab', src: url, loading: false, favicon: null }
}

// Smart URL/search resolver: bare domains → https://, anything else → Google
function resolveInput(raw) {
  const s = raw.trim()
  if (!s) return HOME
  if (/^https?:\/\//i.test(s)) return s
  if (/^[^\s]+\.[a-z]{2,}(\/|$)/i.test(s) && !s.includes(' ')) return `https://${s}`
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`
}

export default function App() {
  // ── Phase 5: tabs are an array of objects ────────────────────────────────
  const [tabs, setTabs] = useState(() => [makeTab()])
  const [activeId, setActiveId] = useState(tabs[0].id)
  const [bar, setBar] = useState(HOME)       // address bar display value

  // Stable mutable refs so event-listener callbacks never capture stale state
  const wvs     = useRef({})               // tabId → <webview> DOM element
  const inited  = useRef(new Set())        // tabIds that already have listeners
  const activeRef = useRef(activeId)       // always mirrors activeId
  const tabsRef   = useRef(tabs)           // always mirrors tabs (for reload logic)
  useEffect(() => { tabsRef.current = tabs }, [tabs])

  // ── Helpers ──────────────────────────────────────────────────────────────
  const getWv = () => wvs.current[activeRef.current]

  const switchTo = useCallback((id) => {
    activeRef.current = id
    setActiveId(id)
    const wv = wvs.current[id]
    try { if (wv) setBar(wv.getURL() || HOME) } catch (_) {}
  }, [])

  const addTab = useCallback((url = HOME) => {
    const t = makeTab(url)
    setTabs(prev => [...prev, t])
    switchTo(t.id)
    setBar(url)
  }, [switchTo])

  const closeTab = useCallback((id) => {
    setTabs(prev => {
      if (prev.length === 1) {
        // Last tab: replace with a fresh one instead of quitting
        const t = makeTab()
        switchTo(t.id)
        setBar(HOME)
        delete wvs.current[id]
        inited.current.delete(id)
        return [t]
      }
      const idx  = prev.findIndex(x => x.id === id)
      const next = prev.filter(x => x.id !== id)
      if (id === activeRef.current) switchTo(next[Math.max(0, idx - 1)].id)
      delete wvs.current[id]
      inited.current.delete(id)
      return next
    })
  }, [switchTo])

  // ── Phase 3: Navigation ──────────────────────────────────────────────────
  const go = useCallback((raw) => {
    const url = resolveInput(raw)
    setBar(url)
    getWv()?.loadURL(url).catch(() => {})
  }, [])

  const goBack    = useCallback(() => { const w = getWv(); if (w?.canGoBack())    w.goBack()    }, [])
  const goForward = useCallback(() => { const w = getWv(); if (w?.canGoForward()) w.goForward() }, [])
  const reload    = useCallback(() => {
    const w = getWv()
    if (!w) return
    const tab = tabsRef.current.find(t => t.id === activeRef.current)
    tab?.loading ? w.stop() : w.reload()
  }, [])

  // ── Phase 4 & 5: Wire up webview events (loading, title, favicon, URL) ───
  const setup = useCallback((id, el) => {
    if (!el || inited.current.has(id)) return
    inited.current.add(id)
    wvs.current[id] = el

    // Phase 5: loading indicators
    el.addEventListener('did-start-loading', () =>
      setTabs(p => p.map(t => t.id === id ? { ...t, loading: true } : t)))
    el.addEventListener('did-stop-loading',  () =>
      setTabs(p => p.map(t => t.id === id ? { ...t, loading: false } : t)))

    // Tab title & favicon
    el.addEventListener('page-title-updated', ({ title }) =>
      setTabs(p => p.map(t => t.id === id ? { ...t, title: title || 'New Tab' } : t)))
    el.addEventListener('page-favicon-updated', ({ favicons }) =>
      setTabs(p => p.map(t => t.id === id ? { ...t, favicon: favicons?.[0] ?? null } : t)))

    // Keep address bar in sync with in-page navigation (links, redirects)
    el.addEventListener('did-navigate', ({ url }) => {
      if (id === activeRef.current) setBar(url)
    })
    el.addEventListener('did-navigate-in-page', ({ url, isMainFrame }) => {
      if (isMainFrame && id === activeRef.current) setBar(url)
    })
  }, [])

  // ── Keyboard shortcuts ───────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key === 't') { e.preventDefault(); addTab() }
      if (mod && e.key === 'w') { e.preventDefault(); closeTab(activeRef.current) }
      if (mod && e.key === 'r') { e.preventDefault(); reload() }
      if (mod && e.key === 'l') { e.preventDefault(); document.getElementById('addr')?.select() }
      if (e.key === 'F5') { e.preventDefault(); reload() }
      if (e.altKey && e.key === 'ArrowLeft')  { e.preventDefault(); goBack() }
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addTab, closeTab, reload, goBack, goForward])

  const activeTab = tabs.find(t => t.id === activeId)

  return (
    <div className="browser">

      {/* ── Phase 5: Tab bar ─────────────────────────────────────────────── */}
      <div className="tabbar">
        <div className="tabs">
          {tabs.map(tab => (
            <div
              key={tab.id}
              className={`tab${tab.id === activeId ? ' tab-on' : ''}`}
              onClick={() => switchTo(tab.id)}
              title={tab.title}
            >
              {tab.favicon
                ? <img src={tab.favicon} className="tab-ico" alt="" />
                : tab.loading
                  ? <span className="spinner" />
                  : <span className="tab-globe">🌐</span>
              }
              <span className="tab-name">{tab.title}</span>
              <button
                className="tab-x"
                onClick={e => { e.stopPropagation(); closeTab(tab.id) }}
                title="Close tab"
              >×</button>
            </div>
          ))}
        </div>
        <button className="add-tab" onClick={() => addTab()} title="New tab  Ctrl+T">+</button>
      </div>

      {/* ── Phase 3: Navigation bar ──────────────────────────────────────── */}
      <div className="navbar">
        <button className="navbtn" onClick={goBack}    title="Back  Alt+←">‹</button>
        <button className="navbtn" onClick={goForward} title="Forward  Alt+→">›</button>
        <button className="navbtn" onClick={reload}
          title={activeTab?.loading ? 'Stop  Ctrl+R' : 'Reload  Ctrl+R'}>
          {activeTab?.loading ? '✕' : '↺'}
        </button>

        {/* Phase 3: address input — Enter navigates, Escape reverts */}
        <input
          id="addr"
          className="addr"
          value={bar}
          onChange={e => setBar(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter')  go(bar)
            if (e.key === 'Escape') {
              try { setBar(getWv()?.getURL() || HOME) } catch (_) { setBar(HOME) }
              e.target.blur()
            }
          }}
          onFocus={e => e.target.select()}
          placeholder="Search or enter address"
          spellCheck={false}
        />
      </div>

      {/* ── Phase 4: webview viewport ────────────────────────────────────── */}
      {/* All tab webviews are mounted but only the active one is visible.    */}
      {/* This preserves scroll position and page state when switching tabs.  */}
      <div className="viewport">
        {tabs.map(tab => (
          <webview
            key={tab.id}
            ref={el => el && setup(tab.id, el)}
            src={tab.src}
            allowpopups="true"
            style={{
              width: '100%',
              height: '100%',
              display: tab.id === activeId ? 'flex' : 'none'
            }}
          />
        ))}
      </div>

    </div>
  )
}
