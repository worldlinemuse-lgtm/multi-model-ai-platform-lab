import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkbench} from '../src/workbench.js';
import {freshState,FLOW_TEMPLATES} from '../src/core.js';

function fakeEl(){
  const el = {
    value: '', textContent: '', hidden: false, disabled: false, checked: false,
    className: '', title: '', type: '', src: '', alt: '', href: '', download: '',
    style: {}, dataset: {}, children: [], files: [], scrollTop: 0, colSpan: 0,
    options: [], listeners: {},
    add(o){ this.options.push(o); },
    replaceChildren(...c){ this.children = [...c]; this.options = []; },
    append(...c){ this.children.push(...c); },
    addEventListener(type, fn){ (this.listeners[type] ??= []).push(fn); }, remove(){}, click(){}, focus(){}, close(){}, showModal(){},
    setAttribute(){}, getContext(){ return null; },
    querySelector(){ return fakeEl(); },
    querySelectorAll(){ return []; },
    classList: {toggle(){}, add(){}, remove(){}, contains(){ return false; }},
    scrollIntoView(){},
  };
  return el;
}
const elements = new Map();
function $(id){ if(!elements.has(id)) elements.set(id, fakeEl()); return elements.get(id); }
globalThis.document = {
  getElementById: (id) => $(id),
  querySelector: () => fakeEl(),
  querySelectorAll: () => [],
  createElement: () => fakeEl(),
  body: fakeEl(),
};
globalThis.Option = class { constructor(text, value){ this.text = text; this.value = value; } };
globalThis.prompt = () => null;
globalThis.confirm = () => true;
Object.defineProperty(globalThis, 'navigator', {value: {onLine: true}, configurable: true});

function fakeCtx(){
  const state = freshState();
  const toasts = [];
  const downloads = [];
  const audits = [];
  const ctx = {
    getState: () => state,
    saveSoon: () => {},
    saveNow: async () => {},
    replaceWorkspace: async (next) => { Object.assign(state, next); },
    toast: (m) => toasts.push(m),
    metrics: {begin: () => ({}), finish: () => {}, event: () => {}, summary: () => ({enabled: true, byOperation: [], recent: []}), exportReport: () => ({}), setEnabled: () => {}, reset: () => {}, record: () => {}},
    audit: (op, provider, status, usage) => audits.push({op, provider, status, usage}),
    vault: {get: () => null, list: () => [], lock: () => {}},
    credentialFor: () => null,
    testKeys: {list: () => [], get: () => null, count: 0},
    callProvider: async () => ({text: 'stage done', model: 'm', usage: {total_tokens: 1}, httpStatus: 200}),
    selectView: () => {},
    renderFiles: () => {},
    routeChoices: () => {},
    renderProviders: () => {},
    renderVault: async () => {},
    renderChat: () => {},
    renderStats: () => {},
    download: (name, data) => downloads.push({name, data}),
    tracedExport: (fn) => fn(),
    optionalControl: (id) => $(id),
    store: {recoveryRaw: null, recoveryKind: null},
    getLabs: () => null,
    getActiveView: () => 'overview',
    runCode: () => {},
    runStop: () => {},
    newThread: () => {},
    newFile: () => {},
    createProject: () => {},
    savedStatus: () => 'Saved',
  };
  return {ctx, state, toasts, downloads, audits};
}
function textOf(el){
  let out = el.textContent || '';
  for (const child of el.children || []) out += textOf(child);
  return out;
}

test('workbench: renderAudit totals tokens and splits reported/unreported', () => {
  const {ctx, state} = fakeCtx();
  const w = createWorkbench(ctx);
  state.audit = [
    {id: 'a1', at: Date.now(), op: 'inference', provider: 'groq', status: 'success', usage: {total_tokens: 30, source: 'provider'}},
    {id: 'a2', at: Date.now(), op: 'inference', provider: 'groq', status: 'failed', usage: null},
    {id: 'a3', at: Date.now(), op: 'inference', provider: 'groq', status: 'requested', usage: null},
  ];
  w.renderAudit();
  assert.equal($('usage-total').textContent, 2);
  assert.equal($('usage-success').textContent, 1);
  assert.equal($('usage-tokens').textContent, '30 tokens');
  assert.match($('usage-tokens-note').textContent, /across 1 calls with reported usage; 1 calls reported no usage/);
});

test('workbench: workflowResumable covers running, failed and finished runs', () => {
  const {ctx} = fakeCtx();
  const w = createWorkbench(ctx);
  const plan = [{route: 'groq', label: 'one'}, {route: 'groq', label: 'two'}];
  assert.equal(w.workflowResumable({status: 'running', plan, steps: []}), true);
  assert.equal(w.workflowResumable({status: 'running', plan, steps: [{}, {}]}), false);
  assert.equal(w.workflowResumable({status: 'failed', plan, steps: [{status: 'done'}, {status: 'failed'}]}), true);
  assert.equal(w.workflowResumable({status: 'failed', plan, steps: [{status: 'failed'}, {status: 'done'}]}), false);
  assert.equal(w.workflowResumable({status: 'done', plan, steps: [{}, {}]}), false);
  assert.equal(w.workflowResumable({status: 'running', plan: null, steps: []}), false);
});

test('workbench: renderFlowGraph caps at 6 stages', () => {
  const {ctx} = fakeCtx();
  const w = createWorkbench(ctx);
  $('workflow-stages').value = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n');
  $('workflow-template').value = 'research';
  w.renderFlowGraph();
  assert.match($('workflow-graph').textContent, /Maximum is 6/);
});

test('workbench: flowStages falls back to the template when empty', () => {
  const {ctx} = fakeCtx();
  const w = createWorkbench(ctx);
  $('workflow-stages').value = '';
  $('workflow-template').value = 'research';
  assert.deepEqual(w.flowStages(), FLOW_TEMPLATES.research);
});

test('workbench: submitKnowledge creates a note, edit flow updates it', () => {
  const {ctx, state} = fakeCtx();
  const w = createWorkbench(ctx);
  $('knowledge-title').value = 'Test note';
  $('knowledge-content').value = 'Some content here';
  w.submitKnowledge({preventDefault(){}});
  assert.equal(state.notes.length, 1);
  assert.equal(state.notes[0].title, 'Test note');
  w.renderKnowledge();
  assert.match($('note-count').textContent, /1 notes/);
});

test('workbench: importKnowledge accepts a text file', async () => {
  const {ctx, state} = fakeCtx();
  const w = createWorkbench(ctx);
  const file = {name: 'memo.txt', size: 11, text: async () => 'hello world'};
  await w.importKnowledge({files: [file], value: ''});
  assert.equal(state.notes.length, 1);
  assert.equal(state.notes[0].title, 'memo.txt');
});

test('workbench: exportAll downloads a full workspace backup', () => {
  const {ctx, downloads} = fakeCtx();
  const w = createWorkbench(ctx);
  w.exportAll();
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'multimodel-studio-backup.json');
  assert.ok(downloads[0].data.includes('"format": "mm-studio-v03"'));
});

test('workbench: executeWorkflow refuses without confirmation', async () => {
  const {ctx, state, toasts} = fakeCtx();
  const w = createWorkbench(ctx);
  $('workflow-confirm').checked = false;
  $('workflow-goal').value = 'Do a thing';
  $('workflow-template').value = 'research';
  $('workflow-route').value = 'groq';
  $('workflow-stages').value = 'Research the topic';
  await w.executeWorkflow({preventDefault(){}});
  assert.equal(state.workflows.length, 0);
  assert.match(toasts.at(-1), /Confirm explicit model requests/);
});

test('workbench: resumeWorkflow reports when nothing is resumable', async () => {
  const {ctx, toasts} = fakeCtx();
  const w = createWorkbench(ctx);
  await w.resumeWorkflow();
  assert.match(toasts.at(-1), /No paused workflow/);
});

test('workbench: renderCapabilities marks covered planned rows "Provided by <id>"', () => {
  const {ctx, state} = fakeCtx();
  const w = createWorkbench(ctx);
  const entry = {id: 'web-search', repo: 'acme/search-ext', commit: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', provides: ['E12'], installedBy: 'operator', installedAt: '2026-12-02T12:00:00.000Z', enabled: true};
  state.extensions = [entry];
  w.renderCapabilities();
  const text = textOf($('capability-list'));
  assert.match(text, /E12 · External research/);
  assert.match(text, /Provided by web-search/);
  const rows = $('capability-list').children;
  const b01 = rows.find((row) => textOf(row).includes('B01 · Conversation threads'));
  assert.ok(b01, 'B01 row renders');
  assert.doesNotMatch(textOf(b01), /Provided by/, 'a local row is never marked');
  const e12 = rows.find((row) => textOf(row).includes('E12 · External research'));
  assert.ok(e12, 'E12 row renders');
  assert.match(textOf(e12), /Provided by web-search/, 'the marker sits on the covered row itself');
  entry.enabled = false;
  w.renderCapabilities();
  assert.doesNotMatch(textOf($('capability-list')), /Provided by web-search/, 'disabling the extension removes the marker at once');
  entry.enabled = true;
  state.extensions = [];
  w.renderCapabilities();
  assert.doesNotMatch(textOf($('capability-list')), /Provided by/, 'removing the extension removes the marker at once');
});

/* Extension orchestrator S4 — Extensions view + ledger UI. */
function findAll(el, pred, out = []){ for(const c of el.children || []){ if(pred(c)) out.push(c); findAll(c, pred, out); } return out; }
function fire(el, type){ for(const fn of el.listeners?.[type] || []) fn({target: el}); }
const extEntry = () => ({id: 'web-search', repo: 'acme/search-ext', commit: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', provides: ['E12'], installedBy: 'operator', installedAt: '2026-12-02T12:00:00.000Z', enabled: true});
function stubGitHubFetch(manifest){
 const commit = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
 const json = (body) => ({ok: true, status: 200, headers: {get: () => null}, json: async () => body, text: async () => JSON.stringify(body)});
 return async (url) => {
  if(url === 'https://api.github.com/repos/acme/search-ext') return json({default_branch: 'main'});
  if(url === 'https://api.github.com/repos/acme/search-ext/commits/main') return json({sha: commit});
  if(url === `https://api.github.com/repos/acme/search-ext/git/trees/${commit}?recursive=1`) return json({tree: [{path: 'mm-extension.json', type: 'blob'}, {path: 'search.js', type: 'blob'}]});
  if(url.startsWith('https://raw.githubusercontent.com/acme/search-ext/')) return {ok: true, status: 200, json: async () => null, text: async () => JSON.stringify(manifest)};
  throw Error('unexpected fetch: ' + url);
 };
}

test('workbench: renderExtensions lists the registry with repo, short commit, provides, installer and timestamp', () => {
  const {ctx, state} = fakeCtx();
  const w = createWorkbench(ctx);
  state.extensions = [extEntry()];
  w.renderExtensions();
  const text = textOf($('extension-list'));
  assert.match(text, /web-search/);
  assert.match(text, /acme\/search-ext/);
  assert.match(text, /commit a1b2c3d/, 'pinned commit shows as a short SHA');
  assert.doesNotMatch(text, /a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0/, 'the full 40-char SHA is not shown');
  assert.match(text, /Provides: E12/);
  assert.match(text, /Installed by operator/);
  assert.match(text, /2026/, 'installed-at timestamp is shown');
  assert.match($('extension-count').textContent, /1 installed/);
  assert.match($('extension-install-status').textContent, /Agent installs: OFF/, 'the install toggle defaults off');
});

test('workbench: renderExtensions shows the empty ledger and the ON status line', () => {
  const {ctx, state} = fakeCtx();
  const w = createWorkbench(ctx);
  state.extensions = [];
  w.renderExtensions();
  assert.match(textOf($('extension-list')), /No extensions installed/);
  assert.match($('extension-count').textContent, /0 installed/);
  state.preferences.agentMayInstallExtensions = true;
  w.renderExtensions();
  assert.match($('extension-install-status').textContent, /Agent installs: ON/);
});

test('workbench: disabling an extension from the ledger writes the audit entry and unroutes its capability at once', () => {
  const {ctx, state, audits} = fakeCtx();
  const w = createWorkbench(ctx);
  state.extensions = [extEntry()];
  w.renderExtensions();
  w.renderCapabilities();
  assert.match(textOf($('capability-list')), /Provided by web-search/);
  const box = findAll($('extension-list'), (c) => c.type === 'checkbox')[0];
  assert.ok(box, 'an Enabled checkbox renders per row');
  assert.equal(box.checked, true);
  box.checked = false;
  fire(box, 'change');
  assert.equal(state.extensions[0].enabled, false);
  assert.deepEqual(audits.at(-1), {op: 'extension-disable', provider: 'extensions', status: 'disabled', usage: undefined});
  assert.doesNotMatch(textOf($('capability-list')), /Provided by web-search/, 'disabling unroutes the capability at once');
  const boxAgain = findAll($('extension-list'), (c) => c.type === 'checkbox')[0];
  boxAgain.checked = true;
  fire(boxAgain, 'change');
  assert.equal(state.extensions[0].enabled, true);
  assert.deepEqual(audits.at(-1), {op: 'extension-enable', provider: 'extensions', status: 'enabled', usage: undefined});
  assert.match(textOf($('capability-list')), /Provided by web-search/, 're-enabling routes it again');
});

test('workbench: removing an extension from the ledger writes the audit entry and clears the registry', () => {
  const {ctx, state, audits} = fakeCtx();
  const w = createWorkbench(ctx);
  state.extensions = [extEntry()];
  w.renderExtensions();
  const remove = findAll($('extension-list'), (c) => c.textContent === 'Remove')[0];
  assert.ok(remove, 'a Remove button renders per row');
  fire(remove, 'click');
  assert.deepEqual(state.extensions, []);
  assert.deepEqual(audits.at(-1), {op: 'extension-remove', provider: 'extensions', status: 'removed', usage: undefined});
  assert.match(textOf($('extension-list')), /No extensions installed/);
});

test('workbench: operator install from the Extensions view records the pinned install and its audit entry', async () => {
  const {ctx, state, audits, toasts} = fakeCtx();
  const w = createWorkbench(ctx);
  ctx.fetchImpl = stubGitHubFetch({id: 'web-search', name: 'Web Search', version: '0.1.0', provides: ['E12'], entry: 'search.js', description: 'Search the web.'});
  $('extension-repo-url').value = 'https://github.com/acme/search-ext';
  await w.installExtensionFromView();
  assert.equal(state.extensions.length, 1);
  assert.equal(state.extensions[0].id, 'web-search');
  assert.equal(state.extensions[0].commit, 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0');
  assert.equal(state.extensions[0].installedBy, 'operator');
  assert.equal(state.extensions[0].enabled, true);
  assert.deepEqual(audits.at(-1), {op: 'extension-install', provider: 'extensions', status: 'installed', usage: null});
  assert.match(textOf($('extension-list')), /web-search/);
  assert.match(toasts.at(-1), /installed from acme\/search-ext/);
  assert.equal($('extension-repo-url').value, '', 'the form clears after a successful install');
});

test('workbench: operator install of a missing repo fails cleanly and records nothing', async () => {
  const {ctx, state, audits, toasts} = fakeCtx();
  const w = createWorkbench(ctx);
  ctx.fetchImpl = async () => ({ok: false, status: 404, headers: {get: () => null}, json: async () => ({message: 'Not Found'}), text: async () => ''});
  $('extension-repo-url').value = 'https://github.com/acme/no-such-repo';
  await w.installExtensionFromView();
  assert.deepEqual(state.extensions, []);
  assert.equal(audits.length, 0);
  assert.match(toasts.at(-1), /Install failed/);
});
