// Runs the real page in headless Chrome over the DevTools protocol, with no npm packages.
// The page is served from the project folder, uses the fake Supabase, and has no internet access.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, TESTS } from './project.js';

const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => p && fs.existsSync(p));
export const hasChrome = !!CHROME;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const FAKE = ['clock.js', 'fake-supabase.js'].map((f) => fs.readFileSync(path.join(TESTS, 'helpers', f), 'utf8')).join('\n');
const sleep = (ms) => {
  // Waits for a number of milliseconds.
  return new Promise((r) => setTimeout(r, ms));
};
const within = (ms, what, promise) => {
  // Waits for a promise, but fails with a clear message if it takes longer than "ms".
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what} took over ${ms / 1000}s`)), ms); })])
    .finally(() => clearTimeout(timer));
};

const launch = async () => {
  // Start Chrome and connect to it. Rejects (and cleans up) if it freezes on the way.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-chrome-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--window-size=1300,900',
    '--use-mock-keychain', '--password-store=basic', // never wait for the macOS Keychain
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    // Chrome can't start its own sandbox inside the one run.sh sets up. It only opens our local page.
    ...(process.env.PP_SANDBOXED ? ['--no-sandbox'] : []), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const gone = new Promise((r) => { chrome.on('exit', r); chrome.on('error', r); });
  const stop = async () => {
    // Closes Chrome, by force if it does not react, and deletes its temporary profile.
    chrome.kill();
    await within(3000, 'Closing Chrome', gone).catch(() => { chrome.kill('SIGKILL'); return gone; });
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    const url = await within(10000, 'Starting Chrome', new Promise((resolve, reject) => {
      let err = '';
      chrome.stderr.on('data', (d) => {
        err += d;
        const m = err.match(/DevTools listening on (ws:\S+)/);
        if (m) resolve(m[1]);
      });
      gone.then(() => reject(new Error(`Chrome exited: ${err}`)));
    }));
    const ws = new WebSocket(url);
    await within(5000, 'Connecting to Chrome', new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('Could not connect to Chrome')); }));
    return { ws, stop };
  } catch (e) {
    await stop();
    throw e;
  }
};

export const startBrowser = async () => {
  // Serves the project locally and starts Chrome, retrying if it freezes. Returns { open, stop }.
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, rel === '/' ? 'index.html' : rel);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  let started;
  for (let attempt = 1; !started; attempt++) {
    try { started = await launch(); } catch (e) {
      if (attempt === 3) { server.close(); throw e; }
      console.error(`${e.message}; trying again`);
    }
  }
  const { ws, stop } = started;
  let next = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return listeners.forEach((fn) => fn(m));
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    m.error ? w.reject(new Error(`${w.method}: ${m.error.message}`)) : w.resolve(m.result);
  };
  const send = (method, params = {}, sessionId) => {
    // Sends a DevTools command and resolves with its result.
    return within(15000, method, new Promise((resolve, reject) => {
      waiting.set(++next, { resolve, reject, method });
      ws.send(JSON.stringify({ id: next, method, params, sessionId }));
    }));
  };

  const open = async (seed = {}, { search = '', storage = {} } = {}) => {
    // Open the app in a fresh, private window. seed = { user, projects, items, fail }.
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, width: 1300, height: 900 });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => {
      // Sends a DevTools command to this page.
      return send(method, params, sessionId);
    };
    const errors = [];
    const onEvent = (m) => {
      // Collects script errors thrown on this page.
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    listeners.add(onEvent);
    await cdp('Runtime.enable');
    await cdp('Page.enable');
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source:
      `window.__seed = ${JSON.stringify(seed)};
       for (const [k, v] of Object.entries(${JSON.stringify(storage)})) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
       ${FAKE}` });

    const page = {
      errors, origin,
      async eval(fn, ...args) {
        // Run a function in the page and return its (plain) result.
        const r = await cdp('Runtime.evaluate', {
          expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true,
        });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      },
      async waitFor(fn, ...args) {
        // Repeats a function in the page until its result is truthy, and returns that. Fails after 5 seconds.
        const end = Date.now() + 5000;
        while (Date.now() < end) {
          const v = await page.eval(fn, ...args);
          if (v) return v;
          await sleep(20);
        }
        throw new Error(`Timed out waiting for ${fn} ${JSON.stringify(args)}`);
      },
      skip: (ms) => {
        // Lets the app live through "ms" at once: typing pauses, retries and polling (see clock.js).
        return page.eval((n) => clock.skip(n), ms);
      },
      async until(fn, ...args) {
        // Like waitFor, but skips the app's own waiting: 100 ms per look, for up to 2 minutes of app time.
        for (let i = 0; i < 1200; i++) {
          const v = await page.eval(fn, ...args);
          if (v) return v;
          await page.skip(100);
        }
        throw new Error(`Never happened: ${fn} ${JSON.stringify(args)}`);
      },
      text: (sel) => {
        // Returns the visible text of an element, or null.
        return page.eval((s) => document.querySelector(s)?.innerText ?? null, sel);
      },
      texts: (sel) => {
        // Returns the visible text of every matching element.
        return page.eval((s) => [...document.querySelectorAll(s)].map((e) => e.innerText.trim()), sel);
      },
      visible: (sel) => {
        // Tells whether an element is on screen.
        return page.eval((s) => !!document.querySelector(s)?.checkVisibility({ visibilityProperty: true }), sel);
      },
      async click(sel, { text = null, count = 1 } = {}) {
        // Real mouse click in the middle of an element. Pick by text with { text }.
        const at = await page.waitFor((s, t) => {
          const e = [...document.querySelectorAll(s)].find((x) => x.checkVisibility({ visibilityProperty: true }) && (t === null || x.innerText.includes(t)));
          if (!e) return null;
          e.scrollIntoView({ block: 'nearest' });
          const r = e.getBoundingClientRect();
          const x = r.x + r.width / 2;
          const y = r.y + r.height / 2;
          const top = document.elementFromPoint(x, y);
          return top && (e.contains(top) || top.contains(e)) ? { x, y } : null;
        }, sel, text);
        for (let c = 1; c <= count; c++) {
          await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: c });
          await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: c });
        }
      },
      type: (text) => {
        // Types text at the cursor.
        return cdp('Input.insertText', { text });
      },
      async press(key, { ctrl = false, shift = false } = {}) {
        // Press a key, e.g. press('Enter') or press('z', { ctrl: true }).
        const codes = { Enter: 13, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, F2: 113, z: 90 };
        const params = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: codes[key], modifiers: (ctrl ? 2 : 0) + (shift ? 8 : 0) };
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r' } : {}) });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
      },
      async close() {
        // Closes the page and its private window.
        listeners.delete(onEvent);
        await send('Target.disposeBrowserContext', { browserContextId });
      },
    };
    await cdp('Page.navigate', { url: `${origin}/${search}` });
    await page.waitFor(() => document.readyState === 'complete' && !!document.querySelector('#loading')?.hidden);
    return page;
  };

  return {
    open,
    async stop() {
      // Closes Chrome and the page server.
      ws.close();
      await stop();
      server.closeAllConnections();
      server.close();
    },
  };
};

export const browserSuite = ({ after }) => {
  // One browser for everything that shares the result, started by the first test that needs it. Call it
  // at the top of a file. `use(seed, opts, fn)` opens a page and checks it had no script errors.
  let browser = null;
  after(async () => { await (await browser?.catch(() => null))?.stop(); });
  return async (seed, opts, fn) => {
    browser ||= startBrowser();
    const page = await (await browser).open(seed, opts);
    try {
      await fn(page);
      if (page.errors.length) throw new Error(`Script errors on the page:\n${page.errors.join('\n')}`);
    } finally {
      await page.close();
    }
  };
};
