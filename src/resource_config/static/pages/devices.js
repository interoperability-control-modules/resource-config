// Devices: a tree over the topic segments; one device card with Device, Polling and publishing, Remote config and Registry.
import { api } from '../api.js';
import { displayColumn, h, uai, dot, tag, kind, note, btn, mb, card, section, kv, schemaForm, input, select, radios, checkbox, toast, info, dialog, segmentsInput, ago } from '../ui.js';
import { state, navigate, refreshModel, collapseHandle } from '../app.js';
import { rawEditor, menu, healthCard, checksCard, consumersCard, deleteDialog, dependentsOf, removeMapping } from './common.js';

export const title = 'Devices';
export const railBadges = (s) => [h('span', { class: 'pill n' }, String(s.model.devices.length))];
const DEVICE_FIELDS = ['registry_config', 'interval', 'polling_group', 'group', 'active', 'publish_depth_first_all', 'publish_breadth_first_all', 'publish_depth_first_multi', 'publish_breadth_first_multi',
  'publish_depth_first_single', 'publish_breadth_first_single', 'all_publish_interval', 'equipment_specific_fields', 'driver_config', 'driver_type', 'driver_role', 'heart_beat_point'];

export function render({ side, main, ctx, params }) {
  if (params.serve === '1815' && !document.querySelector('.dialog')) {   // #/devices?serve=1815: the served-outstation builder, once
    delete params.serve;
    servedOutstationDialog();
  }
  if (params.discover && !document.querySelector('.dialog')) {   // #/devices?discover=1 opens the dialog once; the flag leaves the route so later renders do not reopen it
    delete params.discover;
    const rest = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    history.replaceState(null, '', `#/devices${rest ? '?' + rest : ''}`);
    setTimeout(discoverDialog, 0);
  }
  const devices = state.model.devices;
  const selected = devices.find((d) => d.topic === params.topic) || devices[0];
  if (side) side.append(tree(devices, selected && selected.topic));
  if (!selected) { main.append(h('div', { class: 'empty' }, 'No devices are configured. ', btn('+ Device', addDevice), ' ', btn('Discover ▸', discoverDialog, { primary: true }))); return; }
  renderDevice(main, ctx, selected, !!params.edit);
}

function tree(devices, selected) {
  const el = h('div', {}, h('h3', { class: 'ph' }, 'Devices', h('span', { class: 'sp' }), collapseHandle('side')));
  const filter = input('', { placeholder: 'filter', width: '100%' });
  filter.addEventListener('input', () => { for (const leaf of el.querySelectorAll('.leaf')) leaf.classList.toggle('hidden', filter.value && !leaf.textContent.toLowerCase().includes(filter.value.toLowerCase())); });
  el.append(h('div', { style: { marginBottom: '8px' } }, filter));
  const root = {};
  for (const d of devices) { let node = root; const parts = d.topic.split('/'); parts.forEach((p, i) => { node.children = node.children || {}; node.children[p] = node.children[p] || {}; node = node.children[p]; if (i === parts.length - 1) node.device = d; }); }
  const build = (node, depth) => Object.entries(node.children || {}).map(([name, child]) => child.device
    ? h('div', { class: `leaf${child.device.topic === selected ? ' on' : ''}`, style: { paddingLeft: `${depth * 14 + 6}px`, display: 'flex', gap: '6px', alignItems: 'center', padding: '3px 6px', borderRadius: '3px', cursor: 'pointer', background: child.device.topic === selected ? 'var(--sel)' : '' }, onClick: () => navigate('devices', { topic: child.device.topic }) },
        dot(child.device.active === false ? 'off' : 'ok'), h('span', { style: { fontWeight: child.device.topic === selected ? 600 : 400 } }, name), tag(`${child.device.driver_type || '?'} · ${child.device.driver_role || 'client'}`))
    : h('div', { style: { marginLeft: `${depth ? 9 : 0}px` } }, h('div', { style: { paddingLeft: `${depth * 14}px`, fontWeight: 600, padding: '3px 0' } }, '▾ ', name), ...build(child, depth + 1)));
  el.append(h('div', { class: 't2' }, h('div', { class: 'clade sel' }, ...build(root, 0))), h('div', { class: 'legend' }, note('tree by topic segment · leaves are devices')),
    h('div', { class: 'bar' }, btn('+ Device', addDevice), btn('Discover ▸', discoverDialog, { primary: true })));
  const registries = state.model.registries || [];
  el.append(section('Registries', () => h('div', {}, ...registries.map((r) => h('div', { class: 'tree' }, h('div', {}, r.name.replace('registry_configs/', ''), ' ', tag(`${r.devices.length} device${r.devices.length === 1 ? '' : 's'} · ${r.rows} rows`), r.devices.length ? null : [' ', btn('delete', () => deleteRegistry(r.name))])))),
    { collapsed: true, note: `${registries.length} · ${registries.filter((r) => !r.devices.length).length} unreferenced` }));
  return el;
}

// Values this tool fills in where the driver's own default names the platform. They are written into the config
// when the field is absent (so the device carries them, not the driver default) and shown as the field's placeholder.
// A field is seeded only when the schema's show_when hint, if any, admits the device's role.
const UI_DEFAULTS = { ieee2030_5: { description: 'ICM' }, bacnet: { object_name: 'ICM' } };
export function uiDefaults(driverType, role, iface) {
  const hints = (iface && iface.remote && iface.remote['x-hints']) || {};
  const admits = (name) => { const w = (hints[name] || {}).show_when; return !w || Object.entries(w).every(([k, v]) => k !== 'driver_role' || (Array.isArray(v) ? v : [v]).includes(role || 'client')); };
  return Object.fromEntries(Object.entries(UI_DEFAULTS[driverType] || {}).filter(([name]) => admits(name)));
}
export function seedDefaults(remote, iface) {
  if (!remote) return remote;
  for (const [name, value] of Object.entries(uiDefaults(remote.driver_type, remote.driver_role, iface))) if (remote[name] === undefined || remote[name] === null || remote[name] === '') remote[name] = value;
  return remote;
}
function renderDevice(main, ctx, d, editing) {
  const catalog = state.catalog || { schemas: {}, interfaces: {} };
  const iface = catalog.interfaces[d.driver_type] || null;
  const deviceSchema = catalog.schemas['driver/device'] || { properties: {} };
  const draft = { config: JSON.parse(JSON.stringify(d.config || {})) };
  // The driver takes the remote's settings under remote_config (what Discover and icmstack write) or driver_config
  // (older entries); the form edits whichever the entry has, in place, and a new entry gets remote_config.
  const remoteKey = remoteKeyOf(draft.config);
  draft.config[remoteKey] = draft.config[remoteKey] || {};
  const remote = draft.config[remoteKey];
  const remoteId = remoteIdOf(d);
  const groupDefaults = ((state.model.agents || []).find((a) => a.identity === 'platform.driver') || {});
  const deviceBody = kv([
    ['Topic', editing ? segmentsInput(d.topic, { separator: '/', onChange: (v) => (draft.topic = v.join('/')) }) : h('span', { class: 'mono' }, d.topic), 'Free-form; the entry name, the rpc topic of the device\'s resource, and with devices/ in front the UAI of the resource the device publishes.'],
    ['Driver type', editing ? select(d.driver_type, Object.keys(catalog.interfaces).map((i) => [i, i]), { onChange: (v) => (remote.driver_type = v), width: '200px' }) : d.driver_type || '—'],
    ['Role', editing ? radios('role', d.driver_role === 'client' ? 'client' : 'server', [['client', 'client (master)'], ['server', `server (${serverWord(d.driver_type)})`]], (v) => {
        remote.driver_role = v === 'client' ? 'client' : serverWord(d.driver_type);
        if (remoteSection.setValue) remoteSection.setValue('driver_role', remote.driver_role);     // the remote form's role-gated rows follow (bind host vs outstation ip)
      }) : roleLabel(d.driver_role, d.driver_type)],
    ['Active', editing ? checkbox(d.active !== false, (v) => (draft.config.active = v)) : d.active === false ? 'no' : 'yes', 'Inactive devices are neither polled nor published; their configuration is kept.']]);
  const pollingBody = kv([
    ['Polling group', editing ? input(d.polling_group || '', { placeholder: 'default', width: '160px', onChange: (v) => (draft.config.polling_group = v || null) }) : d.polling_group || h('span', { class: 'note' }, 'default'), 'One of the driver\'s polling groups. Blank uses the driver\'s default group.'],
    ['Interval', editing ? h('span', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, input(d.interval ?? '', { num: true, width: '90px', placeholder: '60', onChange: (v) => (draft.config.interval = v === '' ? null : v) }), note('s')) : d.interval != null ? `${d.interval} s` : h('span', { class: 'note' }, 'driver default'), 'Seconds between polls of this device. Blank inherits the driver\'s default; a point may set its own in the registry.'],
    ['Publishes', h('div', {}, h('div', { class: 'mono', style: { padding: '2px 0' } }, d.publication_topic), editing ? radios('pub', d.publishes, [['all', 'all'], ['multi', 'multi']], (v) => { draft.config.publish_depth_first_all = v === 'all'; draft.config.publish_depth_first_multi = v === 'multi'; }) : note(d.publishes === 'all' ? 'all: one message per poll with every point' : 'multi: one message per poll with the points that changed')), 'The device publishes on exactly one of the two topics.'],
    ['Heartbeat point', editing ? input(d.heart_beat_point || '', { width: '200px', onChange: (v) => (remote.heart_beat_point = v || null) }) : d.heart_beat_point || '—']]);
  const remoteSection = iface ? (editing
      ? schemaForm(iface.remote, remote, { defaults: { ...uiDefaults(d.driver_type, d.driver_role, iface), driver_role: d.driver_role || 'client' }, hide: ['driver_type', 'driver_role', 'heart_beat_point', 'module', 'plugins', 'register_map'], onChange: (name, value) => { if (value === null) delete remote[name]; else remote[name] = value; } })
      : remoteView(iface.remote, remote))
    : h('div', {}, note(`no schema for driver type "${d.driver_type}" is installed beside the UI; the raw entry is editable`), h('pre', { class: 'mono' }, JSON.stringify(remote, null, 2)));
  let checksEl = checksCard(deviceChecks(d));
  const refreshChecks = () => { const fresh = checksCard(deviceChecks(d)); checksEl.replaceWith(fresh); checksEl = fresh; };
  const registrySection = section('Registry', registryGrid(d, refreshChecks), { note: d.registry ? d.registry.replace('registry_configs/', '') : 'none',
    actions: [btn('Functions ▸', () => transformFunctionsDialog()), btn('Switch registry ▾', () => switchRegistry(d)), btn('Copy as new', () => copyRegistry(d)), btn('Import', () => importRegistry(d)), btn('Export', () => exportRegistry(d))] });
  const buttons = editing
    ? [btn('Save', () => saveDevice(d, draft), { primary: true }), btn('Cancel', () => navigate('devices', { topic: d.topic })), btn('Raw JSON', () => rawEditor('platform.driver', d.entry))]
    : [btn('Edit', () => navigate('devices', { topic: d.topic, edit: 1 })), btn('Raw JSON', () => rawEditor('platform.driver', d.entry)), btn('⋯', (e) => menu(e.target, [{ header: 'Layout' }, { layout: true }, { header: 'This device' },
        { label: 'Export entry (JSON)', onClick: () => download(`${d.topic.replace(/\//g, '_')}.json`, JSON.stringify(d.config, null, 2)) },
        ...(d.resource ? [{ label: 'Open resource ▸', onClick: () => navigate('resources', { uai: d.resource }) }] : []),
        { label: 'Delete…', danger: true, onClick: () => deleteDevice(d) }]))];
  main.append(card({ title: h('span', { class: 'mono', style: { fontSize: '16px', fontWeight: 600 } }, `devices/${d.topic}`), badge: kind('device'),
    boxes: [h('span', { class: 'note', title: 'The interface\'s unique remote id, derived from the remote config.' }, 'device UAI ⓘ'), uai(remoteId, { size: 'small' })], buttons,
    sections: [section('Device', deviceBody, { note: editing ? 'in edit mode' : undefined, actions: d.resource ? [btn('Resource ▸', () => navigate('resources', { uai: d.resource }))]
        // Without a resource the device is on no Resources list and no bridge can name it; the dialog opens prefilled for this device.
        : [note('no canonical resource publishes this device'), btn('+ Resource ▸', () => navigate('resources', { add: d.topic, publishes: d.publishes || 'all' }))] }),
      section('Polling and publishing', pollingBody), section(`Remote config`, remoteSection, { note: d.driver_type || '' }), registrySection,
      d.driver_role && d.driver_role !== 'client' ? section('Served state', () => h('div', {}, note('the agent-written state entry; read-only'), h('pre', { class: 'mono' }, JSON.stringify((state.model && stateEntry(d)) || {}, null, 2))), { collapsed: true, note: 'only for server roles · written by the agent' }) : null] }));
  if (ctx) ctx.append(h('h3', { class: 'ph' }, collapseHandle('ctx'), h('span', { class: 'sp' })), deviceHealthCard(d), deviceConsumers(d), checksEl);
}
// The live card of this page: the driver's state and this remote's health, replaced in place on every live tick.
function deviceHealthCard(d) {
  const driver = (state.model.agents || []).find((a) => a.identity === 'platform.driver');
  const card = healthCard([['driver', driver ? (driver.running ? '● running' : '○ stopped') : '—', driver && driver.running ? 'ok' : 'warn'], ...remoteHealthRows(d),
    ['points', d.registry_rows ? String(d.registry_rows.length) : '—']]);
  card.classList.add('live');
  return card;
}
export function renderLive({ ctx, params }) {
  const devices = state.model.devices;
  const d = devices.find((x) => x.topic === params.topic) || devices[0];
  const old = ctx && ctx.querySelector('.card.live');
  if (d && old) old.replaceWith(deviceHealthCard(d));
}
function remoteView(schema, remote) {
  const hints = schema['x-hints'] || {}; const props = schema.properties || {};
  // show_when: a row whose condition names another field is shown only when that field (or its default) matches
  const current = (k) => String(remote[k] ?? (props[k] || {}).default ?? '');
  const applies = (n) => { const w = (hints[n] || {}).show_when; return !w || Object.entries(w).every(([k, v]) => (Array.isArray(v) ? v.map(String).includes(current(k)) : String(v) === current(k))); };
  const rows = Object.entries(props).filter(([n]) => !['driver_type', 'driver_role', 'heart_beat_point', 'module', 'plugins', 'debug', 'register_map'].includes(n) && applies(n));
  const visible = rows.filter(([n]) => !(hints[n] || {}).advanced), advanced = rows.filter(([n]) => (hints[n] || {}).advanced);
  const show = (n, prop) => { const v = remote[n]; return v === undefined || v === null ? h('span', { class: 'note' }, prop.default !== undefined && prop.default !== null && typeof prop.default !== 'object' ? String(prop.default) : '—') : typeof v === 'object' ? JSON.stringify(v) : String(v); };
  const groups = new Map();
  for (const [n, prop] of visible) { const g = (hints[n] || {}).group || ''; if (!groups.has(g)) groups.set(g, []); groups.get(g).push([n, prop]); }
  const grid = (entries) => kv(entries.map(([n, prop]) => [prettify(n), h('span', {}, show(n, prop), (hints[n] || {}).unit ? [' ', note((hints[n] || {}).unit)] : null), (hints[n] || {}).tooltip]));
  const el = h('div', {}, groups.size > 1 ? h('div', { class: 'two', style: { gap: '24px' } }, ...[...groups.entries()].map(([g, entries]) => h('div', {}, g ? h('h6', { style: { margin: '0 0 6px', fontSize: '11px', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.04em' } }, g) : null, grid(entries)))) : grid(visible));
  const changed = advanced.filter(([n, prop]) => remote[n] !== undefined && JSON.stringify(remote[n]) !== JSON.stringify(prop.default)).length;
  el.append(section('Advanced', () => grid(advanced), { collapsed: true, note: `${advanced.length} fields, ${changed ? changed + ' not at their defaults' : 'all at their defaults'}` }));
  return el;
}
const transformChecks = new Map();      // expression text -> the library's verdict (api.validateTransforms), shared by every grid

function transformColumn(columns) { return columns.find((c) => /^transform$/i.test(c.trim())); }

function pointNames(rows) { return new Set(rows.map((r) => r['Point Name'] || r['Volttron Point Name'] || r.volttron_point_name || '')); }

function describeTransform(check, points) {
  if (!check) return '';
  if (!check.ok) return check.error;
  const parts = [`functions: ${check.functions.join(', ') || 'none (identity)'}`];
  if (check.references.length) parts.push(`reads: ${check.references.join(', ')}`);
  if (check.result_type) parts.push(`yields ${check.result_type}`);
  if (!check.invertible) parts.push(`not writable through: ${check.non_invertible.join(', ')} has no inverse`);
  if (check.defines_value) parts.push('derived point: its own value is not used');
  const unknown = check.references.filter((r) => points && !points.has(r));
  if (unknown.length) parts.push(`not in this registry: ${unknown.join(', ')}`);
  return parts.join('\n');
}

function transformCellClass(check, points) {
  if (!check) return '';
  if (!check.ok) return 'err';
  return check.references.some((r) => points && !points.has(r)) ? 'warn' : 'ok';
}

async function checkTransforms(texts) {
  const pending = [...new Set(texts)].filter((t) => t && !transformChecks.has(t));
  if (!pending.length) return;
  try {
    const result = await api.validateTransforms(pending);
    for (const [text, check] of Object.entries(result)) transformChecks.set(text, check);
  } catch (e) {
    for (const text of pending) transformChecks.set(text, { ok: false, error: `not checked: ${e.message || e}` });
  }
}

function registryGrid(d, onChecked) {
  const rows = d.registry_rows;
  if (!rows) return note(d.registry ? 'the registry entry is not a CSV table' : 'no registry');
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const transform = transformColumn(columns);
  const points = pointNames(rows);
  const cells = [];
  const cell = (r, c) => {
    const td = h('td', { class: /name|point/i.test(c) ? 'mono' : c === transform ? 'mono transform' : '' }, r[c] ?? '');
    if (c === transform && r[c]) cells.push([td, r[c]]);
    return td;
  };
  const table = h('table', { class: 'grid-table' }, h('tr', {}, ...columns.map((c) => h('th', { title: c === displayColumn(c, columns) ? undefined : `${c} in the file` }, displayColumn(c, columns)))), ...rows.map((r) => h('tr', {}, ...columns.map((c) => cell(r, c)))));
  const annotate = () => cells.forEach(([td, text]) => { const check = transformChecks.get(text); if (!check) return; td.title = describeTransform(check, points); td.classList.remove('ok', 'warn', 'err'); const cls = transformCellClass(check, points); if (cls) td.classList.add(cls); });
  annotate();
  if (cells.some(([, text]) => !transformChecks.has(text))) checkTransforms(cells.map(([, text]) => text)).then(() => { annotate(); if (onChecked) onChecked(); });
  const warnings = rows.filter((r) => 'Units' in r && !r.Units && !/sf$|_SF$/.test(r['Point Name'] || '')).length;
  return h('div', {}, h('div', { class: 'note', style: { margin: '-4px 0 8px' } }, `${d.registry_shared_with.length ? 'shared with ' + d.registry_shared_with.length + ' other device' + (d.registry_shared_with.length === 1 ? '' : 's') + ' · ' : ''}${rows.length} points${warnings ? ' · ' : ''}`, warnings ? h('a', { class: 'warn' }, `⚠ ${warnings} rows without units`) : null),
    h('div', { class: 'scrollbox' }, h('div', { class: 'scrollin', style: { overflow: 'auto', maxHeight: '320px' } }, table)));
}
async function transformFunctionsDialog() {
  let functions;
  try { functions = await api.transformFunctions(); } catch (e) { return toast(`functions: ${e.message || e}`, 'err'); }
  const table = h('table', { class: 'grid-table' }, h('tr', {}, h('th', {}, 'Function'), h('th', {}, 'Also'), h('th', {}, 'Yields'), h('th', {}, 'What it does')),
    ...functions.map((f) => h('tr', {}, h('td', { class: 'mono' }, `${f.name}${f.signature}`), h('td', { class: 'mono' }, f.aliases.join(', ')), h('td', {}, f.result_type || ''), h('td', {}, f.doc))));
  dialog({ title: 'Transform functions', width: 900, body: h('div', {}, note('A Transform cell holds one call, or several wrapped in transform(f1(...), f2(...)). Functions over several registers (sum_of ...) define the point from other points.'),
    h('div', { class: 'scrollbox' }, h('div', { class: 'scrollin', style: { overflow: 'auto', maxHeight: '60vh' } }, table))), actions: [{ label: 'Close', primary: true, onClick: (c) => c() }] });
}

function deviceConsumers(d) {
  const res = state.model.resources.canonical.find((c) => c.topic === d.resource);
  const el = h('div', { class: 'card' }, h('h4', {}, 'Consumers'));
  if (!res) { el.append(note('no resource publishes this device')); return el; }
  const aliases = res.aliases.map((t) => state.model.resources.aliases.find((a) => a.topic === t)).filter(Boolean);
  el.append(h('div', { class: 'uby' }, h('div', {}, dot(), ' resource ', uai(res.uai, { onClick: () => navigate('resources', { uai: res.topic }) }), ' ', h('a', { onClick: () => navigate('resources', { uai: res.topic }) }, 'Open ▸')),
    ...aliases.map((a) => h('div', { style: { paddingLeft: '16px' } }, h('span', { class: 'hol', style: { margin: '0 4px 0 0' } }), 'alias ', uai(a.uai, { onClick: () => navigate('resources', { alias: a.topic }) }))),
    ...res.consumers.map((c) => c.kind === 'bridge' ? h('div', {}, '⇄ bridge ', h('a', { onClick: () => navigate('bridges', { bridge: c.name }) }, c.name)) : h('div', {}, '◎ agent ', h('a', { onClick: () => navigate('agents', { identity: c.identity }) }, c.identity)))));
  return el;
}
function deviceChecks(d) {
  const checks = [[d.registry ? 'ok' : 'warn', d.registry ? 'registry exists' : 'no registry']];
  if (d.registry && !d.registry_rows) checks.push(['warn', 'the registry entry is not a CSV table']);
  if (d.registry_rows) {
    const column = transformColumn(Object.keys(d.registry_rows[0] || {}));
    const texts = column ? d.registry_rows.map((r) => r[column]).filter(Boolean) : [];
    const points = pointNames(d.registry_rows);
    const bad = texts.filter((t) => transformChecks.get(t) && !transformChecks.get(t).ok);
    const unknown = texts.flatMap((t) => (transformChecks.get(t)?.references || []).filter((r) => !points.has(r)));
    if (bad.length) checks.push(['err', `${bad.length} transform expression${bad.length === 1 ? '' : 's'} the library rejects`]);
    if (unknown.length) checks.push(['warn', `transforms read points not in this registry: ${[...new Set(unknown)].join(', ')}`]);
    if (texts.length && !bad.length && !unknown.length && texts.every((t) => transformChecks.has(t))) checks.push(['ok', `${texts.length} transform expression${texts.length === 1 ? '' : 's'} compile`]);
  }
  if (false) { const sf = d.registry_rows.filter((r) => /_SF$/.test(r['Point Name'] || '')).map((r) => r['Point Name']); const refs = d.registry_rows.map((r) => r.Transform || '').join(' '); const missing = sf.filter((s) => false); checks.push(['ok', `${sf.length} scale factors`]); }
  if (!d.resource) checks.push(['warn', 'no canonical resource publishes this device']);
  if (d.driver_role && d.driver_role !== 'client' && d.registry_rows && !d.registry_rows.some((r) => (r['Data Source'] || '').toLowerCase() === 'server')) checks.push(['warn', 'a server role without Data Source = server rows']);
  return checks;
}
// The driver's health report for this device's remote (platform.driver health()), keyed by device topic.
function remoteHealthOf(d) {
  const report = state.model.driver_health || {};
  return report[`devices/${d.topic}`] || report[d.topic] || Object.values(report).find((r) => (r.devices || []).includes(`devices/${d.topic}`)) || null;
}
function remoteHealthRows(d) {
  if (!state.model.driver_health_live) return [['remote health', 'not available: the driver did not answer its health RPC', 'warn']];
  const r = remoteHealthOf(d);
  if (!r) return [['remote health', 'not reported: the driver has not configured this device', 'warn']];
  const when = (t) => (t ? ago((Date.now() - Date.parse(t)) / 1000) : '—');
  // One remote (one connection) may serve several devices; the report is the remote's, the failing points are shown
  // for this device only, and the other devices on the remote are named.
  const mine = Object.entries(r.point_errors || {}).filter(([k]) => k.startsWith(`devices/${d.topic}/`));
  const others = (r.devices || []).filter((x) => x !== `devices/${d.topic}`);
  const failing = mine.length;
  const rows = [['remote health', r.status || '—', r.status === 'GOOD' ? 'ok' : r.status === 'BAD' ? 'err' : 'warn'],
    ['polls', `${r.polls ?? 0} · ${r.poll_failures ?? 0} failed${r.consecutive_failures ? ` · ${r.consecutive_failures} in a row` : ''}`, r.consecutive_failures ? 'err' : ''],
    ['last success', when(r.last_success)]];
  if (others.length) rows.push(['remote shared with', others.map((x) => x.replace(/^devices\//, '')).join(', '), 'warn']);
  // the latest error is shown while the remote is failing; once it answers again only the time of the last failure stays
  if (r.last_error && (r.status !== 'GOOD' || r.consecutive_failures)) rows.push(['last error', `${r.last_error} (${when(r.last_failure)})`, 'err']);
  else if (r.last_failure) rows.push(['last failure', `${when(r.last_failure)}, recovered`]);
  if (failing) rows.push(['failing points', `${failing}: ${mine.map(([k]) => k.split('/').pop()).slice(0, 4).join(', ')}${failing > 4 ? ' …' : ''} · ${mine[0][1].slice(0, 90)}`, 'warn']);
  if (r.writes) rows.push(['writes', `${r.writes} · ${r.write_failures ?? 0} failed`, r.write_failures ? 'warn' : '']);
  if (r.protocol && typeof r.protocol === 'object') {
    // what the protocol adds: scalars as they are; a counter block (requests, successes, failures…) as one summary
    const scalars = Object.entries(r.protocol).filter(([k, v]) => k !== 'error' && (v === null || typeof v !== 'object')).map(([k, v]) => `${k} ${v}`);
    const counters = Object.entries(r.protocol).filter(([, v]) => v && typeof v === 'object' && 'requests' in v && v.requests)
      .map(([k, v]) => `${k}: ${v.requests} requests, ${v.failures || 0} failed${v.reconnects ? `, ${v.reconnects} reconnects` : ''}`);
    if (scalars.length) rows.push(['protocol', scalars.join(' · ')]);
    // a served outstation's multiplexed areas: stored instances, the selected one, how full each is
    for (const area of Array.isArray(r.protocol.areas) ? r.protocol.areas : []) {
      const instances = Object.entries(area.instances || {}).map(([slot, i]) => `${slot}: ${i.written}/${i.points}`).join(' · ');
      rows.push([`stored ${area.label}s`, `${area.slots} stored · selected ${area.selected ?? 'none'}${instances ? ' · ' + instances : ''}`]);
    }
    for (const c of counters) rows.push(['counters', c]);
  }
  return rows;
}
function remoteIdOf(d) {
  const r = d.remote_config || {};
  if (d.driver_type === 'modbus') return [r.transport_protocol || 'tcp', r.device_address || r.bind_host || '?', String(r.port || (r.transport_protocol === 'tls' ? 802 : 502)), String(r.unit_id ?? 1)];
  if (d.driver_type === 'dnp3') return ['dnp3', r.host || r.device_address || r.outstation_address || '?', String(r.port || '20000')];
  if (d.driver_type === 'ieee2030_5') return ['2030.5', r.server_url || r.host || r.bind_host || '?'];
  return [d.driver_type || '?', ...Object.values(r).filter((v) => typeof v === 'string' || typeof v === 'number').slice(0, 3).map(String)];
}
export const remoteKeyOf = (config) => (config && config.remote_config && typeof config.remote_config === 'object' ? 'remote_config'
  : config && config.driver_config && typeof config.driver_config === 'object' ? 'driver_config' : 'remote_config');
const serverWord = (type) => ({ modbus: 'slave', dnp3: 'outstation', ieee2030_5: 'server', bacnet: 'device' }[type] || 'server');
const roleLabel = (role, type) => !role || role === 'client' || role === 'master' ? 'client (master)' : `server (${role})`;
const prettify = (n) => n.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const stateEntry = (d) => null;
function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); }

// ---------------------------------------------------------------- actions
async function saveDevice(d, draft) {
  try {
    const config = draft.config;
    for (const k of Object.keys(config)) if (config[k] === null || config[k] === undefined) delete config[k];
    const remoteConfig = config[remoteKeyOf(config)];
    if (remoteConfig) seedDefaults(remoteConfig, ((state.catalog || {}).interfaces || {})[remoteConfig.driver_type || d.driver_type]);
    if (draft.topic && draft.topic !== d.topic) {
      await api.putEntry('platform.driver', `devices/${draft.topic}`, { type: 'json', data: config });
      await api.deleteEntry('platform.driver', d.entry);
      toast(`renamed to devices/${draft.topic}`, 'ok'); await refreshModel(false); navigate('devices', { topic: draft.topic }); return;
    }
    await api.putEntry('platform.driver', d.entry, { type: 'json', data: config });
    toast('saved', 'ok'); await refreshModel(false); navigate('devices', { topic: d.topic });
  } catch (e) { toast(e.message, 'err'); }
}
function deleteDevice(d) {
  const resource = d.resource ? state.model.resources.canonical.find((c) => c.topic === d.resource) : null;
  const dependents = resource ? [{ kind: 'resource', label: resource.topic, open: () => navigate('resources', { uai: resource.topic }), remove: () => removeMapping(resource.topic),
    keepNote: 'its publication topic has no device behind it any more' }, ...dependentsOf(resource)] : [];
  deleteDialog({ label: `devices/${d.topic}`, dependents, extra: note(`The registry ${d.registry || ''} is kept${d.registry_shared_with.length ? ' (shared with ' + d.registry_shared_with.join(', ') + ')' : '; delete it from the Registries list if nothing else uses it'}.`),
    onDelete: async () => { await api.deleteEntry('platform.driver', d.entry); toast('deleted', 'ok'); await refreshModel(false); navigate('devices'); } });
}
function addDevice() {
  const form = { topic: '', driver_type: Object.keys((state.catalog || {}).interfaces || {})[0] || 'modbus', source: 'file', registry: '', name: '' };
  const existing = (state.model.registries || []).map((r) => [r.name, r.name.replace('registry_configs/', '')]);
  const file = h('input', { type: 'file', accept: '.csv,.json,text/csv,application/json' });
  const nameInput = input('', { mono: true, width: '100%', placeholder: 'registry_configs/<last topic segment>.csv', onChange: (v) => (form.name = v) });
  const registryRow = h('span', {});
  const renderRegistry = () => registryRow.replaceChildren(
    form.source === 'existing' ? select(form.registry, existing, { blank: 'choose…', onChange: (v) => (form.registry = v), width: '100%' })
      : form.source === 'file' ? h('div', {}, file, h('div', { style: { marginTop: '6px' } }, nameInput), note('CSV or JSON, as the driver reads it; the name it is stored under in the driver\'s store.'))
      : note('an empty registry named after the topic, to fill in on the device\'s card'));
  renderRegistry();
  let closeAdd = () => {};
  form.kind = 'registry';
  // Only a DNP3 device can be a served IEEE 1815.2 outstation composed from the standard; the choice appears with the
  // driver type and opens the builder on top of this dialog, so leaving the builder comes back here.
  const kindLabel = h('span', { class: 'k' }), kindRow = h('span', {});
  const renderKind = () => {
    const show = form.driver_type === 'dnp3';
    kindLabel.classList.toggle('hidden', !show); kindRow.classList.toggle('hidden', !show);
    kindLabel.replaceChildren(show ? 'Kind' : ''); kindRow.replaceChildren();
    if (!show) { form.kind = 'registry'; return; }
    kindRow.append(radios('add-kind', form.kind, [['registry', 'a device, from a registry'], ['served_1815', 'an IEEE 1815.2 outstation this platform serves, composed from the standard']],
      (v) => { form.kind = v; if (v === 'served_1815') servedOutstationDialog(null, { onCancel: () => { form.kind = 'registry'; renderKind(); }, onProceed: () => closeAdd() }); }));
  };
  closeAdd = dialog({ title: 'Add a device', body: h('div', {}, h('div', { class: 'grid kv1' },
    h('span', { class: 'k' }, 'Topic'), segmentsInput([], { separator: '/', onChange: (v) => (form.topic = v.join('/')) }),
    h('span', { class: 'k' }, 'Driver type'), select(form.driver_type, Object.keys((state.catalog || {}).interfaces || {}).map((i) => [i, i]), { onChange: (v) => { form.driver_type = v; renderKind(); }, width: '200px' }),
    kindLabel, kindRow,
    h('span', { class: 'k' }, 'Registry'), radios('add-registry', form.source, [['file', 'from a file'], ...(existing.length ? [['existing', 'an existing registry']] : []), ['empty', 'empty, to fill in']], (v) => { form.source = v; renderRegistry(); }),
    h('span', { class: 'k' }), registryRow),
    note('Creates the device entry and its registry; the remote settings are edited next, and a resource is declared from the card. Discover does all of it from a scan of the device.')),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Create', primary: true, onClick: async (close) => {
      if (!form.topic) return toast('a topic is required', 'err');
      const chosen = file.files && file.files[0];
      if (form.source === 'file' && !chosen) return toast('choose a registry file', 'err');
      if (form.source === 'existing' && !form.registry) return toast('choose a registry', 'err');
      try {
        const defaultName = `registry_configs/${form.topic.split('/').pop()}.csv`;
        let registry = form.registry;
        if (form.source === 'file') {
          registry = form.name.trim() || defaultName;
          if (!registry.startsWith('registry_configs/')) registry = `registry_configs/${registry}`;
          const text = await chosen.text(); const isJson = chosen.name.endsWith('.json') || text.trim().startsWith('[');
          await api.putEntry('platform.driver', registry, isJson ? { type: 'csv', data: JSON.parse(text) } : { type: 'csv', text });
        } else if (form.source === 'empty') {
          registry = defaultName;
          await api.putEntry('platform.driver', registry, { type: 'csv', text: 'Point Name,Address,Data Type,Writable,Data Source,Units\n' });
        }
        await api.putEntry('platform.driver', `devices/${form.topic}`, { type: 'json', data: { registry_config: `config://${registry}`, remote_config: seedDefaults({ driver_type: form.driver_type, driver_role: 'client' }, ((state.catalog || {}).interfaces || {})[form.driver_type]), driver_type: form.driver_type } });
        close(); toast('device created', 'ok'); await refreshModel(false); navigate('devices', { topic: form.topic, edit: 1 });
      } catch (e) { toast(e.message, 'err'); } } }] });
}
function switchRegistry(d) {
  let chosen = d.registry || '';
  dialog({ title: 'Switch registry', width: 520, body: h('div', {}, select(chosen, (state.model.registries || []).map((r) => [r.name, r.name.replace('registry_configs/', '')]), { onChange: (v) => (chosen = v), width: '100%' }), note('The current registry stays for the devices that still use it.')),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Switch', primary: true, onClick: async (close) => { try { const cfg = { ...d.config, registry_config: `config://${chosen}` }; await api.putEntry('platform.driver', d.entry, { type: 'json', data: cfg }); close(); toast('switched', 'ok'); await refreshModel(false); } catch (e) { toast(e.message, 'err'); } } }] });
}
function copyRegistry(d) {
  if (!d.registry_rows) return toast('no CSV registry to copy', 'err');
  let name = d.registry.replace(/\.csv$/, '') + '_copy.csv';
  dialog({ title: 'Copy registry as new', width: 520, body: h('div', {}, input(name, { mono: true, width: '100%', onChange: (v) => (name = v) }), note('The device switches to the copy; the original stays.')),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Copy', primary: true, onClick: async (close) => { try { const entry = await api.entry('platform.driver', d.registry); await api.putEntry('platform.driver', name, { type: 'csv', text: entry.text }); await api.putEntry('platform.driver', d.entry, { type: 'json', data: { ...d.config, registry_config: `config://${name}` } }); close(); toast('copied', 'ok'); await refreshModel(false); } catch (e) { toast(e.message, 'err'); } } }] });
}
function importRegistry(d) {
  const file = h('input', { type: 'file', accept: '.csv,.json,text/csv,application/json' });
  dialog({ title: 'Import registry', width: 520, body: h('div', {}, file, note(' CSV or JSON. Replaces the rows of the device\'s registry.')),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Import', primary: true, onClick: async (close) => {
      const f = file.files && file.files[0]; if (!f) return toast('choose a file', 'err');
      try { const text = await f.text(); const isJson = f.name.endsWith('.json') || text.trim().startsWith('[');
        const name = d.registry || `registry_configs/${d.topic.split('/').pop()}.csv`;
        await api.putEntry('platform.driver', name, isJson ? { type: 'csv', data: JSON.parse(text) } : { type: 'csv', text });
        if (!d.registry) await api.putEntry('platform.driver', d.entry, { type: 'json', data: { ...d.config, registry_config: `config://${name}` } });
        close(); toast('imported', 'ok'); await refreshModel(false); } catch (e) { toast(e.message, 'err'); } } }] });
}
async function exportRegistry(d) {
  if (!d.registry) return toast('no registry', 'err');
  const entry = await api.entry('platform.driver', d.registry);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([entry.text], { type: 'text/csv' })); a.download = d.registry.split('/').pop(); a.click();
}
async function deleteRegistry(name) { try { await api.deleteEntry('platform.driver', name); toast('deleted', 'ok'); await refreshModel(false); } catch (e) { toast(e.message, 'err'); } }


// Discover (design DS1/DS2): Source asks for what the generator needs; Review is read-only; the result is one pending set.
function discoverDialog(existing = null) {
  const form = existing || { protocol: 'sunspec', source: 'unit', dnp3_source: 'outstation', host: '', port: '', unit: 1, master_id: '', outstation_id: '', role: 'client', scaling: 'driver', topic: '', publish: 'multi', interval: '', registry_name: '', file: null, device_format: '',
    cert_path: '', key_path: '', ca_path: '', pin: '' };
  const where = h('div', { class: 'grid kv1' });
  const fileInput = () => h('input', { type: 'file', accept: '.json', onChange: (e) => (form.file = e.target.files[0]) });
  const renderWhere = () => {
    where.replaceChildren(h('span', { class: 'k' }, 'Protocol'), select(form.protocol, [['sunspec', 'SunSpec (Modbus)'], ['dnp3', 'DNP3 (IEEE 1815.2 profile)'], ['ieee2030_5', 'IEEE 2030.5 (mirror of a device)']], { onChange: (v) => { form.protocol = v; renderWhere(); }, width: '260px' }));
    if (form.protocol === 'sunspec') {
      where.append(h('span', { class: 'k' }, 'Source'), radios('disc-src', form.source, [['unit', 'a reachable unit'], ['file', 'a pysunspec2 scan file']], (v) => { form.source = v; renderWhere(); }));
      if (form.source === 'unit') where.append(
        h('span', { class: 'k' }, form.role === 'client' ? 'Address' : 'Bind host'), input(form.host, { mono: true, width: '220px', placeholder: form.role === 'client' ? '192.168.1.20' : '0.0.0.0', onChange: (v) => (form.host = v) }),
        h('span', { class: 'k' }, 'Port'), input(form.port, { num: true, width: '90px', placeholder: '502', onChange: (v) => (form.port = v) }),
        h('span', { class: 'k' }, 'Unit id'), input(form.unit, { num: true, width: '90px', onChange: (v) => (form.unit = v) }));
      else where.append(h('span', { class: 'k' }, 'Scan file'), fileInput());
      where.append(h('span', { class: 'k' }, 'Role ', info('client: the platform polls a unit it reaches at the address above. server: the platform serves the registry as a Modbus unit on the bind host and port, to a master that polls it.')), radios('disc-role', form.role, [['client', 'client (master)'], ['server', 'server (slave)']], (v) => { form.role = v; renderWhere(); }),
        h('span', { class: 'k' }, 'Scale factors applied by: ', info("Who turns SunSpec's raw integers into engineering values with the _SF scale factors. driver: each scaled point carries sunssf(<its _SF register>) in the registry's Transform column; the driver publishes engineering values and the _SF points are not published. service: the driver publishes the raw registers and the _SF points, and the service's device-format transform scales them.")),
        select(form.scaling, [['driver', 'driver'], ['service', 'service']], { onChange: (v) => (form.scaling = v), width: '200px' }));
    }
    if (form.protocol === 'dnp3') {
      // IEEE 1815.2 fixes what every index means; a device adds only which indexes it has. An integrity poll of a
      // reachable outstation lists them; a device profile file (the test tool's JSON) does the same for one not reachable yet.
      where.append(h('span', { class: 'k' }, 'Source'), radios('disc-dnp3-src', form.dnp3_source, [['outstation', 'a reachable outstation'], ['file', 'an IEEE 1815.2 profile file']], (v) => { form.dnp3_source = v; renderWhere(); }));
      if (form.dnp3_source === 'file') where.append(h('span', { class: 'k' }, 'Profile ', info('An IEEE 1815.2 device profile (JSON) from the test tool or the vendor: its point list stands in for the scan.')), fileInput());
      // The role decides what the address is: a master reaches an outstation at it; a served outstation listens on it.
      const served = form.role !== 'client';
      where.append(
        h('span', { class: 'k' }, served ? 'Bind host ' : 'Outstation address ', info(served ? 'The interface the platform\'s outstation listens on for the external master; 0.0.0.0 is every interface.' : 'Where this platform, as the master, reaches the outstation.')),
        input(form.host, { mono: true, width: '100%', placeholder: served ? '0.0.0.0' : '127.0.0.1', onChange: (v) => (form.host = v) }),
        h('span', { class: 'k' }, 'Port'), input(form.port, { num: true, width: '90px', placeholder: '20000', onChange: (v) => (form.port = v) }),
        h('span', { class: 'k' }, 'Master id ', info(served ? 'The DNP3 link address of the external master that polls this outstation.' : 'The DNP3 link address this platform uses as the master.')), input(form.master_id, { num: true, width: '90px', placeholder: '2', onChange: (v) => (form.master_id = v) }),
        h('span', { class: 'k' }, 'Outstation id ', info(served ? 'The DNP3 link address this outstation answers to.' : 'The DNP3 link address of the outstation.')), input(form.outstation_id, { num: true, width: '90px', placeholder: '1', onChange: (v) => (form.outstation_id = v) }),
        h('span', { class: 'k' }, 'Role ', info('client: the platform is the master of an outstation it reaches. server: the platform serves the registry as an outstation to an external master; a profile file (what that master expects) is the usual source, since there is nothing to scan yet.')),
        radios('disc-role', form.role, [['client', 'client (master)'], ['server', 'server (outstation)']], (v) => { form.role = v; renderWhere(); }));
    }
    if (form.protocol === 'ieee2030_5') {
      // The 2030.5 device in the platform is a client that represents (mirrors) a physical device towards a utility or
      // aggregator server: it reports that device's capability, settings, status and readings and takes the server's
      // controls for it. Its registry is derived from the format of the resource the mirrored device publishes.
      const mirrorable = state.model.devices.filter((d) => d.resource);
      where.append(h('span', { class: 'k' }, 'Device to mirror ', info('The 2030.5 client represents another device of this platform towards the server: it reports that device\'s capability, settings, status and readings and receives controls for it. Its registry is derived from the format of the resource that device publishes, so discover the device first.')),
        mirrorable.length
          ? select('', mirrorable.map((d) => [d.topic, d.topic]), { blank: 'choose…', width: '100%', onChange: (v) => { const d = state.model.devices.find((x) => x.topic === v); const res = d && state.model.resources.canonical.find((c) => c.topic === d.resource); form.device_format = res ? res.format : ''; } })
          : note('No device publishes a resource yet. Discover the device to be represented first (the inverter, for instance); its resource\'s format decides what the 2030.5 client can report and accept.'),
        h('span', { class: 'k' }, 'Server URL'), input(form.host, { mono: true, width: '100%', placeholder: 'https://127.0.0.1:8443', onChange: (v) => (form.host = v) }),
        // The client's identity towards the server: a certificate the server knows (its LFDI is derived from it), its
        // key, and the CA that signed the server's certificate. Paths on the platform host. Without them the client
        // cannot register and every point reads "Server not registered".
        h('span', { class: 'k' }, 'Client certificate ', info('Path, on the platform host, of the PEM certificate this client presents; the server must know it (its LFDI). In the showroom: icmstack register sep2-server --print names the files.')), input(form.cert_path, { mono: true, width: '100%', placeholder: '/path/to/client.crt', onChange: (v) => (form.cert_path = v) }),
        h('span', { class: 'k' }, 'Client key'), input(form.key_path, { mono: true, width: '100%', placeholder: '/path/to/client.key', onChange: (v) => (form.key_path = v) }),
        h('span', { class: 'k' }, 'CA certificate ', info('The CA that signed the server\'s certificate, so the client trusts it.')), input(form.ca_path, { mono: true, width: '100%', placeholder: '/path/to/ca.crt', onChange: (v) => (form.ca_path = v) }),
        h('span', { class: 'k' }, 'PIN ', info('The registration PIN the server expects for this device, when it uses one.')), input(form.pin, { num: true, width: '120px', placeholder: 'none', onChange: (v) => (form.pin = v) }),
        h('span', { class: 'k' }, 'Role'), radios('disc-role', form.role, [['client', 'client'], ['server', 'server']], (v) => (form.role = v)));
    }
  };
  renderWhere();
  const becomes = h('div', { class: 'grid kv1' },
    h('span', { class: 'k' }, 'Topic ', info("Free-form. It names the device entry and the resource's RPC topic; with devices/ in front it is the UAI of the resource the device publishes.")), input(form.topic, { mono: true, width: '100%', placeholder: 'site1/feeder1/pv_inverter', onChange: (v) => (form.topic = v) }),
    h('span', { class: 'k' }, 'Publishes'), radios('disc-pub', form.publish, [['all', 'all'], ['multi', 'multi']], (v) => (form.publish = v)),
    h('span', { class: 'k' }, 'Interval'), h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, input(form.interval, { num: true, width: '90px', placeholder: '60', onChange: (v) => (form.interval = v) }), note('s')),
    h('span', { class: 'k' }, 'Registry name'), input(form.registry_name, { mono: true, width: '100%', placeholder: 'registry_configs/<last topic segment>.csv', onChange: (v) => (form.registry_name = v) }));
  const body = h('div', {}, h('div', { class: 'steps' }, h('span', { class: 'on' }, '1 Source'), h('span', {}, '2 Review')),
    h('div', { class: 'two', style: { gap: '24px' } }, h('div', {}, h('h3', { style: { marginTop: 0 } }, 'Where it comes from'), where), h('div', {}, h('h3', { style: { marginTop: 0 } }, 'What it becomes'), becomes)));
  const close = dialog({ title: 'Discover a device', width: 900, body, actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Scan and review ▸', primary: true, onClick: async () => {
    if (!form.topic) return toast('a topic is required', 'err');
    const options = { topic: form.topic, publish: form.publish, role: form.role, scaling: form.scaling };
    if (form.interval) options.interval = Number(form.interval);
    if (form.registry_name) options.registry_name = form.registry_name;
    if (form.protocol === 'sunspec') {
      if (form.source === 'file') { if (!form.file) return toast('choose a scan file', 'err'); options.device_json = await form.file.text(); }
      else { if (!form.host && form.role === 'client') return toast('an address is required', 'err'); if (form.host) options[form.role === 'client' ? 'host' : 'bind_host'] = form.host; options.port = Number(form.port) || 502; options.unit = Number(form.unit) || 1; }
    }
    if (form.protocol === 'dnp3') {
      if (form.dnp3_source === 'file') { if (!form.file) return toast('choose a profile file', 'err'); options.profile_json = await form.file.text(); }
      else if (!form.host && form.role === 'client') return toast('an outstation address is required', 'err');
      if (form.host) options[form.role === 'client' ? 'outstation_ip' : 'bind_host'] = form.host;      // a served outstation listens; it reaches nothing
      if (form.port) options.port = Number(form.port);
      if (form.master_id !== '') options.master_id = Number(form.master_id);
      if (form.outstation_id !== '') options.outstation_id = Number(form.outstation_id);
    }
    if (form.protocol === 'ieee2030_5') {
      if (!form.device_format) return toast('choose the device to mirror', 'err');
      if (form.role === 'client' && (!form.cert_path || !form.key_path)) return toast('the client certificate and key are required: the server identifies this device by them', 'err');
      options.device_format = form.device_format; if (form.host) options.server_url = form.host;
      for (const k of ['cert_path', 'key_path', 'ca_path']) if (form[k]) options[k] = form[k].trim();
      if (form.pin !== '') options.pin = Number(form.pin);
    }
    toast('scanning…');
    try { const result = await api.discover(form.protocol, options); close(); reviewDialog(result, form, 'Discover a device', () => discoverDialog(form)); } catch (e) { toast(`discovery failed: ${e.message}`, 'err'); }
  } }] });
}

// A served IEEE 1815.2 outstation (design: nothing is discovered; the points are what we decide to serve). The standard
// fixes what every index means, so the choice is which indexes: a conformance core, function groups and their optional
// points, with output/read-back pairs kept together; or a file (profile or registry) checked against the standard. The
// service composes, validates and returns the same pending set Discover does: registry, device entry, format, transforms
// and the canonical resource.
async function servedOutstationDialog(existing = null, host = null) {
  let catalog;
  try { catalog = await api.dnp3Functions(); } catch (e) { return toast(`the IEEE 1815.2 catalog is not available: ${e.message}`, 'err'); }
  const groups = catalog.groups || [], curvesCap = catalog.curves || {}, scheduleAreas = catalog.schedules || [], equipment = catalog.equipment || [];
  const form = existing || { topic: '', bind_host: '', port: '', master_id: '', outstation_id: '', conformance: '1815', source: 'compose', publish: 'multi', interval: '', registry_name: '', file: null,
    chosen: {}, optional: {},                 // group key -> true; group key -> Set of optional point names
    allOptional: false,
    curves: { serve: null, pairs: '', stored: '' },      // serve null: follow the chosen functions
    schedules: Object.fromEntries(scheduleAreas.map((a) => [a.key, { serve: false, held: '', entries: '' }])),
    equipment: {} };
  const floor = (floors) => (floors || {})[form.conformance] || 0;
  const groupByKey = Object.fromEntries(groups.map((g) => [g.key, g]));
  const curvesReferenced = () => groups.filter((g) => form.chosen[g.key] && g.references_curves).map((g) => g.purpose);
  const curvesServed = () => (form.curves.serve === null ? curvesReferenced().length > 0 : form.curves.serve);

  // ---- the running estimate
  const counts = h('span', { class: 'note' });
  const refreshCounts = () => {
    const core = (catalog.conformance.find((c) => c.key === form.conformance) || {}).points || 0;
    const chosen = groups.filter((g) => form.chosen[g.key]);
    let n = core + chosen.reduce((sum, g) => sum + g.mandatory_1815 + g.mandatory_1547 + (form.optional[g.key] ? form.optional[g.key].size : 0), 0);
    if (curvesServed()) n += (curvesCap.header_points || 0) + Math.max(Number(form.curves.pairs) || 0, floor(curvesCap.pairs_floor) || 4) * (curvesCap.points_per_pair || 4);
    for (const area of scheduleAreas) {
      const sel = form.schedules[area.key];
      if (sel.serve) n += (area.header_points || 0) + Math.max(Number(sel.entries) || 0, floor(area.entries_floor)) * (area.points_per_entry || 0) + Math.max(Number(sel.held) || 0, floor(area.blocks_floor)) * (area.points_per_block || 0);
    }
    n += equipment.filter((e) => form.equipment[e.key]).reduce((sum, e) => sum + e.points, 0);
    counts.textContent = `about ${n} points before pairing and the conformance overlap: ${core} in the conformance core, ${chosen.length} function group${chosen.length === 1 ? '' : 's'} chosen`;
  };

  // ---- function groups: a tick, and the group's optional points chosen one by one in a second dialog
  const optionalButtons = {};
  const optionalLabel = (g) => `optional points ▸ ${form.optional[g.key] ? form.optional[g.key].size : 0} of ${g.optional}`;
  const optionalDialog = (g) => {
    const selected = new Set(form.optional[g.key] || []);
    const byName = Object.fromEntries(g.optional_points.map((p) => [p.name, p]));
    const boxes = {};
    const sync = () => { for (const [name, box] of Object.entries(boxes)) box.checked = selected.has(name); };
    const toggle = (p, on) => {
      // an output and the input that reads it back travel together: ticking one ticks the other when it is optional too
      for (const name of [p.name, p.pair].filter((n) => n && byName[n])) { if (on) selected.add(name); else selected.delete(name); }
      sync();
    };
    const rows = g.optional_points.map((p) => {
      const box = checkbox(selected.has(p.name), (v) => toggle(p, v)); boxes[p.name] = box;
      // Columns sized to their content: a 61850 identifier such as MMXU0.TotW.rangeC.hLim is far wider than a point name,
      // and a fixed column made the two run into each other.
      return h('div', { class: 'optpt', style: { display: 'grid', gridTemplateColumns: 'minmax(90px, max-content) minmax(140px, max-content) minmax(0, 1fr)', gap: '6px 14px', alignItems: 'baseline', padding: '3px 0' } },
        h('label', { class: 'chk', style: { whiteSpace: 'nowrap' } }, box, h('span', { class: 'mono' }, p.name)), h('span', { class: 'mono note', style: { overflowWrap: 'anywhere' } }, p.uid),
        h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, p.description, p.pair && byName[p.pair] ? note(` · with ${p.pair}`) : null));
    });
    const bar = h('div', { class: 'bar', style: { margin: '0 0 8px' } }, btn('All', () => { g.optional_points.forEach((p) => selected.add(p.name)); sync(); }), btn('None', () => { selected.clear(); sync(); }),
      note(` ${g.purpose}: ${g.mandatory_1815} mandatory points are served in any case; these are the group's optional ones.`));
    dialog({ title: `${g.purpose}: optional points`, width: 820, body: h('div', {}, bar, h('div', { style: { maxHeight: '420px', overflow: 'auto' } }, ...rows)),
      actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Use these', primary: true, onClick: (c) => {
        form.optional[g.key] = selected; if (selected.size) form.chosen[g.key] = true;
        if (selected.size !== g.optional) form.allOptional = false;
        renderGroups(); refreshCounts(); c(); } }] });
  };
  const groupsArea = h('div', {});
  const sections = [['functions', 'Functions', 'the DER functions of 1815.2: each brings its mandatory points, and the optional points chosen for it'],
    ['extensions', 'Extensions', 'vendor and experimental areas']];
  const groupRow = (g) => {
    const chosen = checkbox(!!form.chosen[g.key], (v) => { form.chosen[g.key] = v; if (v && form.allOptional) form.optional[g.key] = new Set(g.optional_points.map((p) => p.name)); if (!v) delete form.optional[g.key]; renderGroups(); refreshCounts(); renderCapabilities(); });
    const button = btn(optionalLabel(g), () => optionalDialog(g)); optionalButtons[g.key] = button;
    return h('div', { class: 'fgroup', style: { display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: '6px 10px', alignItems: 'center', padding: '2px 0' } },
      h('label', { class: 'chk' }, chosen, h('span', {}, g.purpose, g.references_curves ? note(' · uses curves') : null)),
      h('span', { class: 'note' }, `${g.mandatory_1815} mandatory${g.description ? ' · ' + g.description : ''}`), g.optional ? button : h('span', { class: 'note' }, 'no optional points'));
  };
  const openSections = {};
  const renderGroups = () => groupsArea.replaceChildren(
    h('div', { style: { margin: '6px 0' } }, h('label', { class: 'chk' }, checkbox(form.allOptional, (v) => {
      form.allOptional = v;
      for (const g of groups) if (form.chosen[g.key]) form.optional[g.key] = v ? new Set(g.optional_points.map((p) => p.name)) : new Set();
      renderGroups(); refreshCounts(); }), h('span', {}, 'include every optional point of the chosen groups'), note(' (sets each group\'s choice; a group can still be narrowed afterwards)'))),
    ...sections.filter(([key]) => groups.some((g) => g.section === key)).map(([key, label, tip]) =>
      section(label, () => h('div', {}, ...groups.filter((g) => g.section === key).map(groupRow)), { collapsed: true, open: openSections[key] ?? key === 'functions', note: tip })));
  groupsArea.addEventListener('click', (e) => { const head = e.target.closest('.rsec.col > h5'); if (head) { const label = head.textContent.trim().split(' · ')[0]; const entry = sections.find(([, l]) => label.startsWith(l)); if (entry) openSections[entry[0]] = !head.nextSibling.classList.contains('hidden'); } });

  // ---- capabilities: sized, not ticked
  const capabilities = h('div', {});
  const openCaps = { schedules: false, equipment: false };     // re-rendering must not fold a section the user opened
  capabilities.addEventListener('click', (e) => { const head = e.target.closest('.rsec.col > h5'); if (!head) return; const wrap = head.closest('.cap-schedules, .cap-equipment'); if (wrap) openCaps[wrap.className.replace('cap-', '')] = !head.nextSibling.classList.contains('hidden'); });
  const num = (value, placeholder, onChange, width = '80px') => input(value, { num: true, width, placeholder, onChange });
  const renderCapabilities = () => {
    const referenced = curvesReferenced();
    const served = curvesServed();
    const pairsFloor = floor(curvesCap.pairs_floor);
    const curveBody = h('div', { class: 'grid kv1' },
      h('span', { class: 'k' }, 'Needed by'), h('span', {}, referenced.length ? referenced.join(', ') : h('span', { class: 'note' }, 'no chosen function references a curve')),
      h('span', { class: 'k' }, 'Serve the buffer'), h('label', { class: 'chk' }, checkbox(served, (v) => { form.curves.serve = v; renderCapabilities(); refreshCounts(); }), h('span', {}, 'serve the curve edit buffer')),
      h('span', { class: 'k' }), h('span', { class: 'note' }, form.curves.serve === null
        ? (referenced.length ? `served automatically: ${referenced.join(', ')} use${referenced.length === 1 ? 's' : ''} curves` : 'not served: no chosen function uses a curve; it is served automatically once one does')
        : form.curves.serve ? 'served by choice' : (referenced.length ? `not served by choice: ${referenced.join(', ')} cannot be given curves` : 'not served by choice')),
      ...(served ? [
        h('span', { class: 'k' }, 'Pairs per curve ', info(`X/Y pairs the edit buffer exposes, 1 to ${curvesCap.pairs_max || 100}. The conformance level makes the first ${pairsFloor || 'none'} mandatory; fewer cannot be served.`)),
        h('span', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, num(form.curves.pairs, String(pairsFloor || 4), (v) => { form.curves.pairs = v; refreshCounts(); }), note(`floor ${pairsFloor}`)),
        h('span', { class: 'k' }, 'Curves stored ', info('How many curves the outstation keeps behind the buffer, selected by index. The point map has no point for it; it is recorded on the device for the served role to honour.')),
        num(form.curves.stored, '4', (v) => (form.curves.stored = v))] : []));
    const scheduleBodies = scheduleAreas.map((area) => {
      const sel = form.schedules[area.key];
      const heldFloor = floor(area.blocks_floor), entriesFloor = floor(area.entries_floor);
      return h('div', { class: 'grid kv1', style: { marginTop: '6px' } },
        h('span', { class: 'k' }, area.label), h('label', { class: 'chk' }, checkbox(sel.serve, (v) => { sel.serve = v; renderCapabilities(); refreshCounts(); }), h('span', {}, `serve ${area.label.toLowerCase()}`)),
        h('span', { class: 'k' }), h('span', { class: 'note' }, heldFloor
          ? `the conformance level makes ${heldFloor} schedules and ${entriesFloor} entries mandatory, so that much is in the core whether served here or not; serving sets the size`
          : 'not required at this conformance level; serve to choose how many schedules and entries'),
        ...(sel.serve ? [
          h('span', { class: 'k' }, 'Schedules held ', info(`Status blocks served, 1 to ${area.blocks_max}; floor ${heldFloor} at this conformance level.`)), h('span', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, num(sel.held, String(heldFloor || 4), (v) => { sel.held = v; refreshCounts(); }), note(`floor ${heldFloor}`)),
          h('span', { class: 'k' }, 'Entries per schedule ', info(`Points of the edit buffer, 1 to ${area.entries_max}; floor ${entriesFloor}.`)), h('span', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, num(sel.entries, String(entriesFloor || 10), (v) => { sel.entries = v; refreshCounts(); }), note(`floor ${entriesFloor}`))] : []));
    });
    const equipmentBody = h('div', {}, ...equipment.map((e) => h('div', { class: 'eqblock', style: { padding: '2px 0' } }, h('label', { class: 'chk' }, checkbox(!!form.equipment[e.key], (v) => { form.equipment[e.key] = v; refreshCounts(); }), h('span', {}, e.label), note(` · ${e.points} points, one instance`)))));
    capabilities.replaceChildren(
      h('div', { class: 'cap-curves' }, section('Curves', curveBody, { collapsed: true, open: true, note: 'one edit buffer the master fills, referenced by index from the functions' })),
      h('div', { class: 'cap-schedules' }, section('Schedules', h('div', {}, ...scheduleBodies), { collapsed: true, open: openCaps.schedules, note: 'an edit buffer and a status block per stored schedule; a capability of the device, not of a function' })),
      h('div', { class: 'cap-equipment' }, section('Equipment blocks', equipmentBody, { collapsed: true, open: openCaps.equipment, note: 'repeated per meter, DER unit, inverter or battery; the point list defines one instance of each' })));
  };
  renderGroups(); renderCapabilities(); refreshCounts();

  const composeBody = h('div', {}, groupsArea, capabilities);
  const fileRow = h('div', {}, h('input', { type: 'file', accept: '.json,.csv', onChange: (e) => (form.file = e.target.files[0]) }),
    note(' An IEEE 1815.2 profile (JSON) or a dnp3 registry (CSV with AI_/AO_/BI_/BO_/CTR_ point names). Taken as given, then checked against the standard for the conformance chosen.'));
  const sourceArea = h('div', {});
  const renderSource = () => sourceArea.replaceChildren(form.source === 'compose' ? composeBody : fileRow);
  renderSource();
  const what = h('div', {},
    h('div', { class: 'grid kv1' },
      h('span', { class: 'k' }, 'Conformance ', info('What the outstation claims: its mandatory points are always served and the result is checked for them. none: only what is chosen below.')),
      radios('serve-conf', form.conformance, catalog.conformance.map((c) => [c.key, `${c.label}${c.points ? ` (${c.points} points)` : ''}`]), (v) => { form.conformance = v; renderCapabilities(); refreshCounts(); }),
      h('span', { class: 'k' }, 'Points'), radios('serve-src', form.source, [['compose', 'composed from the standard'], ['file', 'from a profile or registry file']], (v) => { form.source = v; renderSource(); })),
    sourceArea, h('div', { style: { marginTop: '6px' } }, counts));
  const becomes = h('div', { class: 'grid kv1' },
    h('span', { class: 'k' }, 'Topic ', info("Free-form. It names the device entry and the resource's RPC topic; with devices/ in front it is the UAI of the resource.")), input(form.topic, { mono: true, width: '100%', placeholder: 'site1/feeder1/der_outstation', onChange: (v) => (form.topic = v.trim().replace(/^\/|\/$/g, '')) }),
    h('span', { class: 'k' }, 'Bind host ', info('The interface the outstation listens on for the external master; 0.0.0.0 is every interface.')), input(form.bind_host, { mono: true, width: '100%', placeholder: '0.0.0.0', onChange: (v) => (form.bind_host = v) }),
    h('span', { class: 'k' }, 'Port'), input(form.port, { num: true, width: '90px', placeholder: '20000', onChange: (v) => (form.port = v) }),
    h('span', { class: 'k' }, 'Master id ', info('The DNP3 link address of the external master that polls this outstation.')), input(form.master_id, { num: true, width: '90px', placeholder: '2', onChange: (v) => (form.master_id = v) }),
    h('span', { class: 'k' }, 'Outstation id ', info('The DNP3 link address this outstation answers to.')), input(form.outstation_id, { num: true, width: '90px', placeholder: '1', onChange: (v) => (form.outstation_id = v) }),
    h('span', { class: 'k' }, 'Publishes'), radios('serve-pub', form.publish, [['all', 'all'], ['multi', 'multi']], (v) => (form.publish = v)),
    h('span', { class: 'k' }, 'Interval'), h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, input(form.interval, { num: true, width: '90px', placeholder: '60', onChange: (v) => (form.interval = v) }), note('s')),
    h('span', { class: 'k' }, 'Registry name'), input(form.registry_name, { mono: true, width: '100%', placeholder: 'registry_configs/<last topic segment>.csv', onChange: (v) => (form.registry_name = v) }));
  const body = h('div', {}, h('div', { class: 'steps' }, h('span', { class: 'on' }, '1 Points'), h('span', {}, '2 Review')),
    h('div', { class: 'two', style: { gap: '24px' } }, h('div', {}, h('h3', { style: { marginTop: 0 } }, 'What it serves'), what), h('div', {}, h('h3', { style: { marginTop: 0 } }, 'What it becomes'), becomes)));
  const close = dialog({ title: 'Serve an IEEE 1815.2 outstation', width: 1040, body, actions: [{ label: 'Cancel', onClick: (c) => { c(); if (host && host.onCancel) host.onCancel(); } }, { label: 'Compose and review ▸', primary: true, onClick: async () => {
    if (!form.topic) return toast('a topic is required', 'err');
    const options = { topic: form.topic, publish: form.publish, role: 'server', conformance: form.conformance, validate: true };
    if (form.bind_host) options.bind_host = form.bind_host.trim();
    if (form.port) options.port = Number(form.port);
    if (form.master_id !== '') options.master_id = Number(form.master_id);
    if (form.outstation_id !== '') options.outstation_id = Number(form.outstation_id);
    if (form.interval) options.interval = Number(form.interval);
    if (form.registry_name) options.registry_name = form.registry_name;
    if (form.source === 'compose') {
      const functions = groups.filter((g) => form.chosen[g.key]).map((g) => {
        const chosen = form.optional[g.key] ? [...form.optional[g.key]] : [];
        return { key: g.key, optional: chosen.length === g.optional && g.optional > 0 ? true : chosen };
      });
      const schedules = Object.fromEntries(scheduleAreas.filter((a) => form.schedules[a.key].serve).map((a) => [a.key, { held: Number(form.schedules[a.key].held) || 0, entries: Number(form.schedules[a.key].entries) || 0 }]));
      const equipmentKeys = equipment.filter((e) => form.equipment[e.key]).map((e) => e.key);
      if (!functions.length && form.conformance === 'none' && !Object.keys(schedules).length && !equipmentKeys.length) return toast('choose a conformance level, a function group, schedules or an equipment block', 'err');
      const curves = curvesServed() ? { pairs: Number(form.curves.pairs) || 0, ...(form.curves.stored ? { stored: Number(form.curves.stored) } : {}) } : false;
      options.compose = { functions, curves, schedules, equipment: equipmentKeys };
    } else {
      if (!form.file) return toast('choose a profile or registry file', 'err');
      const text = await form.file.text();
      if (form.file.name.toLowerCase().endsWith('.csv') || !text.trim().startsWith('{')) options.registry_csv = text; else options.profile_json = text;
    }
    toast('composing…');
    try { const result = await api.discover('dnp3', options); close(); if (host && host.onProceed) host.onProceed(); reviewDialog(result, { protocol: 'dnp3', role: 'server', publish: form.publish }, 'Serve an IEEE 1815.2 outstation', () => servedOutstationDialog(form)); }
    catch (e) { toast(`composition failed: ${e.message}`, 'err'); }
  } }] });
}

function reviewDialog(result, form, title = 'Discover a device', back = null) {
  const entries = result.entries || [];
  const registry = entries.find((e) => e.type === 'csv');
  const rows = (registry && registry.data) || [];
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const grid = h('table', { class: 'grid-table' }, h('tr', {}, ...columns.map((c) => h('th', { title: c === displayColumn(c, columns) ? undefined : `${c} in the file` }, displayColumn(c, columns)))), ...rows.slice(0, 300).map((r) => h('tr', {}, ...columns.map((c) => h('td', { class: /name|address|index/i.test(c) ? 'mono' : '' }, String(r[c] ?? ''))))));
  const identity = Object.entries(result.identity || {}).map(([k, v]) => `${k} ${v}`).join(' · ');
  const summary = h('div', { class: 'note', style: { marginBottom: '8px' } }, identity ? `${identity} · ` : '', result.models ? `models ${result.models.join(', ')} · ` : '', `${result.points ?? rows.length} points`);
  if (result.remote_id) summary.append(' · device UAI ', uai(result.remote_id, { size: 'small' }));
  dialog({ title, width: 900, body: h('div', {},
    h('div', { class: 'steps' }, h('span', {}, `1 Source · ${form.protocol} · ${result.source || ''} · ${form.role} · ${form.publish}`), h('span', { class: 'on' }, '2 Review')),
    summary,
    h('h3', {}, 'Will create as one pending set'),
    h('table', {}, h('tr', {}, h('th', {}, 'identity'), h('th', {}, 'entry'), h('th', {}, 'content')), ...entries.map((e) => h('tr', {}, h('td', {}, e.identity), h('td', { class: 'mono' }, e.name), h('td', {}, e.summary || e.type)))),
    h('h3', {}, 'Registry ', note('· read-only here; edit it on the device after applying')),
    h('div', { style: { overflow: 'auto', maxHeight: '240px', border: '1px solid var(--line)', borderRadius: '6px' } }, grid),
    (result.notes || []).length ? h('div', { class: 'note', style: { marginTop: '8px' } }, 'Notes: ', (result.notes || []).join(' · ')) : null),
    actions: [{ label: '◂ Back', onClick: (c) => { c(); (back || (() => discoverDialog(form)))(); } }, { label: 'Add to pending changes ▸', primary: true, onClick: async (c) => {
      try {
        for (const e of entries) {
          const remoteConfig = e.identity === 'platform.driver' && e.data ? e.data[remoteKeyOf(e.data)] : null;
          if (remoteConfig) seedDefaults(remoteConfig, ((state.catalog || {}).interfaces || {})[remoteConfig.driver_type || e.data.driver_type]);
        }
        await api.addPending(entries); toast('added to the pending set', 'ok'); c(); await refreshModel(false); navigate('pending'); } catch (e) { toast(e.message, 'err'); }
    } }] });
}
