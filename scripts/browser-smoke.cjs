const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const pageUrl = process.env.PAGE_URL;
if (!pageUrl) throw new Error('PAGE_URL is required');
const outDir = 'browser-report';
fs.mkdirSync(outDir, { recursive: true });

async function checkViewport(browser, name, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => pageErrors.push(String(err)));

  const response = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (!response || !response.ok()) throw new Error(`${name}: page returned ${response?.status()}`);
  await page.waitForSelector('#appTitle', { state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#calendar')?.children.length > 0);
  const title = await page.title();
  if (!/シフト管理/.test(title)) throw new Error(`${name}: unexpected title: ${title}`);

  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsModal.show', { state: 'visible' });
  await page.click('[data-close="settingsModal"]');
  await page.waitForFunction(() => !document.querySelector('#settingsModal')?.classList.contains('show'));

  if (viewport.width <= 760) {
    await page.click('[data-mobile-action="staff"]');
    await page.waitForFunction(() => document.body.classList.contains('mobile-staff-open'));
  }
  await page.click('#addEmployeeBtn');
  await page.waitForSelector('#employeeModal.show', { state: 'visible' });
  await page.fill('#employeeName', '動作確認');
  await page.click('#employeeForm button[type="submit"]');
  await page.waitForFunction(() => document.querySelector('#employeeList')?.textContent.includes('動作確認'));
  if (viewport.width <= 760) {
    await page.click('.mobile-side-close');
    await page.waitForFunction(() => !document.body.classList.contains('mobile-staff-open'));
    await page.waitForTimeout(300);
  }

  if (viewport.width <= 760) {
    for (const view of ['week', 'month']) {
      await page.click('[data-mobile-view="' + view + '"]');
      await page.waitForSelector('[data-mobile-view="' + view + '"].active');
      await page.waitForSelector('.mobile-agenda:not(.hidden) .mobile-day-card');
    }
  } else {
    for (const [view, strip, grid] of [
      ['week', '.calendar-wrap', '.calendar'],
      ['month', '.month-wrap', '.month-grid']
    ]) {
      await page.click('[data-view="' + view + '"]');
      const metrics = await page.locator(strip).evaluate((el, grid) => ({
        viewport: innerWidth,
        page: document.documentElement.scrollWidth,
        width: el.clientWidth,
        scroll: el.scrollWidth,
        columns: getComputedStyle(el.querySelector(grid)).gridTemplateColumns.split(' ').map(parseFloat)
      }), grid);
      const days = view === 'week' ? metrics.columns.slice(1) : metrics.columns;
      if (metrics.page > metrics.viewport + 2 || days.length !== 7 ||
          days.some(width => width < (view === 'week' ? 68 : 60))) {
        throw new Error(`${name} ${view}: unreadable or overflowing calendar: ${JSON.stringify(metrics)}`);
      }
      if (viewport.width === 840 && metrics.scroll > metrics.width + 2) {
        throw new Error(`${name} ${view}: calendar unnecessarily scrolls at Fold/tablet width: ${JSON.stringify(metrics)}`);
      }
    }
    await page.click('[data-view="week"]');
  }

  const geometry = await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
    appTitle: document.querySelector('#appTitle')?.textContent?.trim(),
    employeeCount: document.querySelectorAll('.employee-item').length,
    calendarCells: document.querySelectorAll('#calendar .cell, #calendar .day-head, #calendar .row-label').length,
    serviceWorker: 'serviceWorker' in navigator
  }));
  if (!geometry.appTitle || geometry.employeeCount < 1 || geometry.calendarCells < 1) {
    throw new Error(`${name}: core UI did not render: ${JSON.stringify(geometry)}`);
  }
  if (geometry.bodyWidth > geometry.viewportWidth + 4) {
    throw new Error(`${name}: body overflows viewport (${geometry.bodyWidth} > ${geometry.viewportWidth})`);
  }
  if (consoleErrors.length || pageErrors.length) {
    throw new Error(`${name}: runtime errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
  }

  await page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });
  await context.close();
  return geometry;
}

// Real form flow in a fresh browser context with two windows sharing only artificial test data.
async function checkMutationSafety(browser) {
  const assert = require('node:assert/strict');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, serviceWorkers: 'block' });
  const key = 'simple_shift_manager_v3', hist = 'simple_shift_manager_history_v3';
  const now = new Date(), date = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  const seed = { employees: [{id:'a',name:'架空甲',color:'#2563eb'},{id:'b',name:'架空乙',color:'#dc2626'}], shifts: [], requirements: [{id:'r',day:String(now.getDay()),start:'18:00',end:'18:30',count:1}] };
  const bytes = p => p.evaluate(([k,h]) => [localStorage.getItem(k),localStorage.getItem(h)],[key,hist]);
  const dialogs = p => {const messages=[];p.on('dialog',async d=>{messages.push(d.message());await d.accept()});return messages};
  const add = async (p,employee,start,end) => {
    await p.click('#addShiftTop'); await p.selectOption('#shiftEmployee',employee);
    await p.fill('#shiftDate',date); await p.fill('#startTime',start); await p.fill('#endTime',end);
    await p.click('#shiftForm button[type=submit]');
  };
  const a=await context.newPage(); const al=dialogs(a);
  await a.goto(pageUrl); await a.evaluate(([k,h,s])=>{localStorage.setItem(k,JSON.stringify(s));localStorage.setItem(h,'[]')},[key,hist,seed]); await a.reload();
  const b=await context.newPage(); const bl=dialogs(b); await b.goto(pageUrl);
  await add(a,'a','18:00','18:30');
  const saved=await bytes(a); assert.equal(JSON.parse(saved[0]).shifts.length,1);
  const downloads=[];b.on('download',d=>downloads.push(d));
  await b.click('#exportBtn');await b.waitForTimeout(250);
  assert.equal(downloads.length,0);assert.match(bl.at(-1),/再読み込み/);
  await add(b,'b','19:00','20:00');assert.deepEqual(await bytes(a),saved);assert.match(bl.at(-1),/再読み込み/);
  await b.reload();await add(b,'b','19:00','20:00');
  const updated=await bytes(a);assert.deepEqual(JSON.parse(updated[0]).shifts.map(s=>s.employeeId),['a','b']);
  await a.click('#undoBtn');assert.deepEqual(await bytes(a),updated);assert.match(al.at(-1),/再読み込み/);
  await a.click('#copyWeekBtn');assert.deepEqual(await bytes(a),updated);assert.match(al.at(-1),/再読み込み/);
  await a.locator('#importFile').setInputFiles({name:'dummy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(seed))});
  await a.waitForFunction(()=>!document.querySelector('#importFile').value);
  assert.deepEqual(await bytes(a),updated);assert.match(al.at(-1),/再読み込み/);
  await a.reload();
  const download=await Promise.all([a.waitForEvent('download'),a.click('#exportBtn')]).then(x=>x[0]);
  assert.equal(JSON.parse(fs.readFileSync(await download.path(),'utf8')).shifts.length,2);
  await add(a,'a','18:00','18:00');assert.deepEqual(await bytes(a),updated);assert.match(al.at(-1),/異なる/);
  await a.click('[data-close="shiftModal"]');
  await add(a,'a','23:00','01:00');assert.equal(JSON.parse((await bytes(a))[0]).shifts.length,3);
  // Simulate an existing zero-duration record without editing or deleting it.
  const legacy={...seed,shifts:[{id:'eq',employeeId:'a',date,type:'work',start:'18:00',end:'18:00'}]};
  await a.evaluate(([k,h,s])=>{localStorage.setItem(k,JSON.stringify(s));localStorage.setItem(h,'[]')},[key,hist,legacy]);await a.reload();
  assert.equal((await a.locator('#shortageCount').innerText()).trim(),'1');
  assert.equal(JSON.parse((await bytes(a))[0]).shifts[0].id,'eq');
  await context.close();return {ok:true,staleBackup:true,staleSave:true,staleUndo:true,staleCopy:true,staleRestore:true,equalTime:true,overnight:true};
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const mobile = await checkViewport(browser, 'mobile-390', { width: 390, height: 844 });
    const foldOuter = await checkViewport(browser, 'fold-outer-411', { width: 411, height: 900 });
    const foldAgenda = await checkViewport(browser, 'fold-agenda-674', { width: 674, height: 850 });
    const foldInner = await checkViewport(browser, 'fold-inner-840', { width: 840, height: 900 });
    const tablet = await checkViewport(browser, 'tablet-1024', { width: 1024, height: 900 });
    const desktop = await checkViewport(browser, 'desktop-1440', { width: 1440, height: 900 });
    const mutationSafety = await checkMutationSafety(browser);
    const report = { mutationSafety, ok: true, pageUrl, checkedAt: new Date().toISOString(), mobile, foldOuter, foldAgenda, foldInner, tablet, desktop };
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
  }
})().catch(err => {
  fs.writeFileSync(path.join(outDir, 'failure.txt'), String(err?.stack || err));
  console.error(err);
  process.exit(1);
});
