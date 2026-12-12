'use strict';
// Actual canvas controls + transaction fault injection + refresh recovery.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const [url, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
(async () => {
 const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1', executablePath: process.env.CHROME_EXE,
  args: ['--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'] });
 // Durability faults exercise the real 410x230 canvas and IndexedDB contract.
 // Keep software rendering from consuming the verifier's unchanged 18 s window;
 // input coordinates below still scale from the actual visible canvas rectangle.
 const context = await browser.newContext({ viewport: { width: 640, height: 360 }, serviceWorkers: 'block' });
 await context.addInitScript(() => {
  const put = IDBObjectStore.prototype.put;
  window.__nativeIDBPut = put;
  IDBObjectStore.prototype.put = function (...args) {
   if (window.saveFault === 'quota') throw new DOMException('Injected full storage', 'QuotaExceededError');
   const request = put.apply(this, args);
   if (window.saveFault === 'abort') this.transaction.abort();
   return request;
  };
 });
 const runStarted = Date.now();
 const lines = [], rects = {}, report = { checks: [] };
 async function screenshot(name) {
  if (process.env.E2E_SCREENSHOTS !== 'none') await page.screenshot({ path: path.join(out, name) });
 }
 let page = await context.newPage();
 let carry, canvas, camp, recovery;
 function observe() { page.on('console', m => {
  const t = m.text(); lines.push(t);
  if (t.startsWith('[loadout] ')) carry = JSON.parse(t.slice(10));
  if (t.startsWith('[camp] ')) camp = JSON.parse(t.slice(7));
  if (t.startsWith('[save-recovery] ')) recovery = JSON.parse(t.slice(16));
  const r = t.match(/rect (\S+) id=(\d+) text="([^"]*)" x=([\d.-]+) y=([\d.-]+) w=([\d.-]+) h=([\d.-]+) cx=([\d.-]+) cy=([\d.-]+) on_screen=(true|false)/);
  if (r) rects[r[1]] = { id: r[2], x: +r[8], y: +r[9], visible: r[10] === 'true', text: r[3] };
 });
 page.on('pageerror', e => lines.push('PAGEERROR ' + e.message)); }
 observe();
 async function until(fn, label, ms = 60000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw Error('timeout: ' + label); await page.waitForTimeout(100); }
 }
 async function click(tag) {
  await until(() => rects[tag]?.visible, tag);
  // A pending leave creates its failure controls only after confirmation
  // fails. Never click rectangles retained from the previous session.
  if (tag === 'leave-entry') {
   for (const key of Object.keys(rects)) if (key.startsWith('save-')) delete rects[key];
  }
  const r = rects[tag], scale = Math.min(canvas.width / 410, canvas.height / 230);
  await page.mouse.click(canvas.x + (canvas.width - 410 * scale) / 2 + r.x * scale,
   canvas.y + (canvas.height - 230 * scale) / 2 + r.y * scale);
  await page.waitForTimeout(500);
 }
 function check(ok, title) { assert(ok, title); report.checks.push(title); console.log('PASS ' + title); }
 function dialogCount() { return lines.filter(t => t.startsWith('[save-dialog] opened')).length; }
 async function leaveCamp() {
  await click('camp-settings-button');
  delete rects['menu-start-button'];
  await click('leave-entry');
 }
 async function returned() {
  await until(() => rects['menu-start-button']?.visible, 'returned main menu');
 }
 async function holdConfirmation(slowVisibilityDelayMs = 0) {
  await page.evaluate(slowVisibilityDelayMs => {
   window.leaveConfirmations = [];
   window.towdownSave.diagnosticsEnabled = true;
   const verify = window.towdownSave.verify;
   window.leaveVerifier = verify;
   window.towdownSave.verify = function (path, text, revision, callback) {
    const started = performance.now(), traceStart = window.towdownSave.diagnostics.length;
    const observation = { reads: [], expected_hash: null, done: false };
    const hashBytes = bytes => {
     let hash = 0x811c9dc5;
     for (const byte of bytes) { hash ^= byte; hash = Math.imul(hash, 0x01000193); }
     return (hash >>> 0).toString(16).padStart(8, '0');
    };
    observation.expected_hash = hashBytes(new TextEncoder().encode(text));
    const independentRead = async () => {
     const openStarted = performance.now();
     const entry = { started_at: new Date().toISOString(), elapsed_ms: openStarted - started, phase: 'open-start' };
     observation.reads.push(entry);
     let db;
     try {
      db = await new Promise((resolve, reject) => {
       const request = indexedDB.open('/userfs');
       request.onsuccess = () => resolve(request.result);
       request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
       request.onblocked = () => reject(new Error('IndexedDB open blocked'));
      });
      entry.phase = 'read-start'; entry.connection_name = db.name; entry.connection_version = db.version;
      if (!db.objectStoreNames.contains('FILE_DATA')) throw new Error('FILE_DATA missing');
      const result = await new Promise((resolve, reject) => {
       const tx = db.transaction('FILE_DATA', 'readonly');
       const request = tx.objectStore('FILE_DATA').get(path);
       let row;
       request.onsuccess = () => { row = request.result; };
       request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
       tx.oncomplete = () => resolve(row);
       tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
       tx.onerror = () => { entry.transaction_error = String(tx.error || ''); };
      });
      if (result) {
       const bytes = result.contents instanceof Uint8Array ? result.contents : new Uint8Array(result.contents);
       entry.row_hash = hashBytes(bytes); entry.row_bytes = bytes.length;
       entry.match = new TextDecoder().decode(bytes) === text;
       entry.row_observed_at = new Date().toISOString();
      } else { entry.row_hash = null; entry.match = false; }
      entry.phase = 'transaction-complete';
     } catch (error) { entry.phase = 'error'; entry.error = String(error); }
     finally { if (db) db.close(); entry.completed_at = new Date().toISOString(); entry.duration_ms = performance.now() - openStarted; }
    };
    const commitSlowSnapshot = async () => {
     const commitStarted = performance.now();
     window.towdownSave.record('slow-fixture-commit-start', { verifier_elapsed_ms: commitStarted - started });
     let db;
     try {
      db = await new Promise((resolve, reject) => {
       const request = indexedDB.open('/userfs');
       request.onsuccess = () => resolve(request.result);
       request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
       request.onblocked = () => reject(new Error('IndexedDB open blocked'));
      });
      const tx = db.transaction('FILE_DATA', 'readwrite'), store = tx.objectStore('FILE_DATA');
      const request = store.get(path);
      request.onsuccess = () => {
       if (!request.result) { tx.abort(); return; }
       const row = Object.assign({}, request.result);
       row.contents = new TextEncoder().encode(text);
       row.timestamp = new Date();
       window.__nativeIDBPut.call(store, row, path);
      };
      request.onerror = () => tx.abort();
      await new Promise((resolve, reject) => {
       tx.oncomplete = resolve;
       tx.onabort = () => reject(tx.error || new Error('slow fixture commit aborted'));
       tx.onerror = () => {};
      });
      window.towdownSave.record('slow-fixture-commit-complete', { verifier_elapsed_ms: performance.now() - started,
       transaction_elapsed_ms: performance.now() - commitStarted, path });
      window.saveFault = '';
     } catch (error) {
      window.towdownSave.record('slow-fixture-commit-error', { verifier_elapsed_ms: performance.now() - started, error: String(error) });
     } finally { if (db) db.close(); }
    };
    const monitor = (async () => {
     const deadline = performance.now() + 30000;
     if (slowVisibilityDelayMs > 0) {
      while (!observation.done && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
      if (observation.done) await independentRead();
      return;
     }
     while (!observation.done && performance.now() < deadline) {
      await independentRead();
      if (!observation.done) await new Promise(resolve => setTimeout(resolve, 100));
     }
    })();
    const result = verify.call(this, path, text, revision, (...args) => {
     observation.done = true;
     window.leaveConfirmations.push({ args, callback_received_at: new Date().toISOString(), callback_elapsed_ms: performance.now() - started,
      trace_start: traceStart, observation, monitor, release: () => callback(...args) });
    });
    if (slowVisibilityDelayMs > 0) {
     window.towdownSave.record('slow-fixture-commit-scheduled', { delay_ms: slowVisibilityDelayMs });
     // Schedule the fault's real write inside the slow confirmation window.
     // A 7 s timer alone can correctly confirm before the asserted 10 s floor.
     // This anchor follows verify.call, so its clock starts after the verifier.
     const commitNotBefore = performance.now() + 10000;
     const commitInGrace = () => {
      const remaining = commitNotBefore - performance.now();
      if (remaining > 0) {
       window.towdownSave.record('slow-fixture-commit-wait', { remaining_ms: remaining, minimum_delay_ms: 10000 });
       window.setTimeout(commitInGrace, Math.ceil(remaining));
       return;
      }
      commitSlowSnapshot();
     };
     window.setTimeout(commitInGrace, slowVisibilityDelayMs);
    }
    return result;
   };
   if (slowVisibilityDelayMs > 0) {
    window.saveFault = 'abort';
   }
  }, slowVisibilityDelayMs);
 }
 async function releaseConfirmation() {
  await page.waitForFunction(() => window.leaveConfirmations.length === 1);
  const diagnostic = await page.evaluate(async () => {
   const confirmation = window.leaveConfirmations[0];
   await confirmation.monitor;
   return {
    callback: { revision: confirmation.args[0], success: confirmation.args[1], reason: confirmation.args[2],
     callback_received_at: confirmation.callback_received_at, elapsed_ms: confirmation.callback_elapsed_ms },
    verifier: window.towdownSave.diagnostics.slice(confirmation.trace_start),
    independent_connection: confirmation.observation
   };
  });
  (report.durableConfirmations ||= []).push(diagnostic);
  fs.writeFileSync(path.join(out, 'durable-confirmation-' + report.durableConfirmations.length + '.json'), JSON.stringify(diagnostic, null, 2));
  const fixtureDelay = diagnostic.verifier.find(event => event.event === 'slow-fixture-commit-scheduled')?.delay_ms;
  if (fixtureDelay === 7000) {
   const expectedHash = diagnostic.verifier.find(event => event.event === 'verify-start')?.expected_hash;
   const oldRows = diagnostic.verifier.filter(event => event.event === 'row-hash' && event.elapsed_ms < 8000);
   const slowPath = diagnostic.verifier.find(event => event.event === 'verify-slow-path');
   const match = diagnostic.verifier.find(event => event.event === 'verify-match');
   const verifyStart = diagnostic.verifier.find(event => event.event === 'verify-start');
   const fixtureCommit = diagnostic.verifier.find(event => event.event === 'slow-fixture-commit-complete');
   const independentMatch = diagnostic.independent_connection.reads.find(event => event.match && event.row_hash === expectedHash);
   check(diagnostic.callback.success && diagnostic.callback.elapsed_ms >= 10000 && diagnostic.callback.elapsed_ms < 18000,
    'slow-visibility fixture receives no early failure and succeeds before the 18 s hard limit');
   check(oldRows.length > 0 && oldRows.every(event => !event.match && event.row_hash !== expectedHash),
    'slow-visibility verifier sees only the previous durable snapshot during the first 8 s');
   check(slowPath?.fast_deadline_ms === 8000 && slowPath.grace_ms === 10000,
    'slow-visibility verifier enters its recorded 10 s grace after the 8 s fast window');
   check(fixtureDelay === 7000 && fixtureCommit && fixtureCommit.verifier_elapsed_ms >= 8000 && fixtureCommit.verifier_elapsed_ms < 18000,
    'slow-visibility fixture commits the expected row in a real IndexedDB transaction after 8 s');
   check(match && match.elapsed_ms >= 10000 && match.elapsed_ms < 18000 && match.expected_hash === expectedHash,
    'slow-visibility grace polls the real expected IndexedDB bytes before the 18 s hard limit');
   check(independentMatch,
    'slow-visibility fixture independently observes the committed expected IndexedDB bytes');
  }
  const callbackSucceeded = await page.evaluate(() => window.leaveConfirmations[0].args[1] === true);
  await page.evaluate(() => {
   window.towdownSave.diagnosticsEnabled = false;
   window.towdownSave.verify = window.leaveVerifier;
   window.leaveConfirmations.shift().release();
  });
  if (!callbackSucceeded) await until(() => carry?.saved === false && /未确认|不可用|失败/.test(carry?.message || ''), 'terminal confirmation failure', 5000);
  check(callbackSucceeded, 'leave waits for a real successful IndexedDB commit');
 }
 async function start() {
  await page.waitForFunction(() => window.__dontStopState?.outcome === 'game-reported-ready'
   && document.getElementById('frame')?.style.display === 'none');
  await until(() => rects['menu-start-button']?.visible, 'menu');
  canvas = await page.locator('canvas').boundingBox();
  const inputStart = lines.length;
  carry = null; camp = null;
  await click('menu-start-button');
  await until(() => lines.slice(inputStart).includes('[leave] menu start button pressed (game_start=false)') && carry, 'accepted Start and new camp state');
 }
 async function reload(beforeStart) {
  for (const key of Object.keys(rects)) delete rects[key]; carry = null; camp = null; recovery = null;
  await page.reload(); if (beforeStart) await beforeStart(); await start(); await settleStartupSave();
 }
 async function settleStartupSave() {
  // The nominal purchase test starts after startup's own save has settled.
  // Otherwise a slow renderer makes two different transactions overlap and
  // tests a startup-sync race instead of post-recovery purchasing.
  await until(() => carry?.saved || /不可用|未确认|失败/.test(carry?.message || ''), 'startup save result');
  if (!carry.saved) {
   const gold = carry.gold, owned = [...carry.owned], slots = [...carry.slots];
   (report.startupConfirmationFailures ||= []).push({ message: carry.message, disk: await disk(), carry });
   check(await page.evaluate(() => window.towdownSave.dirty), 'startup confirmation failure retains the unload guard');
   await click('camp-save-retry');
   await until(() => carry?.saved, 'startup save retry');
   check(carry.gold === gold && JSON.stringify(carry.owned) === JSON.stringify(owned) && JSON.stringify(carry.slots) === JSON.stringify(slots),
    'startup save retry confirms without charging or changing restored state');
  }
 }
 async function select(id) {
  const tag = 'camp-entry-' + id, previous = rects[tag]?.id;
  await click('camp-search-box'); await page.keyboard.press('Control+A'); await page.keyboard.type(String(id));
  // render() replaces list controls after text_changed. A retained rectangle
  // from the old list can be visible but point to a different row after filtering.
  await until(() => camp?.order[0] === String(id) && rects[tag]?.visible && rects[tag].id !== previous
   && rects[tag].y > rects['camp-search-box'].y, 'filtered control layout ' + id);
  await click(tag);
 }
 async function disk() {
  return page.evaluate(async () => {
   const db = await new Promise((resolve, reject) => { const q = indexedDB.open('/userfs'); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error); });
   try {
    const row = await new Promise((resolve, reject) => {
     const tx = db.transaction('FILE_DATA'); const q = tx.objectStore('FILE_DATA').get('/userfs/TowDownGame/camp-v1.json');
     let result; q.onsuccess = () => result = q.result; tx.oncomplete = () => resolve(result); tx.onabort = () => reject(tx.error);
    });
    return row ? JSON.parse(new TextDecoder().decode(row.contents)) : null;
   } finally { db.close(); }
  });
 }
 try {
  await page.goto(url + '?probe=1'); await start();
  await settleStartupSave();
  const initial = await disk(); check(initial && initial.weapons.length === 0, 'initial snapshot is committed in IndexedDB');
  let dialogs = dialogCount(), revision = recovery.revision;
  await leaveCamp(); await returned();
  check(dialogCount() === dialogs, 'Home no edits returns with zero SaveDialog creations');
  check(recovery.revision === revision, 'durable Home return creates no new revision');
  await holdConfirmation(); await start();
  await page.waitForFunction(() => window.leaveConfirmations.length === 1);
  await until(() => recovery?.dirty, 'startup confirmation pending');
  revision = recovery.revision; dialogs = dialogCount();
  await leaveCamp();
  check(dialogCount() === dialogs && recovery.revision === revision && !rects['menu-start-button'],
   'pending Home return stays silent and reuses the submitted revision');
  await page.keyboard.press('Escape'); await page.keyboard.press('Enter');
  check(dialogCount() === dialogs && recovery.revision === revision && !rects['menu-start-button'],
   'pending leave blocks keyboard dismissal and duplicate exit');
  check(await page.evaluate(() => window.towdownSave.dirty), 'pending leave preserves beforeunload protection');
  await releaseConfirmation(); await returned();
  check(dialogCount() === dialogs, 'pending Home confirmation returns without a Dialog flash');
  await start(); await settleStartupSave();
  await select(0); await holdConfirmation();
  await click('camp-action-0');
  await until(() => carry?.owned.includes(0) && !carry.saved, 'purchased snapshot pending');
  const purchasedGold = carry.gold;
  dialogs = dialogCount(); revision = recovery.revision;
  await leaveCamp();
  check(dialogCount() === dialogs && recovery.revision === revision, 'immediate post-purchase leave does not flash or resubmit');
  await releaseConfirmation(); await returned();
  const purchasedDisk = await disk();
  check(purchasedDisk.gold === purchasedGold && purchasedDisk.weapons.some(w => +w.id === 0)
   && dialogCount() === dialogs, 'purchase is durable before returning to the main menu');
  for (const id of [3, 4]) {
   await start(); await settleStartupSave(); await select(id); await holdConfirmation(id === 3 ? 7000 : 0);
   await click('camp-action-0');
   await until(() => carry?.owned.includes(id) && !carry.saved, 'repeated purchased snapshot pending ' + id);
   const cycleGold = carry.gold; dialogs = dialogCount(); revision = recovery.revision;
   await leaveCamp();
   check(dialogCount() === dialogs && recovery.revision === revision, 'immediate post-purchase leave stays pending for weapon ' + id);
   await releaseConfirmation(); await returned();
   if (id === 3) check(!(await page.evaluate(() => window.towdownSave.dirty)),
    'slow-path durable success clears the dirty and beforeunload guard');
   const cycleDisk = await disk();
   check(cycleDisk.gold === cycleGold && cycleDisk.weapons.some(w => +w.id === id),
    'weapon ' + id + ' purchase is committed before immediate return');
  }
  await start(); await settleStartupSave(); await select(2);
  const timeoutTraceStart = await page.evaluate(() => {
   window.towdownSave.diagnosticsEnabled = true;
   window.saveFault = 'abort';
   return window.towdownSave.diagnostics.length;
  });
  await click('camp-action-0');
  await until(() => carry?.owned.includes(2) && !carry.saved, 'never-submitted purchase pending');
  const timeoutRevision = recovery.revision;
  await leaveCamp();
  check(await page.evaluate(() => window.towdownSave.dirty), 'never-submitted snapshot stays dirty during pending leave');
  await until(() => carry?.saved === false && /未确认/.test(carry?.message || ''), '18-second durable hard timeout', 30000);
  const timeoutEvidence = await page.evaluate(({ start, revision }) => {
   const events = window.towdownSave.diagnostics.slice(start).filter(event => event.revision === revision);
   return { revision, events, expectedHash: events.find(event => event.event === 'verify-start')?.expected_hash };
  }, { start: timeoutTraceStart, revision: timeoutRevision });
  fs.writeFileSync(path.join(out, 'durable-hard-timeout.json'), JSON.stringify(timeoutEvidence, null, 2));
  const slowDeadline = timeoutEvidence.events.find(event => event.event === 'verify-slow-path');
  const hardDeadline = timeoutEvidence.events.find(event => event.event === 'verify-timeout');
  const terminalCallback = timeoutEvidence.events.find(event => event.event === 'verify-callback');
  check(slowDeadline?.fast_deadline_ms === 8000 && hardDeadline?.total_deadline_ms === 18000,
   'never-submitted snapshot passes the 8-second fast window and reaches the 18-second hard timeout');
  check(terminalCallback?.success === false && terminalCallback.elapsed_ms >= 18000
   && terminalCallback.reason.includes('未确认') && !timeoutEvidence.events.some(event => event.event === 'verify-match'),
   'never-submitted snapshot fails at the bounded hard timeout without a successful confirmation');
  check(await page.evaluate(() => window.towdownSave.dirty), '18-second hard timeout retains dirty and beforeunload protection');
  check(!(await disk()).weapons.some(weapon => +weapon.id === 2), 'never-submitted purchase never appears in durable IndexedDB');
  await page.evaluate(() => { window.towdownSave.diagnosticsEnabled = false; window.saveFault = ''; });
  await until(() => recovery?.dialog && rects['save-discard']?.visible, 'hard-timeout protection actions');
  await click('save-discard'); await start();
  check(!carry.owned.includes(2) && [0, 3, 4].every(id => carry.owned.includes(id)),
   'discard after the hard timeout restores every previously committed weapon');
  await settleStartupSave();
  check(!recovery.blocked && !recovery.dialog && !recovery.dirty,
   'discard completes the predecessor recovery before the next startup save');
  for (const [fault, id] of [['abort', 1], ['quota', 6]]) {
   await select(id); await page.evaluate(f => window.saveFault = f, fault);
   await click('camp-action-0');
   await until(() => carry?.owned.includes(id) && carry.saved === false, 'unsaved purchase');
   const paid = carry.gold;
   if (fault === 'abort') {
    dialogs = dialogCount();
    await leaveCamp();
    check(dialogCount() === dialogs, 'failed transaction leave does not show Dialog while confirmation is pending');
   }
   // Timer delivery and Godot's visible callback need not have completed at a
   // fixed wall-clock sleep on a software-rendered runner. Observe the actual
   // terminal failure before checking it; keep all failure/disk assertions.
   await until(() => !carry.saved && /未确认|不可用|失败/.test(carry.message), fault + ' confirmation failure');
   check(carry.saved === false && /未确认|不可用|失败/.test(carry.message), fault + ': failure is visible and memory stays dirty');
   check(!(await disk()).weapons.some(w => +w.id === id), fault + ': old durable snapshot survives failed transaction');
   if (fault === 'abort') {
    await until(() => dialogCount() === dialogs + 1 && recovery?.dialog, 'terminal failure opens protection');
    await until(() => rects['save-discard']?.visible && rects['save-retry']?.visible, 'full failure actions');
    check(await page.evaluate(() => window.towdownSave.dirty), 'failed pending leave keeps the unload guard');
    await click('save-cancel');
    await until(() => !recovery.dialog, 'cancel failed leave');
    await page.keyboard.press('Escape');
   }
   await screenshot(fault + '-failed.png');
   await page.evaluate(() => window.saveFault = '');
   await click('camp-save-retry'); await until(() => carry?.saved === true, 'durable retry');
   check(carry.gold === paid, fault + ': retry never charges purchase again');
   check((await disk()).weapons.some(w => +w.id === id), fault + ': retry is actually committed');
   await reload();
   check(carry.owned.includes(id) && carry.slots.includes(id), fault + ': refresh restores ownership and loadout');
  }
  await select(2); await page.evaluate(() => window.saveFault = 'abort'); await click('camp-action-0');
  await until(() => carry?.owned.includes(2) && !carry.saved, 'discard test purchase');
  await until(() => !carry.saved && /未确认|不可用|失败/.test(carry.message), 'discard purchase confirmation failure');
  await click('camp-settings-button'); await click('leave-entry');
  delete rects['menu-start-button']; carry = null;
  await click('save-discard');
  await start();
  check(!carry.owned.includes(2) && carry.owned.includes(1) && carry.owned.includes(6), 'explicit discard returns to the committed loadout instead of pending MEMFS bytes');
  await page.evaluate(() => window.saveFault = '');
  await until(() => carry?.saved === true, 'post-discard durable save');
  const bytes = [123, 34, 120, 34, 58, 255, 0, 10];
  // Seed an ordinary corrupt main after the game has left the page. An active
  // journal whose candidate is externally replaced instead describes broken
  // transaction recovery, where the protected predecessor owns the export.
  const fixtureUrl = new URL('durable-save-fixture.html', url).href;
  await page.route(fixtureUrl, route => route.fulfill({contentType: 'text/html', body: '<!doctype html>'}));
  await page.goto(fixtureUrl);
  await page.evaluate(async data => {
   const main = '/userfs/TowDownGame/camp-v1.json';
   const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('/userfs');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('fixture IndexedDB open blocked'));
   });
   try {
    await new Promise((resolve, reject) => {
     const tx = db.transaction('FILE_DATA', 'readwrite'), store = tx.objectStore('FILE_DATA');
     const current = store.get(main), journal = store.get(main + '.recovery');
     const timestamp = new Date();
     current.onsuccess = () => {
      if (!current.result) { tx.abort(); return; }
      store.put({ ...current.result, contents: new Uint8Array(data), timestamp }, main);
     };
     journal.onsuccess = () => {
      if (!journal.result) return;
      const contents = new TextEncoder().encode(JSON.stringify({ version: 1, active: false }));
      store.put({ ...journal.result, contents, timestamp }, main + '.recovery');
     };
     tx.oncomplete = resolve;
     tx.onabort = () => reject(tx.error || new Error('corrupt fixture transaction aborted'));
    });
   } finally { db.close(); }
  }, bytes);
  await page.unroute(fixtureUrl);
  for (const key of Object.keys(rects)) delete rects[key]; carry = null; camp = null; recovery = null;
  // Probe rectangles can exist behind the loader. Corrupt recovery uses the
  // same real input-ready barrier as a healthy start, without awaiting a save.
  await page.goto(url + '?probe=1'); await start();
  await until(() => rects['save-export-original']?.visible, 'recovery dialog');
  const download = page.waitForEvent('download'); await click('save-export-original');
  const file = await download; const filename = path.join(out, file.suggestedFilename()); await file.saveAs(filename);
  check(fs.readFileSync(filename).equals(Buffer.from(bytes)), 'corrupt original download preserves every byte including invalid UTF-8');
  await screenshot('original-downloaded.png');
  await page.evaluate(() => window.saveFault = 'abort');
  const takeoverDownload = page.waitForEvent('download'); await click('save-create-new'); await takeoverDownload;
  await until(() => recovery?.pending === false && recovery.dialog && /未确认|不可用|失败/.test(carry?.message || ''), 'failed takeover confirmation');
  const afterFailure = page.waitForEvent('download'); await click('save-export-original');
  const restoredOriginal = await afterFailure, restoredPath = path.join(out, 'failed-takeover-original.json'); await restoredOriginal.saveAs(restoredPath);
  check(fs.readFileSync(restoredPath).equals(Buffer.from(bytes)), 'failed new-save takeover retains the corrupt original byte for byte');
  await until(() => recovery?.pending === false && recovery.dialog, 'failed recovery unlocks its dialog');
  await click('save-temporary'); await until(() => recovery?.dialog === false, 'failed recovery can be dismissed');
  await click('camp-talent-tab'); await select('T01');
  await until(() => camp?.selection === 'T01' && camp.rank === 0, 'prepare real T01 purchase control');
  await click('camp-save-retry'); await until(() => recovery?.dialog, 'retry opens recovery again');
  await page.evaluate(() => window.saveFault = '');
  // Hold delivery of a real successful IndexedDB confirmation. We neither fake
  // persistence nor invoke a game mutation: only the callback delivery is delayed.
  await page.evaluate(() => {
   window.recoveryConfirmations = [];
   const verify = window.towdownSave.verify;
   window.towdownSave.verify = function (path, text, revision, callback) {
    return verify.call(this, path, text, revision, (...args) => {
     window.recoveryConfirmations.push({ args, release: () => callback(...args) });
    });
   };
  });
  const retryDownload = page.waitForEvent('download'); await click('save-create-new'); await retryDownload;
  await page.waitForFunction(() => window.recoveryConfirmations.length === 1);
  await until(() => recovery?.pending && recovery.dialog && recovery.leave_disabled, 'pending transaction locks recovery exit');
  const pendingRevision = recovery.revision, pendingGold = carry.gold;
  check(await page.evaluate(() => window.recoveryConfirmations[0].args[1] === true), 'pending takeover has a real durable confirmation awaiting delivery');
  await click('save-temporary'); await page.keyboard.press('Escape');
  await click('camp-action-0'); await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);
  check(recovery.pending && recovery.dialog && recovery.leave_disabled && recovery.revision === pendingRevision,
   'DS-001 pending close and Escape cannot leave or replace recovery');
  check(camp.selection === 'T01' && camp.rank === 0 && carry.gold === pendingGold,
   'DS-001 pending real T01 purchase accepts no charge or rank change');
  check(await page.evaluate(() => window.towdownSave.dirty), 'DS-001 pending takeover retains the unload guard');
  await screenshot('ds001-pending-blocked.png');
  await page.evaluate(() => window.recoveryConfirmations.shift().release());
  await until(() => recovery?.pending === false && recovery.dialog === false, 'confirmation releases recovery');
  await until(() => carry?.saved === true && carry.owned.length === 0, 'confirmed new-save takeover');
  check(camp.rank === 0 && carry.gold === 9999, 'DS-001 completed takeover contains no overwritten accepted pending purchase');
  // Restore the original verifier for ordinary saving after this transaction.
  await reload(); await click('camp-talent-tab'); await select('T01');
  await until(() => camp?.selection === 'T01' && camp.rank === 0, 'confirmed fresh profile survives refresh');
  await click('camp-action-0'); await until(() => camp.rank === 1 && carry.saved, 'post-confirmation T01 purchase saves');
  const paidTalentGold = carry.gold, talentDisk = await disk();
  check(talentDisk.talents.T01 === 1 && talentDisk.gold === paidTalentGold,
   'DS-001 post-confirmation purchase is committed with its charge');
  let restoredTalentDisk;
  await reload(async () => { restoredTalentDisk = await disk(); }); await click('camp-talent-tab'); await select('T01');
  await until(() => camp?.selection === 'T01', 'reloaded confirmed purchase');
  // reload() already confirmed startup before these read-only UI operations.
  check(restoredTalentDisk.talents.T01 === 1 && restoredTalentDisk.gold === paidTalentGold
   && restoredTalentDisk.talent_payments.filter(p => p.id === 'T01').length === 1
   && camp.rank === 1 && carry.gold === Math.max(9999, paidTalentGold) && carry.owned.length === 0 && carry.saved,
   'DS-001 confirmed purchase survives a full reload without rollback or duplicate charge');
  await context.close();
  // No durable snapshot exists in these fresh contexts. The older discard test
  // above only covered rollback to an already committed file, so it could not
  // catch autoload talents leaking into the next session after explicit discard.
  for (const fault of ['unavailable', 'abort', 'quota']) {
   const blocked = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: 'block' });
   await blocked.addInitScript(kind => {
    if (kind === 'unavailable') {
     IDBFactory.prototype.open = () => { throw new DOMException('Injected storage disabled', 'SecurityError'); };
    } else {
     const put = IDBObjectStore.prototype.put;
     IDBObjectStore.prototype.put = function (...args) {
      if (kind === 'quota') throw new DOMException('Injected full storage', 'QuotaExceededError');
      const request = put.apply(this, args); this.transaction.abort(); return request;
     };
    }
   }, fault);
   const lineStart = lines.length;
   for (const key of Object.keys(rects)) delete rects[key]; carry = null; camp = null;
   page = await blocked.newPage(); observe();
   await page.goto(url + '?probe=1');
   await page.waitForFunction(() => window.__dontStopState?.outcome === 'game-reported-ready');
   await start();
   await until(() => carry?.saved === false && /不可用|未确认|失败/.test(carry.message), 'first-save failure');
   check(await page.evaluate(() => window.towdownSave.dirty), fault + ': failed first save keeps the unload guard');
   await click('camp-talent-tab');
   for (const id of ['T01', 'T07']) {
    await select(id); await until(() => camp?.selection === id, 'talent selection');
    check(camp.rank === 0, fault + ': fresh ' + id + ' starts at rank zero');
    await click('camp-action-0'); await until(() => camp?.selection === id && camp.rank === 1, 'talent purchase');
   }
   await click('camp-settings-button'); await click('leave-entry');
   async function downloadProgress(name) {
    const pending = page.waitForEvent('download'); await click('save-export-progress');
    const progress = await pending, progressPath = path.join(out, fault + '-' + name + '.json');
    await progress.saveAs(progressPath); return JSON.parse(fs.readFileSync(progressPath, 'utf8'));
   }
   const beforeDiscard = await downloadProgress('before-discard');
   check(beforeDiscard.schema_version === 6 && beforeDiscard.talents.T01 === 1 && beforeDiscard.talents.T07 === 1,
    fault + ': real progress export contains both unsaved purchases');
   check(await page.evaluate(() => window.towdownSave.dirty), fault + ': export does not claim browser persistence');
   check(!lines.slice(lineStart).some(t => t.startsWith('[save-durable]') && t.includes('success=true')),
    fault + ': no snapshot was ever durably committed');
   await screenshot(fault + '-first-save-discard.png');
   delete rects['menu-start-button']; carry = null; camp = null;
   await click('save-discard'); await start(); await click('camp-talent-tab'); await select('T01');
   await until(() => camp?.selection === 'T01', 'restarted talent selection');
   await screenshot(fault + '-after-discard.png');
   check(camp.rank === 0, fault + ': same-page restart rolls back the discarded talent');
   await click('camp-settings-button'); await click('leave-entry');
   const afterDiscard = await downloadProgress('after-discard');
   check(Object.keys(afterDiscard.talents).length === 0 && afterDiscard.talent_payments.length === 0,
    fault + ': discard clears talent ranks and purchase receipts');
   check(afterDiscard.hp === 5 && afterDiscard.hp_max === 5 && afterDiscard.level === 1 && afterDiscard.exp === 0,
    fault + ': discard restores legal initial health and progression');
   check(afterDiscard.gold === 9999 && afterDiscard.points === 9999 && afterDiscard.reserve_magazines === 10
    && afterDiscard.weapons.length === 0 && afterDiscard.owned_global_upgrades.length === 0,
    fault + ': discard restores the initial wallet, supplies and ownership');
   check(afterDiscard.weapon_slots.every(id => id === -1) && afterDiscard.equipped === '' && !afterDiscard.unequipped
    && !afterDiscard.campaign_complete && !afterDiscard.hell_complete && afterDiscard.next_stage === 1
    && afterDiscard.selected_stage === 1 && afterDiscard.legacy.length === 0
    && Object.keys(afterDiscard.legacy_state).length === 0,
    fault + ': discard restores empty loadout, legacy ownership and stage progress');
   for (const key of Object.keys(rects)) delete rects[key]; carry = null; camp = null;
   await page.reload(); await page.waitForFunction(() => window.__dontStopState?.outcome === 'game-reported-ready');
   await start(); await click('camp-talent-tab'); await select('T01');
   await until(() => camp?.selection === 'T01', 'reloaded talent selection');
   check(camp.rank === 0, fault + ': full-page reload remains a fresh session');
   await blocked.close();
  }
  const unexpected = lines.filter(t => t.includes('SCRIPT ERROR:') || t.startsWith('PAGEERROR '));
  check(!unexpected.length, 'no engine script errors or uncaught browser errors');
  report.success = true;
 } catch (e) {
  report.error = String(e); process.exitCode = 1;
  report.failureState = { url: page.url(), carry, camp, recovery, disk: await disk().catch(err => ({ error: String(err) })) };
  console.error(report.error);
  await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
 }
 finally { report.wall_clock_ms = Date.now() - runStarted; fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2)); fs.writeFileSync(path.join(out, 'console.log'), lines.join('\n')); await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
