# Limbu Browser — Deep Dive Study Guide

> A complete technical breakdown of a Chromium-based desktop browser built with
> Electron 31, React 18, and electron-vite 2. Every concept, pattern, and design
> decision is explained from first principles.

---

## Table of Contents

1. [What This Application Is](#1-what-this-application-is)
2. [Technology Stack](#2-technology-stack)
3. [The Electron Process Model](#3-the-electron-process-model)
4. [Project Structure](#4-project-structure)
5. [The Build System — electron-vite](#5-the-build-system--electron-vite)
6. [Main Process — `src/main/index.js`](#6-main-process--srcmainindexjs)
7. [Preload Script — `src/preload/index.js`](#7-preload-script--srcpreloadindexjs)
8. [Renderer Process — React UI](#8-renderer-process--react-ui)
9. [State Architecture](#9-state-architecture)
10. [The Stale-Closure Problem and How Refs Solve It](#10-the-stale-closure-problem-and-how-refs-solve-it)
11. [The `<webview>` Tag — Electron's Iframe on Steroids](#11-the-webview-tag--electrons-iframe-on-steroids)
12. [Event Pipeline — How a Page Load Flows](#12-event-pipeline--how-a-page-load-flows)
13. [URL Resolution Logic](#13-url-resolution-logic)
14. [Tab Lifecycle](#14-tab-lifecycle)
15. [CSS Layout Architecture](#15-css-layout-architecture)
16. [Keyboard Shortcuts System](#16-keyboard-shortcuts-system)
17. [Security Model](#17-security-model)
18. [Data Flow Diagrams](#18-data-flow-diagrams)
19. [Common Pitfalls Explained](#19-common-pitfalls-explained)
20. [Glossary](#20-glossary)

---

## 1. What This Application Is

Limbu Browser is a **desktop web browser** — not a wrapper around a website, but
an actual browser with a tab bar, address bar, back/forward history, and a live
Chromium rendering engine embedded inside it.

The user sees this UI:

```
┌─────────────────────────────────────────────────────────────────────────┐
│  OS Window Frame (title bar, min/max/close)                             │
├────────────────────────────────────────────────────────────┬────────────┤
│  [ 🌐 Google        × ]  [ 🌐 GitHub      × ]  [ + ]      │  TAB BAR   │
├────┬────┬────┬──────────────────────────────────────────────┤            │
│ ‹  │ ›  │ ↺  │  https://www.google.com                     │  NAV BAR   │
├────┴────┴────┴──────────────────────────────────────────────┤            │
│                                                             │            │
│                                                             │            │
│          Live Chromium page rendered here                   │  VIEWPORT  │
│              (<webview> tag)                                │            │
│                                                             │            │
│                                                             │            │
└─────────────────────────────────────────────────────────────────────────┘
```

The **tab bar** and **nav bar** are built in React and run in one Chromium
process. The **viewport** is a completely separate, isolated Chromium process
started by Electron's `<webview>` tag. These two processes cannot directly read
each other's memory.

---

## 2. Technology Stack

```
┌─────────────────────────────────────────────────────────────────┐
│                        LIMBU BROWSER                            │
│                                                                 │
│   ┌──────────────┐   ┌──────────────┐   ┌──────────────────┐   │
│   │    React 18  │   │  Electron 31 │   │    Chromium      │   │
│   │  (UI layer)  │   │  (OS bridge) │   │ (render engine)  │   │
│   └──────┬───────┘   └──────┬───────┘   └────────┬─────────┘   │
│          │                  │                    │             │
│          └──────────────────┴────────────────────┘             │
│                             │                                   │
│                    electron-vite 2                              │
│                  (build + dev tooling)                          │
│                             │                                   │
│                        Node.js 22                               │
└─────────────────────────────────────────────────────────────────┘
```

| Technology | Version | Role |
|---|---|---|
| **Electron** | 31 | Wraps Chromium + Node.js into a desktop app. Manages OS windows, menus, file system access, and native APIs. |
| **React** | 18.3 | Builds the browser "chrome" (UI shell): tabs, nav bar, address input. Runs inside Electron's renderer process. |
| **Chromium** | Bundled by Electron | Renders web pages inside `<webview>`. Each webview is a separate OS-level process. |
| **Vite** | 5.4 | Development server with Hot Module Replacement (HMR) for the React UI. Also bundles everything for production. |
| **electron-vite** | 2.3 | Integrates Vite with Electron's multi-process architecture. Knows how to build all three entry points (main, preload, renderer). |
| **@electron-toolkit/preload** | 3 | Provides a ready-made `electronAPI` object to expose to the renderer via `contextBridge`. |
| **@electron-toolkit/utils** | 3 | Provides `is.dev` (environment detection) and `electronApp` helpers. |
| **electron-builder** | 24 | Packages the app into an `.exe`, `.dmg`, or `.AppImage` for distribution. Only used at build time. |

---

## 3. The Electron Process Model

This is the most important concept to understand. Electron runs **three** different
types of processes simultaneously. They are not the same process — they cannot
share variables or call each other's functions directly.

```
┌─────────────────────────────────────────────────────────────────────────┐
│  Operating System                                                       │
│                                                                         │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │  MAIN PROCESS  (Node.js)          src/main/index.js             │   │
│  │                                                                 │   │
│  │  • Runs in Node.js — has full access to the OS                  │   │
│  │  • Creates and owns BrowserWindow objects                       │   │
│  │  • One per application (not per tab)                            │   │
│  │  • Can access: file system, network sockets, OS APIs            │   │
│  │  • Cannot access: the DOM, window object, React state           │   │
│  └──────────────────────────┬──────────────────────────────────────┘   │
│                             │  IPC (Inter-Process Communication)        │
│                             │  ipcMain ◄──────────────► ipcRenderer    │
│                             │                                           │
│  ┌──────────────────────────▼──────────────────────────────────────┐   │
│  │  RENDERER PROCESS  (Chromium)     src/renderer/src/App.jsx      │   │
│  │                                                                 │   │
│  │  • Runs in a Chromium tab — like a regular web page             │   │
│  │  • Has: DOM, window, React, CSS, JavaScript                     │   │
│  │  • Cannot access: Node.js built-ins (fs, path, etc.) directly   │   │
│  │  • Hosts the Tab Bar + Nav Bar React UI                         │   │
│  │                                                                 │   │
│  │  ┌──────────────────────────────────────────────────────────┐   │   │
│  │  │  PRELOAD SCRIPT  (Bridge)    src/preload/index.js        │   │   │
│  │  │                                                          │   │   │
│  │  │  • Runs BEFORE the renderer's JS, in a special context   │   │   │
│  │  │  • Has BOTH Node.js AND DOM access simultaneously        │   │   │
│  │  │  • Uses contextBridge to safely expose APIs to renderer  │   │   │
│  │  └──────────────────────────────────────────────────────────┘   │   │
│  └───────────────────────────────────────────────────────────────  │   │
│                                                                     │   │
│  ┌─────────────────────────────────────────────────────────────┐   │   │
│  │  WEBVIEW PROCESS  (Chromium — isolated)   <webview> tag     │   │   │
│  │                                                             │   │   │
│  │  • Completely separate OS process from the renderer         │   │   │
│  │  • Renders the actual websites (google.com, github.com…)   │   │   │
│  │  • Sandboxed — cannot access the parent renderer's DOM      │   │   │
│  │  • Communicates back via DOM events emitted on the          │   │   │
│  │    <webview> element (did-navigate, page-title-updated…)   │   │   │
│  └─────────────────────────────────────────────────────────────┘   │   │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

### Why this isolation matters

The reason browsers need process isolation is **security and stability**. If the
page you're visiting crashes its renderer, it should not take down the entire
browser. If a malicious page tries to read your file system, the sandboxing
should prevent it.

Electron replicates this real browser model:
- The **main process** is like the browser's kernel — it controls everything.
- The **renderer process** is like the browser's UI tab (the chrome, not the page).
- The **webview process** is like the actual page tab — isolated and sandboxed.

---

## 4. Project Structure

```
limbu-browser/
│
├── package.json                  ← Dependencies + npm scripts
├── electron.vite.config.mjs      ← Build configuration for all 3 entry points
├── .gitignore
│
└── src/
    ├── main/
    │   └── index.js              ← MAIN PROCESS: window creation, app lifecycle
    │
    ├── preload/
    │   └── index.js              ← PRELOAD SCRIPT: contextBridge setup
    │
    └── renderer/
        ├── index.html            ← HTML shell that Vite serves
        └── src/
            ├── main.jsx          ← React root mount (ReactDOM.createRoot)
            ├── App.jsx           ← All browser UI logic (tabs, nav, webview)
            └── App.css           ← All styles
```

There are exactly **three** JavaScript entry points, one per Electron process
type. electron-vite knows to compile each one separately with the right settings.

---

## 5. The Build System — electron-vite

### The problem electron-vite solves

A regular Vite project builds one thing: a website. Electron needs **three**
things built differently:

| Entry | Needs | Cannot use |
|---|---|---|
| `main/index.js` | Node.js `require()`, access to `electron` module | Browser APIs (window, document) |
| `preload/index.js` | Node.js + browser APIs | Should not be bundled with web code |
| `renderer/src/App.jsx` | Browser APIs, JSX, HMR | Node.js built-ins directly |

electron-vite reads `electron.vite.config.mjs` and runs three separate Vite
pipelines in one command:

```javascript
// electron.vite.config.mjs — annotated

import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({

  // Pipeline 1: Main process
  // externalizeDepsPlugin tells Vite NOT to bundle node_modules —
  // Node.js can require() them at runtime directly.
  main: {
    plugins: [externalizeDepsPlugin()]
  },

  // Pipeline 2: Preload script
  // Same treatment — externalise deps, don't bundle them in.
  preload: {
    plugins: [externalizeDepsPlugin()]
  },

  // Pipeline 3: Renderer (React app)
  // This one IS bundled like a normal web app.
  // @vitejs/plugin-react enables JSX transform + React Fast Refresh (HMR).
  renderer: {
    resolve: {
      alias: {
        // Lets you write: import Foo from '@renderer/Foo'
        // instead of:    import Foo from '../../renderer/src/Foo'
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()]
  }
})
```

### `npm run dev` — what actually happens

```
npm run dev
    │
    └── electron-vite dev
            │
            ├── 1. Starts Vite dev server for renderer  → http://localhost:5173
            │      (React HMR available — UI hot-reloads without restart)
            │
            ├── 2. Builds main/index.js → out/main/index.js   (Node.js bundle)
            │
            ├── 3. Builds preload/index.js → out/preload/index.js
            │
            └── 4. Starts Electron, pointing it at out/main/index.js
                   Injects ELECTRON_RENDERER_URL=http://localhost:5173
                   Main process loads the Vite dev server URL instead of a file
```

### `npm run build` — production

```
npm run build
    │
    └── electron-vite build
            │
            ├── Bundles renderer → out/renderer/index.html + assets/
            ├── Bundles main    → out/main/index.js
            └── Bundles preload → out/preload/index.js

    Then:
    electron-builder --win/--mac/--linux
            │
            └── Packages Electron + out/ + node_modules → .exe / .dmg / .AppImage
```

---

## 6. Main Process — `src/main/index.js`

This is the Node.js entry point. It runs with full OS access and is responsible
for one thing in this app: creating the main browser window.

```javascript
import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { electronApp, is } from '@electron-toolkit/utils'
```

### Imports explained

| Import | Source | What it does |
|---|---|---|
| `app` | electron | The application object — listen for lifecycle events (ready, quit, activate) |
| `shell` | electron | Opens URLs in the user's default OS browser |
| `BrowserWindow` | electron | Creates a native OS window backed by a Chromium renderer |
| `join` | node:path | Cross-platform path joining (uses `\` on Windows, `/` on Unix) |
| `electronApp` | @electron-toolkit/utils | Sets the App User Model ID on Windows (for taskbar grouping) |
| `is` | @electron-toolkit/utils | `is.dev` — true when running via `npm run dev` |

### `createWindow()` — annotated

```javascript
function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 600,       // User cannot shrink window below this
    minHeight: 400,
    show: false,         // Don't show until 'ready-to-show' — prevents flash of
                         // white/blank window while Chromium initialises
    autoHideMenuBar: true,  // Hides the native File/Edit/View menu bar on Windows
    title: 'Limbu Browser',
    webPreferences: {
      // ── Security settings ─────────────────────────────────────────
      contextIsolation: true,   // Renderer JS cannot access Node.js globals
      nodeIntegration: false,   // Renderer JS cannot use require('fs'), etc.
      sandbox: false,           // Must be false for preload to access Node APIs

      // ── Key setting for this app ───────────────────────────────────
      webviewTag: true,         // Enables the <webview> HTML tag in the renderer.
                                // Without this, React's <webview> renders as
                                // nothing. It's opt-in because webview has a
                                // larger attack surface than a normal iframe.

      // ── Bridge ────────────────────────────────────────────────────
      preload: join(__dirname, '../preload/index.js')
                                // Path to the preload script. __dirname here
                                // is the out/main/ directory after build.
    }
  })
```

### `ready-to-show` pattern

```javascript
mainWindow.on('ready-to-show', () => mainWindow.show())
```

`show: false` + `ready-to-show` is a standard Electron pattern. Without it, the
window appears as a blank white rectangle for ~200ms while the renderer process
boots. This event fires when the first paint is ready, so the window appears
fully rendered.

### `setWindowOpenHandler` — intercepting popups

```javascript
mainWindow.webContents.setWindowOpenHandler(({ url }) => {
  shell.openExternal(url)   // Open the URL in Chrome/Firefox/Edge (user's OS default)
  return { action: 'deny' } // Tell Electron: do NOT open a new BrowserWindow for it
})
```

This handles `window.open()` calls from the React UI itself (not from inside
webviews). If the React code ever opens a link, it goes to the OS browser instead
of spawning a second Electron window.

### Dev vs production loading

```javascript
if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
  // DEV: Load from Vite's local dev server (enables HMR)
  mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
} else {
  // PROD: Load the built HTML file from disk
  mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}
```

`ELECTRON_RENDERER_URL` is automatically injected by `electron-vite dev`.

### Application lifecycle events

```javascript
app.whenReady().then(() => {
  // app.whenReady() resolves when Electron has finished initializing
  // and is ready to create browser windows.
  electronApp.setAppUserModelId('com.limbu.browser')  // Windows taskbar ID
  createWindow()

  app.on('activate', () => {
    // macOS: clicking the dock icon when all windows are closed
    // should re-open the app (macOS convention).
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // Windows/Linux: quit when last window closes.
  // macOS: apps conventionally stay running (handled by 'activate' above).
  if (process.platform !== 'darwin') app.quit()
})
```

---

## 7. Preload Script — `src/preload/index.js`

```javascript
import { contextBridge } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
  } catch (err) {
    console.error(err)
  }
} else {
  window.electron = electronAPI
}
```

### What is `contextBridge`?

The renderer process (`App.jsx`) and the preload script run in the same Chromium
window, but in **different JavaScript contexts** (like different `<iframe>`s on
the same page). `contextBridge` is the only safe way to pass data between them.

```
  Preload context                    Renderer context
  (has Node.js access)               (App.jsx, no Node.js)
  ┌──────────────────┐               ┌──────────────────┐
  │                  │               │                  │
  │   electronAPI    │ contextBridge │  window.electron │
  │   (from toolkit) │ ──────────── ▶│  (safe copy)     │
  │                  │               │                  │
  └──────────────────┘               └──────────────────┘
```

`contextBridge.exposeInMainWorld('electron', electronAPI)` creates a read-only,
deep-frozen copy of `electronAPI` and places it at `window.electron` in the
renderer. The renderer cannot modify it or access its internal Node.js bindings
— they are safely sealed.

### What does `electronAPI` contain?

`@electron-toolkit/preload` provides:
- `ipcRenderer.send()` / `ipcRenderer.invoke()` — for sending messages to the
  main process
- `ipcRenderer.on()` — for receiving messages from the main process

In this browser app we don't actively use these (the webview events are DOM
events, not IPC). But the bridge is set up correctly for future use.

### Why `process.contextIsolated` check?

`contextIsolation: true` is set in the main process. The check is a safety guard:
if someone runs this code without context isolation (which is strongly
discouraged), the script falls back to directly assigning `window.electron`.

---

## 8. Renderer Process — React UI

### Entry chain

```
src/renderer/index.html
    │
    └── <script type="module" src="/src/main.jsx">
            │
            └── ReactDOM.createRoot(document.getElementById('root'))
                    │
                    └── renders <App />
                                │
                                └── Tab bar, Nav bar, Webview container
```

### `src/renderer/src/main.jsx`

```jsx
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './App.css'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
```

`React.StrictMode` causes React to:
- Double-invoke render functions in development to detect side effects
- Warn about deprecated lifecycle methods
- Has **no effect in production**

`createRoot` is React 18's concurrent root. It enables concurrent features like
`useTransition` (not used here, but the setup is correct for future use).

---

## 9. State Architecture

`App.jsx` is the single stateful component. All state lives here and flows
downward to the JSX template.

### State variables

```
┌─────────────────────────────────────────────────────────────────┐
│  REACT STATE (triggers re-renders when changed)                 │
│                                                                 │
│  tabs       Tab[]    Array of tab objects. Adding/removing/     │
│                      updating a tab re-renders the tab bar.     │
│                                                                 │
│  activeId   number   The ID of the currently visible tab.       │
│                      Changing this switches the visible webview. │
│                                                                 │
│  bar        string   The text currently shown in the address    │
│                      bar input. Independent from the webview's  │
│                      actual URL.                                 │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│  REFS (mutable, do NOT trigger re-renders when changed)         │
│                                                                 │
│  wvs        {}       Map of tabId → <webview> DOM element.      │
│                      Populated by React's ref callback.         │
│                                                                 │
│  inited     Set      Tab IDs that have had event listeners      │
│                      attached. Prevents double-attaching.       │
│                                                                 │
│  activeRef  number   Mirror of activeId. Kept in sync via       │
│                      switchTo(). Used inside event callbacks    │
│                      where the React state would be stale.      │
│                                                                 │
│  tabsRef    Tab[]    Mirror of tabs state. Kept in sync via     │
│                      useEffect. Used by reload() to check       │
│                      loading state without stale closure.       │
└─────────────────────────────────────────────────────────────────┘
```

### Tab object shape

```javascript
{
  id:      1,                     // Unique, monotonically-increasing integer
  title:   'Google',              // Page title, updated by page-title-updated event
  src:     'https://google.com',  // Initial URL used for <webview src={...}>
  loading: false,                 // Updated by did-start/stop-loading events
  favicon: 'https://...'          // First favicon URL, or null
}
```

### Why `src` is "initial" only

`src` is set once when a tab is created and **never updated again** in state.
After the webview is attached to the DOM, all navigation is done by calling
`webview.loadURL()` imperatively.

If we updated `src` in state after every navigation, React would re-render the
`<webview>` with a new `src` attribute, which would cause Chromium to load the
URL again — creating an infinite loop:

```
navigate to X
  → setTabs({ src: X })    ← WRONG approach
    → React re-render
      → webview src changes
        → Chromium loads X
          → did-navigate fires
            → setTabs({ src: X }) ← loop!
```

The correct approach used here:

```
navigate to X
  → call webview.loadURL(X)    ← imperative DOM call, no React state change
    → Chromium loads X
      → did-navigate fires
        → setBar(X)             ← only the address bar display updates
```

---

## 10. The Stale-Closure Problem and How Refs Solve It

This is a subtle but critical React concept. Understanding it explains why
`activeRef` and `tabsRef` exist.

### The problem

When you write an event listener inside React:

```javascript
// At render time, activeId = 1
el.addEventListener('did-navigate', ({ url }) => {
  if (id === activeId) setBar(url)  // ← 'activeId' is captured here
})
```

This callback closes over the value of `activeId` **at the time the listener was
attached**. Even if the user later switches to a different tab (making `activeId`
become 2), the listener still holds the old value `1`.

This is called a **stale closure** — the function has an outdated snapshot of
the variable.

### The ref solution

```javascript
const activeRef = useRef(activeId)  // { current: 1 }

const switchTo = useCallback((id) => {
  activeRef.current = id   // ← mutate the ref synchronously
  setActiveId(id)          // ← schedule a React re-render
}, [])

// Now in the event listener:
el.addEventListener('did-navigate', ({ url }) => {
  if (id === activeRef.current) setBar(url)  // ← always reads the latest value
})
```

`useRef` returns a plain JavaScript object `{ current: value }`. Because it is
always the same object reference, the event callback always reaches into it and
reads the freshest value — no stale closure.

```
Time ────────────────────────────────────────────────────────────►

activeId (React state):   1 ─────────────────────── 2 ──────────
                          │                         │
                          └── schedules re-render   └── schedules re-render

activeRef.current:        1 ──────────────────────── 2 ──────────
                                                     ▲
                                                     │ set synchronously
                                                     │ by switchTo() BEFORE
                                                     │ React re-renders

Event listener reads:     activeRef.current ← always correct, never stale
```

Similarly, `tabsRef` mirrors the `tabs` array so `reload()` can check
`tab.loading` without capturing a stale `tabs` snapshot:

```javascript
useEffect(() => { tabsRef.current = tabs }, [tabs])
// After every render where tabs changed, the ref is updated.

const reload = useCallback(() => {
  const tab = tabsRef.current.find(t => t.id === activeRef.current)
  tab?.loading ? w.stop() : w.reload()  // reads current loading state
}, [])
// useCallback deps are empty — this function never re-creates,
// but it always reads up-to-date data via the refs.
```

---

## 11. The `<webview>` Tag — Electron's Iframe on Steroids

### What it is

`<webview>` is a custom HTML element that Electron adds to Chromium. It is only
available in Electron renderer processes that have `webviewTag: true` set in
their `webPreferences`.

It is conceptually similar to an `<iframe>`, but much more powerful:
- Runs in a **separate OS process** (not just a separate JS context)
- Has its own session, cookies, and storage (can be partitioned)
- Exposes events for navigation, loading, title changes, crashes, etc.
- Exposes methods to control it: `loadURL()`, `goBack()`, `goForward()`, etc.

### The `ref` callback pattern

```jsx
<webview
  key={tab.id}
  ref={el => el && setup(tab.id, el)}
  src={tab.src}
  ...
/>
```

`ref={callback}` is called by React:
- With the DOM element when the component mounts
- With `null` when it unmounts

The `el && setup(...)` guard ignores the `null` call. `setup()` stores the
element in `wvs.current[tabId]` so we can call methods on it later.

### `setup()` — webview event wiring

```javascript
const setup = useCallback((id, el) => {
  // Guard: only run once per tab
  if (!el || inited.current.has(id)) return
  inited.current.add(id)
  wvs.current[id] = el

  el.addEventListener('did-start-loading', ...)   // tab.loading = true
  el.addEventListener('did-stop-loading',  ...)   // tab.loading = false
  el.addEventListener('page-title-updated', ...)  // tab.title = e.title
  el.addEventListener('page-favicon-updated', ...) // tab.favicon = e.favicons[0]
  el.addEventListener('did-navigate', ...)        // update address bar
  el.addEventListener('did-navigate-in-page', ...) // update address bar (SPA routes)
}, [])
```

`inited` is a `Set` that tracks which tab IDs have had listeners attached. This
prevents the case where React's ref callback fires multiple times (which can
happen in `StrictMode` or during re-renders) from creating duplicate listeners.

### Webview events reference

```
Webview Event              When it fires
──────────────────────────────────────────────────────────────────
did-start-loading          The spinner should start. Fires when
                           the browser starts loading a new URL.

did-stop-loading           The spinner should stop. Fires when
                           loading is fully complete (or failed).

page-title-updated         The <title> tag of the loaded page
                           changed. Contains { title: string }.

page-favicon-updated       The page reported a favicon.
                           Contains { favicons: string[] }.

did-navigate               A full-page navigation completed
                           (following a link, loadURL(), redirect).
                           Contains { url: string }.

did-navigate-in-page       An in-page navigation completed —
                           history.pushState(), hash change (#anchor),
                           SPA route change.
                           Contains { url, isMainFrame }.

did-fail-load              Navigation failed (no internet, 404, etc.)
                           Not handled in this app.

new-window                 (Deprecated in Electron 29+). The page
                           called window.open(). Not handled here.
```

### Keeping all webviews mounted

```jsx
{tabs.map(tab => (
  <webview
    key={tab.id}
    src={tab.src}
    style={{
      width: '100%',
      height: '100%',
      display: tab.id === activeId ? 'flex' : 'none'  // ← hide, don't unmount
    }}
  />
))}
```

All webviews are **always in the DOM** but only the active one is visible
(`display: flex`). Inactive ones use `display: none`.

Why not just render the active tab's webview?

```
// WRONG approach: unmount/remount on tab switch
{tabs
  .filter(tab => tab.id === activeId)  // only render active tab
  .map(tab => <webview ... />)
}
```

This would **destroy** the inactive tab's Chromium process every time you switch
away and **recreate** it when you switch back. The page would reload from
scratch, losing scroll position, form state, video playback, etc.

The `display: none` trick keeps the process alive (and the page intact) while
making it invisible.

---

## 12. Event Pipeline — How a Page Load Flows

### Scenario: User types "github.com" and presses Enter

```
User presses Enter
        │
        ▼
onKeyDown handler in <input>
  e.key === 'Enter'  →  go(bar)
        │
        ▼
resolveInput('github.com')
  → regex test: looks like domain  →  'https://github.com'
        │
        ▼
setBar('https://github.com')
  → React re-renders address bar with new URL
        │
        ▼
getWv().loadURL('https://github.com')
  → Imperative call on <webview> DOM element
  → Chromium starts loading the page
        │
        ├──► did-start-loading fires
        │       → setTabs(... loading: true ...)
        │       → React re-renders tab: spinner appears
        │
        ├──► page-title-updated fires (multiple times)
        │       → setTabs(... title: 'GitHub' ...)
        │       → React re-renders tab title
        │
        ├──► page-favicon-updated fires
        │       → setTabs(... favicon: 'https://...' ...)
        │       → React re-renders: favicon replaces spinner
        │
        ├──► did-navigate fires
        │       → if active tab: setBar('https://github.com')
        │       → address bar confirms final URL (handles redirects)
        │
        └──► did-stop-loading fires
                → setTabs(... loading: false ...)
                → React re-renders: spinner stops (favicon now shows)
```

### Scenario: User clicks a link inside the webview

```
User clicks <a href="https://github.com/pricing"> inside webview
        │
        ▼
Chromium inside webview follows the link
        │
        ├──► did-start-loading fires  →  spinner
        ├──► page-title-updated       →  new title
        ├──► did-navigate fires       →  setBar('https://github.com/pricing')
        └──► did-stop-loading fires   →  no spinner
```

Note: React has no involvement in the navigation itself — it just reacts (ha) to
the events the webview emits.

### Scenario: User clicks a link that does `history.pushState` (SPA)

```
User clicks a React Router link on a SPA (e.g., docs.example.com)
        │
        ▼
JavaScript inside webview calls history.pushState('/new-page')
        │
        ▼
did-navigate-in-page fires  (NOT did-navigate — no network request)
  { url: 'https://docs.example.com/new-page', isMainFrame: true }
        │
        ▼
setBar('https://docs.example.com/new-page')
  → Address bar updates correctly without a page reload
```

The distinction between `did-navigate` (network request) and
`did-navigate-in-page` (JS pushState/hash) is why both events are handled.

---

## 13. URL Resolution Logic

```javascript
function resolveInput(raw) {
  const s = raw.trim()
  if (!s) return HOME
  if (/^https?:\/\//i.test(s)) return s
  if (/^[^\s]+\.[a-z]{2,}(\/|$)/i.test(s) && !s.includes(' ')) return `https://${s}`
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`
}
```

### Decision tree

```
User types: ???
    │
    ├─ Empty string?
    │       → https://www.google.com
    │
    ├─ Starts with http:// or https:// ?
    │       → use as-is  (e.g. "https://example.com/path?q=1")
    │
    ├─ Looks like a domain? (has a dot, 2+ char TLD, no spaces)
    │       → prepend https://  (e.g. "github.com" → "https://github.com")
    │
    └─ Everything else (has spaces, no dot, etc.)
            → Google search  (e.g. "how does react work"
                              → "https://www.google.com/search?q=how+does+react+work")
```

### Examples

| Input | Output |
|---|---|
| `google.com` | `https://google.com` |
| `github.com/explore` | `https://github.com/explore` |
| `https://example.com` | `https://example.com` (unchanged) |
| `http://localhost:3000` | `http://localhost:3000` (unchanged) |
| `what is electron` | `https://www.google.com/search?q=what%20is%20electron` |
| *(empty)* | `https://www.google.com` |

---

## 14. Tab Lifecycle

### Creating a tab

```javascript
let seq = 1  // module-level counter, never resets during a session

function makeTab(url = HOME) {
  return { id: seq++, title: 'New Tab', src: url, loading: false, favicon: null }
}

const addTab = useCallback((url = HOME) => {
  const t = makeTab(url)        // Create tab object with a unique ID
  setTabs(prev => [...prev, t]) // Append to tabs array (triggers re-render)
  switchTo(t.id)                // Make the new tab active
  setBar(url)                   // Show its URL in the address bar
}, [switchTo])
```

When React re-renders, a new `<webview>` element is added to the DOM. Its `ref`
callback fires and `setup(t.id, element)` wires up all the event listeners.

### Switching tabs

```javascript
const switchTo = useCallback((id) => {
  activeRef.current = id        // 1. Update ref FIRST (synchronous)
  setActiveId(id)               // 2. Schedule React re-render
  const wv = wvs.current[id]
  try { if (wv) setBar(wv.getURL() || HOME) } catch (_) {}
  // 3. Read the webview's current URL and show it in the address bar
  //    (the page may have navigated since the tab was last active)
}, [])
```

React re-renders — the previously active webview gets `display: none`, the new
one gets `display: flex`. The underlying Chromium processes remain unchanged.

### Closing a tab

```javascript
const closeTab = useCallback((id) => {
  setTabs(prev => {
    if (prev.length === 1) {
      // Special case: closing the last tab resets it instead of quitting
      const t = makeTab()
      switchTo(t.id)
      setBar(HOME)
      delete wvs.current[id]      // Remove from ref map
      inited.current.delete(id)   // Allow re-initialization if ID reused
      return [t]
    }
    const idx  = prev.findIndex(x => x.id === id)
    const next = prev.filter(x => x.id !== id)
    if (id === activeRef.current) {
      // Closing the active tab: activate the tab to the left (or rightmost)
      switchTo(next[Math.max(0, idx - 1)].id)
    }
    delete wvs.current[id]
    inited.current.delete(id)
    return next
  })
}, [switchTo])
```

When the tab is removed from the `tabs` array, React removes the `<webview>`
from the DOM. Electron terminates the Chromium process for that webview.
The ref and `inited` entries are cleaned up to avoid memory leaks.

### Tab ID strategy

`seq` is a module-level variable that starts at 1 and increments. IDs are
never reused within a session. This is important because React's `key={tab.id}`
on `<webview>` must be stable — if you reused an ID, React might match a new tab
to an old webview DOM node, causing the old page to briefly appear.

---

## 15. CSS Layout Architecture

The browser UI is a vertical flex column that fills the full viewport:

```
┌─────────────────────────────────────────────────────────────────┐
│  .browser                                                       │
│  display: flex; flex-direction: column; height: 100vh           │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  .tabbar                                                  │  │
│  │  flex-shrink: 0  (fixed height ~40px)                     │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  .navbar                                                  │  │
│  │  flex-shrink: 0  (fixed height 44px)                      │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  .viewport                                                │  │
│  │  flex: 1  (takes ALL remaining vertical space)            │  │
│  │                                                           │  │
│  │  <webview style="width:100%; height:100%">                │  │
│  │                                                           │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

### Key CSS decisions

**`overflow: hidden` on everything above .viewport**

Without this, a webview that renders content wider than the window would cause
scrollbars to appear on the outer UI shell. `overflow: hidden` clips everything
— the webview handles its own scrolling internally.

**`flex-shrink: 0` on tabbar and navbar**

These are fixed-size bars. Without `flex-shrink: 0`, when the window is very
small, the flex layout might compress the tab bar to gain space for the viewport.

**`flex: 1` on .viewport**

This means: "take up all the space that the other flex children don't claim."
As the window resizes, the viewport stretches to fill it.

**`display: block` on `webview`**

Without this rule, `<webview>` elements default to `display: inline`, which
creates a small gap at the bottom (the "baseline" gap). `display: block`
eliminates this.

**Tab width clamping**

```css
.tab {
  min-width: 80px;    /* tab never gets narrower than 80px */
  max-width: 220px;   /* tab never gets wider than 220px */
  flex: 1;            /* tabs share available space equally */
}
```

Combined with `overflow: hidden` on `.tabs`, this means opening many tabs
compresses them evenly down to 80px minimum, then they overflow invisibly
(horizontal scrolling on the tab bar is not implemented).

### The spinner

```css
.spinner {
  width: 13px;
  height: 13px;
  border: 2px solid rgba(0, 0, 0, 0.15);  /* full ring, nearly transparent */
  border-top-color: #1a73e8;               /* one segment is blue */
  border-radius: 50%;                      /* makes it circular */
  animation: spin 0.7s linear infinite;    /* rotates forever */
}

@keyframes spin {
  to { transform: rotate(360deg) }
}
```

This is a pure CSS spinner — no images, no JavaScript. The "illusion" of a
loading arc is just a circle where three quadrants have a nearly-invisible
border-color and one quadrant has a blue border-color.

### The close button (tab-x) visibility trick

```css
.tab-x {
  opacity: 0;                     /* invisible by default */
  transition: opacity 0.1s;
}

.tab:hover .tab-x,                /* reveal when hovering the tab */
.tab-on   .tab-x { opacity: 1 }   /* always visible on active tab */
```

This is a common UX pattern: hiding the close button until the tab is focused
reduces visual noise when many tabs are open.

---

## 16. Keyboard Shortcuts System

```javascript
useEffect(() => {
  const onKey = (e) => {
    const mod = e.ctrlKey || e.metaKey  // Ctrl on Win/Linux, Cmd on Mac
    if (mod && e.key === 't') { e.preventDefault(); addTab() }
    if (mod && e.key === 'w') { e.preventDefault(); closeTab(activeRef.current) }
    if (mod && e.key === 'r') { e.preventDefault(); reload() }
    if (mod && e.key === 'l') { e.preventDefault(); document.getElementById('addr')?.select() }
    if (e.key === 'F5')             { e.preventDefault(); reload() }
    if (e.altKey && e.key === 'ArrowLeft')  { e.preventDefault(); goBack() }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward() }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)   // ← cleanup
}, [addTab, closeTab, reload, goBack, goForward])
```

### Why `useEffect` for keyboard shortcuts?

`window.addEventListener` is a DOM side effect — it affects something outside
React's component tree. React's rule is: **side effects belong in `useEffect`**.

The **cleanup function** (`return () => removeEventListener(...)`) is critical.
If you attach a listener without removing it, and the component re-renders,
you accumulate duplicate listeners. The cleanup runs when:
1. The component unmounts
2. The effect re-runs (because a dependency changed)

The dependency array `[addTab, closeTab, reload, goBack, goForward]` means:
re-run this effect if any of those functions change. Since all those functions
are wrapped in `useCallback` with stable deps, they never change — so this
effect runs exactly once on mount and cleans up on unmount.

### `e.preventDefault()`

Without this, pressing `Ctrl+W` would trigger both our `closeTab` handler AND
the browser's native "close tab" behaviour (if one exists). `preventDefault()`
stops the native behaviour.

### Keyboard shortcut reference

| Shortcut | Action |
|---|---|
| `Ctrl/Cmd + T` | Open new tab |
| `Ctrl/Cmd + W` | Close current tab |
| `Ctrl/Cmd + R` or `F5` | Reload (or Stop if loading) |
| `Ctrl/Cmd + L` | Focus and select the address bar |
| `Alt + ←` | Go back |
| `Alt + →` | Go forward |
| `Enter` (in address bar) | Navigate to typed URL/search |
| `Escape` (in address bar) | Revert to current page URL, unfocus |

---

## 17. Security Model

### Context isolation + no nodeIntegration

```javascript
webPreferences: {
  contextIsolation: true,    // Renderer cannot access Node.js globals
  nodeIntegration: false,    // Renderer cannot use require()
  sandbox: false,            // Preload can use Node.js; renderer cannot
}
```

This is Electron's recommended security configuration. A compromised web page
loaded in the renderer cannot access the file system or execute OS commands
because the Node.js APIs are simply not available in that context.

### `webviewTag: true` — the trade-off

Enabling `webviewTag` is a deliberate security trade-off. The `<webview>` element
has historically had a wider attack surface than `<iframe>`. Electron's
documentation recommends using `BrowserView` or `WebContentsView` for production
applications that need to embed web content.

For a learning project and personal browser, `<webview>` is acceptable because:
1. The user controls what websites they visit
2. Each webview is still process-sandboxed
3. The webview does not have `nodeintegration` or `nodeintegrationinworker` set

### `allowpopups="true"` on webview

```jsx
<webview allowpopups="true" ... />
```

This allows `window.open()` calls inside the embedded page (e.g., a login popup
from a third-party auth provider). Without it, popups are silently blocked.

When a popup opens, it creates a new `BrowserWindow` managed by the main
process. The main process's `setWindowOpenHandler` (from the shell UI
BrowserWindow) does NOT intercept these — only the `setWindowOpenHandler` on
the webview's own WebContents would.

---

## 18. Data Flow Diagrams

### Full component data flow

```
                         App Component
                         ┌─────────────────────────────────────────┐
                         │                                         │
  User action            │  REACT STATE                            │
  ──────────             │  tabs[]  activeId  bar                  │
                         │     │       │       │                   │
  Click Back ────────────┼──►  │       │       │                   │
  goBack()               │     │       │       │                   │
  wvs[activeRef].goBack()│     │       │       │                   │
        │                │     ▼       ▼       ▼                   │
        │                │  ┌──────────────────────────────────┐   │
        │                │  │         JSX Template             │   │
        │                │  │                                  │   │
        │                │  │  Tab bar  ← tabs[]               │   │
        │                │  │  Nav bar  ← bar, activeTab       │   │
        │                │  │  Webviews ← tabs[], activeId     │   │
        │                │  └──────────────────────────────────┘   │
        │                │            │                            │
        │                └────────────┼────────────────────────────┘
        │                             │ React renders DOM
        ▼                             ▼
  <webview>.goBack()          <webview display:flex|none>
        │                             │
        ▼                             │
  Chromium loads prev page            │
        │                             │
        ├──► did-navigate ────────────┼──► setBar(url)
        ├──► page-title-updated ──────┼──► setTabs(title)
        ├──► page-favicon-updated ────┼──► setTabs(favicon)
        ├──► did-start-loading ───────┼──► setTabs(loading:true)
        └──► did-stop-loading ────────┼──► setTabs(loading:false)
```

### Cross-process communication map

```
MAIN PROCESS                    RENDERER PROCESS              WEBVIEW PROCESS
(Node.js)                       (React + Chromium)            (Chromium, isolated)
┌──────────────────┐            ┌──────────────────────┐      ┌────────────────────┐
│                  │            │                      │      │                    │
│  BrowserWindow   │            │  App.jsx             │      │  google.com        │
│  creates the     │            │  React state         │      │  github.com        │
│  window          │   loads    │  Tab bar + Nav bar   │      │  (whatever URL)    │
│                  │ ─────────► │                      │      │                    │
│  webPreferences: │            │  <webview>           │      │                    │
│  webviewTag:true │            │    ┌─────────────┐   │      │                    │
│                  │            │    │             │ creates  │                    │
│                  │            │    │  Electron   │ ──────── ►                    │
│                  │            │    │  webview    │   │      │                    │
│                  │            │    │  element    │ ◄──────── DOM events          │
│                  │            │    └─────────────┘   │      │ did-navigate       │
│                  │            │         ▲             │      │ page-title-updated │
│                  │            │         │ ref         │      │ did-start-loading  │
│                  │            │         │ callback    │      │ etc.               │
│                  │            │    wvs.current[id]    │      │                    │
│                  │            │    .loadURL()         │      │                    │
└──────────────────┘            └──────────────────────┘      └────────────────────┘
```

---

## 19. Common Pitfalls Explained

### Pitfall 1: Double event listeners

**Symptom:** Tab title updates twice for every page load. Navigation events fire
multiple times.

**Cause:** The `ref` callback `el => el && setup(tab.id, el)` fires every time
React re-renders (every state change causes a re-render). Without a guard, you'd
call `el.addEventListener(...)` on every render.

**Solution in this code:**
```javascript
const setup = useCallback((id, el) => {
  if (!el || inited.current.has(id)) return  // ← guard
  inited.current.add(id)
  // ... attach listeners
}, [])
```
`inited` is a `Set`. `.has(id)` returns false only the first time for each tab.

---

### Pitfall 2: Address bar update loop

**Symptom:** Webview keeps reloading indefinitely.

**Cause:** Updating `tabs[].src` in state from `did-navigate` causes React to
re-render the `<webview src={newUrl}>`, which triggers another navigation,
which fires `did-navigate` again, and so on.

**Solution:** Only set `bar` (the address input display value) from `did-navigate`.
Never update `tab.src`. The webview navigates itself after a `loadURL()` call —
React does not need to track it.

---

### Pitfall 3: Stale active tab ID in event listeners

**Symptom:** Switching tabs causes the address bar to show the previous tab's URL,
or navigation in Tab B updates Tab A's address bar.

**Cause:** Event listeners close over `activeId` at the time they were attached.
After switching tabs, `activeId` has changed but the old listeners don't know.

**Solution:** Read `activeRef.current` instead of `activeId` inside all event
listeners. `activeRef.current` is always the latest value because `switchTo()`
updates it synchronously before React re-renders.

---

### Pitfall 4: webview not displaying

**Symptom:** `<webview>` renders but shows nothing.

**Most common causes:**
1. `webviewTag: true` not set in `BrowserWindow.webPreferences` — the element
   renders as an unknown HTML tag (effectively invisible).
2. Missing explicit `width` and `height` styles — webview has no intrinsic size.
3. The parent container has `height: 0` — check flex layout.

---

### Pitfall 5: "show: false" window never appears

**Symptom:** App launches but no window is visible.

**Cause:** Using `show: false` without listening to `ready-to-show`.

**Solution:**
```javascript
mainWindow.on('ready-to-show', () => mainWindow.show())
```

---

## 20. Glossary

| Term | Definition |
|---|---|
| **BrowserWindow** | An Electron class that creates a native OS window. Each window has its own renderer process. |
| **contextBridge** | Electron API for safely passing data from the preload script to the renderer, without exposing Node.js internals. |
| **contextIsolation** | A `webPreferences` flag. When true, the preload and renderer run in separate JavaScript worlds — the renderer cannot access Node globals even if the preload has them. |
| **did-navigate** | A `<webview>` DOM event. Fires when a full-page navigation completes (following a link, calling `loadURL()`, or a server redirect). |
| **did-navigate-in-page** | A `<webview>` DOM event. Fires for in-page navigations: `history.pushState()`, `location.hash` changes, SPA route transitions. No network request is made. |
| **electron-builder** | A tool that packages an Electron app into distributable installers (.exe, .dmg, .AppImage). |
| **electron-vite** | A build tool that applies Vite to all three Electron entry points (main, preload, renderer) in one command. Enables HMR for the renderer. |
| **externalizeDepsPlugin** | An electron-vite plugin that tells Vite NOT to bundle `node_modules` for the main/preload entries. Node.js can `require()` them at runtime, making the bundle smaller. |
| **HMR (Hot Module Replacement)** | A Vite/webpack feature. When you save a `.jsx` or `.css` file, only the changed module is swapped in the running app — no full page reload. React state is preserved. |
| **IPC (Inter-Process Communication)** | How the main process and renderer process send messages to each other. Uses `ipcMain.handle()` / `ipcRenderer.invoke()`. Not actively used in this app. |
| **Main process** | The Node.js process that starts when Electron launches. Has full OS access. Creates windows and manages the app lifecycle. |
| **nodeIntegration** | A `webPreferences` flag. When false (the secure default), renderer JS cannot `require()` Node.js modules. |
| **Preload script** | A JavaScript file that runs before the renderer's code, with access to both Node.js and the DOM. Used to bridge APIs safely. |
| **Renderer process** | A Chromium process that renders the HTML/CSS/JS for one BrowserWindow. Where your React app runs. |
| **sandbox** | A `webPreferences` flag. When true, the preload script is also sandboxed (no Node.js). Set to false here so the preload can use `@electron-toolkit/preload`. |
| **stale closure** | A bug in React/JS where a function captures an outdated value of a variable. Common in event listeners and `useCallback`. Solved with `useRef`. |
| **useCallback** | A React hook that memoizes a function reference. Returns the same function object between renders unless dependencies change. Prevents unnecessary re-renders of children that receive the function as a prop. |
| **useEffect** | A React hook for side effects (DOM manipulation, event listeners, subscriptions). Runs after render. Returns an optional cleanup function. |
| **useRef** | A React hook that returns a mutable `{ current: value }` object. Mutations do not trigger re-renders. Used for DOM element references and to escape stale closures. |
| **useState** | A React hook that returns `[value, setter]`. Calling the setter schedules a re-render with the new value. |
| **webview** | A custom Electron HTML element that embeds an isolated Chromium process inside a renderer. Requires `webviewTag: true`. |
| **webviewTag** | A `webPreferences` flag. Must be `true` for `<webview>` elements to work in the renderer. |
