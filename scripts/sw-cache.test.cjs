const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('service worker activation keeps sibling GitHub Pages app caches', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'site', 'sw.js'), 'utf8');
  const match = source.match(/const CACHE = "([^"]+)";/);
  assert.ok(match, 'current cache key must be declared');
  const current = match[1];
  const ownedOld = ['shift-manager-v2', 'shift-manager-v4-20261006'];
  const otherApps = [
    'ikukamo-v6',
    'sushi-fair-v20261006-icons-csp1',
    'meat-fair-shell-v20261006-csp1',
    'ai-data-guard-preview-v3',
    'seoul-trip-v1.0.2',
  ];
  const deleted = [];
  let onActivate;
  let claims = 0;
  const self = {
    addEventListener(type, handler) { if (type === 'activate') onActivate = handler; },
    clients: { async claim() { claims++; } },
  };
  const caches = {
    async keys() { return [...ownedOld, current, ...otherApps]; },
    async delete(key) { deleted.push(key); return true; },
  };
  vm.runInNewContext(source, { self, caches }, { filename: 'site/sw.js' });
  assert.equal(typeof onActivate, 'function');
  let pending;
  onActivate({ waitUntil(promise) { pending = promise; } });
  assert.ok(pending, 'activation must await cache cleanup');
  await pending;
  assert.deepEqual(deleted.sort(), ownedOld.sort());
  assert.equal(claims, 1);
});

test('staffing counts distinct employees across overlapping shifts', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'site', 'index.html'), 'utf8');
  const fn = [source.match(/^function pad\(n\).*$/m)?.[0], source.match(/^function pdate\(s\).*$/m)?.[0], source.match(/^function shortagesForDate\(date\).*$/m)?.[0]].join('\n');
  assert.ok(fn.includes('function shortagesForDate'), 'production shortage calculation must be available');
  const date = '2026-12-25';
  const row = (employeeId, start = '18:00', end = '19:00', type = 'work', day = date) => ({ employeeId, start, end, type, date: day });
  const req = { start: '18:00', end: '19:00', count: 2 };
  function evaluate(shifts, requirement = req) {
    const context = {
      state: { shifts },
      applicableRequirements: () => [requirement],
      isStaffingType: type => type === 'work',
      minutes: value => { const [h, m] = value.split(':').map(Number); return h * 60 + m; },
      clock: value => `${String(Math.floor(value % 1440 / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`,
      date,
    };
    const result = vm.runInNewContext(fn + '\nshortagesForDate(date)', context, { filename: 'staffing-regression.js' });
    return JSON.parse(JSON.stringify(result)).map(({ start, end, have }) => [start, end, have]);
  }
  assert.deepEqual(evaluate([row('a'), row('a')]), [['18:00', '19:00', 1]]);
  assert.deepEqual(evaluate([row('a'), row('b')]), []);
  assert.deepEqual(evaluate([row('a'), row('a'), row('b')]), []);
  assert.deepEqual(evaluate([row('a'), row('a', '18:30', '19:30'), row('b', '18:00', '18:30')]), [['18:30', '19:00', 1]]);
  assert.deepEqual(evaluate([row('a'), row('b', '18:00', '19:00', 'leave'), row('c', '18:00', '19:00', 'work', '2026-12-24')]), [['18:00', '19:00', 1]]);
  assert.deepEqual(evaluate([row('a'), row('')]), [['18:00', '19:00', 1]]);
  assert.deepEqual(evaluate([row('a', '23:00', '01:00'), row('a', '23:00', '01:00')], { start: '23:00', end: '01:00', count: 2 }), [['23:00', '01:00', 1]]);
  assert.deepEqual(evaluate([row('a', '23:00', '01:00', 'work', '2026-12-24')], { start: '00:00', end: '01:00', count: 1 }), []);
  assert.deepEqual(evaluate([row('a', '23:00', '00:00'), row('b', '00:00', '01:00', 'work', '2026-12-26')], { start: '23:00', end: '01:00', count: 1 }), []);
  assert.deepEqual(evaluate([row('a', '23:00', '01:00', 'work', '2026-12-24'), row('a', '00:00', '01:00')], { start: '00:00', end: '01:00', count: 2 }), [['00:00', '01:00', 1]]);
  assert.deepEqual(evaluate([row('a', '23:00', '00:30'), row('b', '00:30', '01:00', 'work', '2026-12-26')], { start: '23:00', end: '01:00', count: 1 }), []);
  assert.deepEqual(evaluate([row('a', '23:00', '00:00'), row('b', '00:30', '01:00', 'work', '2026-12-26')], { start: '23:00', end: '01:00', count: 1 }), [['00:00', '00:30', 0]]);
  assert.deepEqual(evaluate([row('a', '18:00', '18:00')], { start: '18:00', end: '18:30', count: 1 }), [['18:00', '18:30', 0]]);
  assert.deepEqual(evaluate([row('a', '', '')], { start: '18:00', end: '18:30', count: 1 }), [['18:00', '18:30', 0]]);
});

test('stale window cannot write checkpoint, persist or normal export', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'site', 'index.html'), 'utf8');
  const production = source.slice(source.indexOf('function readStorageSnapshot(){'), source.indexOf('function updateUndo()'));
  assert.ok(production.includes('function checkpoint'));
  const exportHandler = source.match(/^\$\("exportBtn"\)\.onclick=.*$/m)[0];
  const key = 'current', hist = 'history';
  const original = JSON.stringify({ employees: [], shifts: [], settings: {} });
  const shared = new Map([[key, original], [hist, '[]']]);
  const writes = [];
  const localStorage = {
    getItem: k => shared.get(k) ?? null,
    setItem: (k, v) => { writes.push([k,v]); shared.set(k,v); }
  };
  function open() {
    const alerts=[],downloads=[],element={};
    const c = {
      localStorage,window:{},normalizeState:x=>x,emptyState:()=>({employees:[],shifts:[],settings:{}}),
      deepCopy:x=>JSON.parse(JSON.stringify(x)), updateUndo(){}, renderAll(){}, toast(){},
      alert:x=>alerts.push(x), download:(...args)=>downloads.push(args), dstr:()=> '2026-12-26',
      $:()=>element
    };
    vm.createContext(c);
    vm.runInContext('const KEY="current",HISTORY_KEY="history",OLD_KEY="old",LEGACY_KEY="legacy"; let storageBaseline=null,storageBlocked=false;'+production+';let state=loadState(),history=loadHistory();'+exportHandler,c);
    return {run:script=>vm.runInContext(script,c),alerts,downloads,element};
  }
  const a=open(),b=open();
  assert.equal(writes.length,0,'opening a current record does not rewrite it');
  assert.equal(a.run('checkpoint("test")'),true);
  assert.equal(writes.length,0,'checkpoint itself does not write to storage');
  assert.equal(a.run('state.shifts.push({id:"A"});persist()'),true);
  const afterA=[shared.get(key),shared.get(hist)], writesAfterA=writes.length;
  b.element.onclick();
  assert.equal(b.downloads.length,0);
  assert.equal(b.run('checkpoint("stale")'),false);
  assert.equal(b.run('persist()'),false);
  b.run('undo()');
  assert.equal(writes.length,writesAfterA);
  assert.deepEqual([shared.get(key),shared.get(hist)],afterA);
  assert.ok(b.alerts.every(text=>text.includes('再読み込み')));
  const fresh=open();fresh.element.onclick();
  assert.equal(JSON.parse(fresh.downloads[0][1]).shifts[0].id,'A');
  assert.equal(fresh.run('checkpoint("next")'),true);
  assert.equal(fresh.run('state.shifts.push({id:"B"});persist()'),true);
  assert.deepEqual(JSON.parse(shared.get(key)).shifts.map(x=>x.id),['A','B']);
  const malformed='not-json';
  shared.set(key,malformed);
  const bad=open();
  assert.equal(bad.run('checkpoint("bad")'),false);
  bad.element.onclick();assert.equal(bad.downloads.length,0);
  assert.equal(shared.get(key),malformed);
});
