const $ = (q) => document.querySelector(q);
const $$ = (q) => [...document.querySelectorAll(q)];

const VALID_VIEWS = new Set(['dashboard', 'organizations', 'clients', 'machines', 'commands', 'enrollment', 'webhooks']);

const ROLE_PERMISSIONS = {
  platform_owner: ['*'],
  support_admin: [
    'clients:read', 'clients:manage', 'machines:read', 'machines:manage',
    'agents:read', 'agents:enroll', 'agents:revoke', 'agents:update',
    'jobs:read', 'jobs:execute', 'executions:read', 'executions:cancel',
    'diagnostics:read', 'diagnostics:request', 'webhooks:read', 'webhooks:manage',
    'audit:read', 'integrations:manage',
  ],
  support_operator: [
    'clients:read', 'machines:read', 'agents:read', 'jobs:read',
    'jobs:execute', 'executions:read', 'diagnostics:read', 'diagnostics:request',
  ],
  viewer: ['clients:read', 'machines:read', 'agents:read', 'jobs:read', 'executions:read'],
  auditor: ['clients:read', 'machines:read', 'agents:read', 'jobs:read', 'executions:read', 'audit:read'],
};

const state = {
  me: null,
  principal: null,
  summary: null,
  organizations: [],
  clients: [],
  machines: [],
  executions: [],
  executionsPageInfo: { hasNextPage: false, endCursor: null },
  socket: null,
  view: 'dashboard',
  enrollmentToken: '',
  clientOrder: { key: 'name', ascending: true },
  machineOrder: { key: 'displayName', ascending: true },
  executionOrder: { key: 'startedAt', ascending: false },
};

const statusNames = {
  online: 'Online',
  offline: 'Offline',
  unlinked: 'Sem agente',
  blocked: 'Bloqueado',
  active: 'Ativo',
  inactive: 'Inativo',
  suspended: 'Suspenso',
  archived: 'Arquivado',
  succeeded: 'Concluído',
  failed: 'Falhou',
  running: 'Executando',
  queued: 'Em fila',
  dispatched: 'Enviado',
  accepted: 'Aceito',
  cancelled: 'Cancelado',
  expired: 'Expirado',
  revoked: 'Revogado',
  dead_letter: 'Falha definitiva',
};

const number = new Intl.NumberFormat('pt-BR');
const compare = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const esc = (v) => String(v ?? '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

const activeCommandKeys = new Map();
const loadTracker = { seq: 0, controller: null };
const commandsTracker = { seq: 0, controller: null };
const webhooksTracker = { seq: 0, controller: null };
const apiKeysTracker = { seq: 0, controller: null };

let previousFocus = null;
let reconnectDelay = 3000;
let hasConnected = false;
let realtimeRefreshTimer;
let realtimeRefreshPending = false;
let presenceRefreshTimer;
let reconnectTimer;

function can(permission) {
  const role = state.principal?.role;
  if (!role) return false;
  const list = ROLE_PERMISSIONS[role] || [];
  return list.includes('*') || list.includes(permission);
}

function isPlatformOwner() {
  return state.principal?.role === 'platform_owner';
}

function toast(message, ms = 3500, { error } = {}) {
  const el = $('#toast');
  const isError = error ?? ms >= 6000;
  el.setAttribute('role', isError ? 'alert' : 'status');
  el.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  el.classList.toggle('error-toast', isError);
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('visible'), ms);
}

function debounce(fn, ms = 180) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function beginRequest(tracker) {
  tracker.seq += 1;
  if (tracker.controller) tracker.controller.abort();
  const controller = new AbortController();
  tracker.controller = controller;
  const seq = tracker.seq;
  return { signal: controller.signal, isCurrent: () => tracker.seq === seq };
}

function abortAllRequests() {
  for (const tracker of [loadTracker, commandsTracker, webhooksTracker, apiKeysTracker]) {
    tracker.seq += 1;
    if (tracker.controller) {
      tracker.controller.abort();
      tracker.controller = null;
    }
  }
}

function stopRealtime() {
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  clearTimeout(realtimeRefreshTimer);
  realtimeRefreshTimer = undefined;
  realtimeRefreshPending = false;
  clearInterval(presenceRefreshTimer);
  presenceRefreshTimer = undefined;
  if (state.socket) {
    try {
      state.socket.onclose = null;
      state.socket.onmessage = null;
      state.socket.close();
    } catch {}
    state.socket = null;
  }
  hasConnected = false;
  reconnectDelay = 3000;
}

function handleUnauthorized(message = 'Sua sessão expirou. Faça login novamente.') {
  const wasAuthenticated = Boolean(state.me) || !$('#app').classList.contains('hidden');
  stopRealtime();
  abortAllRequests();
  activeCommandKeys.clear();
  closeModal();

  state.me = null;
  state.principal = null;
  state.summary = null;
  state.organizations = [];
  state.clients = [];
  state.machines = [];
  state.executions = [];
  state.executionsPageInfo = { hasNextPage: false, endCursor: null };
  state.enrollmentToken = '';

  $('#userBadge').textContent = '';
  $('#summary').replaceChildren();
  $('#dashboardMachines').replaceChildren();
  $('#failures').replaceChildren();
  $('#organizationsTable').replaceChildren();
  $('#clientsTable').replaceChildren();
  $('#machinesTable').replaceChildren();
  $('#commandsTable').replaceChildren();
  $('#webhooksTable').replaceChildren();
  $('#apiKeysTable').replaceChildren();
  $('#enrollResult').textContent = 'O token aparecerá aqui.';
  $('#copyEnrollment').classList.add('hidden');
  setConnection('Sessão indisponível');

  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  if (wasAuthenticated && message) $('#loginError').textContent = message;
}

async function json(url, options = {}) {
  const { skipUnauthorizedHandler = false, headers: customHeaders, ...fetchOptions } = options;
  const headers = { accept: 'application/json', ...(customHeaders || {}) };
  if (fetchOptions.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  const response = await fetch(url, { ...fetchOptions, headers, credentials: 'same-origin' });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) {
    const detail = body?.detail || body?.message || body?.title || text || `HTTP ${response.status}`;
    const error = new Error(detail);
    error.status = response.status;
    error.body = body;
    const isSessionLoss = response.status === 401 || (response.status === 403 && body?.code !== 'FORBIDDEN_SCOPE');
    if (!skipUnauthorizedHandler && isSessionLoss) {
      handleUnauthorized();
    }
    throw error;
  }
  return body;
}

async function gql(query, variables = {}, { signal } = {}) {
  const timeout = AbortSignal.timeout(20000);
  const combinedSignal = signal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([signal, timeout])
    : (signal || timeout);
  const result = await json('/graphql', { method: 'POST', body: JSON.stringify({ query, variables }), signal: combinedSignal });
  if (result.errors?.length) {
    console.error('Falha no GraphQL da Central', result.errors.map(({ message, path }) => ({ message, path })));
    const message = result.errors[0].message;
    throw new Error(message === 'Unexpected error.' ? 'Não foi possível consultar os dados da Central.' : message);
  }
  return result.data;
}

async function session() {
  try {
    const x = await json('/api/auth/get-session', { method: 'GET', skipUnauthorizedHandler: true });
    return x?.user ? x : null;
  } catch (error) {
    if (error.status === 401 || error.status === 403) return null;
    throw error;
  }
}

async function loadVersion() {
  try {
    const data = await json('/api/v1/version', { method: 'GET', skipUnauthorizedHandler: true });
    const raw = String(data?.version || '').replace(/^v/i, '').trim();
    if (!raw) return;
    $$('[data-installer-meta]').forEach((el) => {
      el.textContent = `v${raw} · Instalador .exe · x64`;
    });
  } catch {}
}

function status(v) {
  const token = String(v || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return `<span class="status ${token}">${esc(statusNames[v] || v || 'Indisponível')}</span>`;
}

function table(headers, rows, { empty = 'Nenhum registro.', compact = false, sort = null } = {}) {
  if (!rows.length) return `<div class="empty">${esc(empty)}</div>`;
  const columns = headers.map((header) => {
    if (typeof header === 'string') return `<th scope="col">${esc(header)}</th>`;
    const current = sort.key === header.key;
    const direction = sort.ascending ? 'ascending' : 'descending';
    return `<th scope="col"${current ? ` aria-sort="${direction}"` : ''}><button type="button" class="sort-button" data-sort="${esc(header.key)}">${esc(header.label)}<span aria-hidden="true">${current ? (sort.ascending ? '↑' : '↓') : '↕'}</span></button></th>`;
  }).join('');
  return `<div class="table-wrap"><table class="${compact ? 'compact' : ''}"><thead><tr>${columns}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('pt-BR');
}

async function login(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  $('#loginError').textContent = '';
  try {
    await json('/api/auth/sign-in/email', {
      method: 'POST',
      skipUnauthorizedHandler: true,
      body: JSON.stringify({ email: $('#email').value, password: $('#password').value }),
    });
    $('#password').value = '';
    await boot();
  } catch (error) {
    $('#loginError').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function logout() {
  const button = $('#logout');
  if (button.disabled) return;
  button.disabled = true;
  try {
    await json('/api/auth/sign-out', { method: 'POST', body: '{}', skipUnauthorizedHandler: true });
    stopRealtime();
    location.reload();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      handleUnauthorized('Sessão encerrada.');
    } else {
      toast(`Não foi possível encerrar a sessão: ${error.message}`, 6000, { error: true });
    }
  } finally {
    button.disabled = false;
  }
}

function applyPermissions() {
  const canEnroll = can('agents:enroll');
  const canViewWebhooks = can('webhooks:read');
  const canManageIntegrations = can('integrations:manage');
  const canViewIntegrations = canViewWebhooks || canManageIntegrations;

  $$('[data-new-organization]').forEach((btn) => btn.classList.toggle('hidden', !isPlatformOwner()));
  $('#newClient').classList.toggle('hidden', !can('clients:manage'));
  $$('[data-open-view="enrollment"]').forEach((btn) => btn.classList.toggle('hidden', !canEnroll));
  $$('[data-view="enrollment"]').forEach((btn) => btn.classList.toggle('hidden', !canEnroll));
  $$('[data-view="webhooks"]').forEach((btn) => btn.classList.toggle('hidden', !canViewIntegrations));

  $('#enrollForm').querySelectorAll('input, select, button').forEach((el) => {
    el.disabled = !canEnroll;
  });

  $('#webhooksPanel').classList.toggle('hidden', !canViewWebhooks);
  $('#newWebhook').classList.toggle('hidden', !can('webhooks:manage'));
  $('#apiKeysPanel').classList.toggle('hidden', !canManageIntegrations);
  $('#newApiKey').classList.toggle('hidden', !canManageIntegrations);
}

async function view(name, { updateHash = true } = {}) {
  const target = VALID_VIEWS.has(name) ? name : 'dashboard';
  state.view = target;
  if (updateHash && location.hash !== `#${target}`) {
    location.hash = target;
  }
  $$('.view').forEach((section) => section.classList.toggle('hidden', section.id !== `${target}View`));
  $$('.nav').forEach((button) => {
    const current = button.dataset.view === target;
    button.classList.toggle('active', current);
    if (current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const map = {
    dashboard: ['Visão geral', 'Estado da frota e falhas de backup.'],
    organizations: ['Organizações', 'Gerencie as organizações e os clientes vinculados.'],
    clients: ['Clientes', 'Organizações atendidas e máquinas vinculadas.'],
    machines: ['Máquinas', 'Consulte o inventário e os jobs de cada agente.'],
    commands: ['Execuções', 'Acompanhe resultados de backup e comandos remotos.'],
    enrollment: ['Matrículas', 'Vincule um AutoRunner ao cliente correto.'],
    webhooks: ['Integrações', 'Gerencie webhooks e chaves de API.'],
  };
  $('#title').textContent = map[target]?.[0] || target;
  $('#subtitle').textContent = map[target]?.[1] || '';
  if (target === 'commands') return loadCommands();
  if (target === 'webhooks') return loadIntegrations();
  return true;
}

async function load() {
  const req = beginRequest(loadTracker);
  const clientFields = `{
    edges{node{id organizationId code name status machinesTotal jobsTotal agentsOnline}}
    pageInfo{hasNextPage endCursor}
  }`;
  const machineFields = `{
    edges{node{id clientId organizationId displayName hostname osName osVersion architecture agent{id status version channel capabilities lastSeenAt} sqlBackup{present appVersion cliVersion installPath serviceStatus} jobs{id name isScheduled scheduleState lastNativeRunAt source confidence} lastExecution{id status startedAt summary exitCode}}}
    pageInfo{hasNextPage endCursor}
  }`;
  const query = `query Dashboard{
    fleetSummary{organizations clients machines agentsOnline agentsOffline jobs failures24h pendingCommands}
    organizations{id name slug status createdAt}
    clients(first:100)${clientFields}
    machines(first:100)${machineFields}
  }`;
  const data = await gql(query, {}, { signal: req.signal });
  if (!req.isCurrent()) return false;
  const readAll = async (key, fields) => {
    let page = data[key];
    const records = page.edges.map(({ node }) => node);
    while (page.pageInfo.hasNextPage) {
      const next = await gql(`query DashboardPage($after:String!){${key}(first:100,after:$after)${fields}}`, { after: page.pageInfo.endCursor }, { signal: req.signal });
      if (!req.isCurrent()) return null;
      page = next[key];
      records.push(...page.edges.map(({ node }) => node));
    }
    return records;
  };
  const [clients, machines] = await Promise.all([readAll('clients', clientFields), readAll('machines', machineFields)]);
  if (!req.isCurrent() || clients === null || machines === null) return false;
  state.summary = data.fleetSummary;
  state.organizations = data.organizations || [];
  state.clients = clients;
  state.machines = machines;
  render();
  populateSelectors();
  refreshOpenMachinePresence();
  return true;
}

function machineButton(machine) {
  return `<button type="button" class="text-button machine-open" data-open-machine="${esc(machine.id)}">${esc(machine.displayName)}</button>`;
}

function render() {
  const s = state.summary || {};
  $('#summary').innerHTML = [
    ['Agentes online', s.agentsOnline, (s.agentsOnline ?? 0) > 0 ? 'online' : ''],
    ['Falhas nas últimas 24 h', s.failures24h, (s.failures24h ?? 0) > 0 ? 'alert' : ''],
    ['Máquinas', s.machines, ''],
    ['Comandos pendentes', s.pendingCommands, ''],
    ['Agentes offline', s.agentsOffline, ''],
    ['Jobs', s.jobs, ''],
    ['Clientes', s.clients, ''],
    ['Organizações', s.organizations, ''],
  ].map(([name, value, tone]) => `<div class="panel metric ${esc(tone)}"><small>${esc(name)}</small><b>${number.format(value ?? 0)}</b></div>`).join('');
  renderOrganizations();
  renderClients();
  renderMachines();
  const dashboardContainer = $('#dashboardMachines');
  const rows = state.machines.slice(0, 10).map((m) => `<tr class="clickable" data-machine="${esc(m.id)}"><td>${machineButton(m)}</td><td>${esc(m.hostname)}</td><td>${status(machineStatus(m))}</td><td>${m.sqlBackup?.present ? 'Sim' : 'Não'}</td><td>${m.jobs.length}</td></tr>`);
  dashboardContainer.innerHTML = table(['Máquina', 'Host', 'Agente', 'SQLBackup', 'Jobs'], rows, { compact: true, empty: 'Nenhuma máquina cadastrada. Use Matricular máquina para começar.' });
  const failuresContainer = $('#failures');
  const failures = state.machines.filter((m) => m.lastExecution?.status === 'failed').map((m) => `<tr class="clickable" data-machine="${esc(m.id)}"><td>${machineButton(m)}</td><td>${status('failed')}</td><td>${esc(m.lastExecution?.summary || 'Sem resumo')}</td></tr>`);
  failuresContainer.innerHTML = table(['Máquina', 'Status', 'Resumo'], failures.slice(0, 20), { compact: true, empty: 'Nenhuma falha na última execução das máquinas listadas.' });
  bindMachineRows(dashboardContainer);
  bindMachineRows(failuresContainer);
}

function orgName(id) { return state.organizations.find((x) => x.id === id)?.name || id; }
function clientName(id) { return state.clients.find((x) => x.id === id)?.name || id; }

const clientColumns = [
  { key: 'organizationId', label: 'Organização', value: (client) => orgName(client.organizationId) },
  { key: 'code', label: 'Código' },
  { key: 'name', label: 'Cliente' },
  { key: 'status', label: 'Status', value: (client) => statusNames[client.status] || client.status },
  { key: 'machinesTotal', label: 'Máquinas' },
  { key: 'agentsOnline', label: 'Online' },
  { key: 'jobsTotal', label: 'Jobs' },
];

function searchText(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/_/g, ' ').toLocaleLowerCase('pt-BR').trim();
}

function filterAndSort(records, query, searchFields, columns, sort) {
  const filter = searchText(query);
  const column = columns.find((item) => item.key === sort.key);
  const value = column.value ?? ((record) => record[column.key]);
  return records.filter((record) => searchFields(record).some((field) => searchText(field).includes(filter))).sort((left, right) => {
    const a = value(left);
    const b = value(right);
    if (a == null || a === '') return b == null || b === '' ? 0 : 1;
    if (b == null || b === '') return -1;
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : compare.compare(String(a), String(b));
    return order * (sort.ascending ? 1 : -1);
  });
}

function bindSort(container, sort, renderRows) {
  container.querySelectorAll('[data-sort]').forEach((button) => {
    button.onclick = () => {
      const key = button.dataset.sort;
      sort.ascending = sort.key !== key || !sort.ascending;
      sort.key = key;
      renderRows();
      container.querySelector(`[data-sort="${CSS.escape(key)}"]`)?.focus();
    };
  });
}

function bindRowAction(container, action, records, handler) {
  container.querySelectorAll(`[data-${action}]`).forEach((button) => {
    button.onclick = () => {
      const record = records.find((item) => item.id === button.getAttribute(`data-${action}`));
      if (record) handler(record);
    };
  });
}

function rowActions(type, id, allowed = true) {
  if (!allowed) return '';
  return `<div class="inline-actions"><button type="button" class="small ghost" data-edit-${esc(type)}="${esc(id)}">Editar</button><button type="button" class="small ghost danger-text" data-delete-${esc(type)}="${esc(id)}">Excluir</button></div>`;
}

function renderOrganizations() {
  const container = $('#organizationsTable');
  const allowManage = isPlatformOwner();
  const rows = state.organizations.map((org) => `<tr><td>${esc(org.name)}</td><td>${status(org.status)}</td><td>${state.clients.filter((client) => client.organizationId === org.id).length}</td><td>${rowActions('organization', org.id, allowManage) || '—'}</td></tr>`);
  container.innerHTML = table(['Organização', 'Status', 'Clientes', 'Ações'], rows);
  if (allowManage) {
    bindRowAction(container, 'edit-organization', state.organizations, editOrganization);
    bindRowAction(container, 'delete-organization', state.organizations, removeOrganization);
  }
}

function renderClients() {
  const container = $('#clientsTable');
  const filter = searchText($('#clientFilter').value);
  const allowManage = can('clients:manage');
  const clients = filterAndSort(state.clients, filter, (client) => [client.code, client.name], clientColumns, state.clientOrder);
  $('#clientCount').textContent = `${number.format(clients.length)} de ${number.format(state.clients.length)} clientes`;
  const rows = clients.map((c) => `<tr><td>${esc(orgName(c.organizationId))}</td><td class="code-cell">${esc(c.code || '—')}</td><td>${esc(c.name)}</td><td>${status(c.status)}</td><td>${c.machinesTotal}</td><td>${c.agentsOnline}</td><td>${c.jobsTotal}</td><td><div class="inline-actions">${rowActions('client', c.id, allowManage)}<button type="button" class="small text-button" data-copy-client="${esc(c.id)}">Copiar ID</button></div></td></tr>`);
  container.innerHTML = table([...clientColumns, 'Ações'], rows, { sort: state.clientOrder, empty: filter ? 'Nenhum cliente corresponde à busca.' : 'Nenhum cliente cadastrado.' });
  bindSort(container, state.clientOrder, renderClients);
  if (allowManage) {
    bindRowAction(container, 'edit-client', clients, editClient);
    bindRowAction(container, 'delete-client', clients, removeClient);
  }
  bindRowAction(container, 'copy-client', clients, (c) => navigator.clipboard.writeText(c.id).then(() => toast('ID copiado.')).catch(() => toast('Não foi possível copiar o ID.', 6000, { error: true })));
}

const machineStatus = (machine) => machine.agent?.status || 'unlinked';
const machineOrg = (machine) => orgName(machine.organizationId || state.clients.find((client) => client.id === machine.clientId)?.organizationId);
const canRunMachineJob = (machine) => can('jobs:execute') && machine.agent?.status === 'online' && machine.agent.capabilities?.jobRun === true;

const machineColumns = [
  { key: 'organizationId', label: 'Organização', value: machineOrg },
  { key: 'clientId', label: 'Cliente', value: (machine) => clientName(machine.clientId) },
  { key: 'displayName', label: 'Máquina' },
  { key: 'hostname', label: 'Host' },
  { key: 'agent', label: 'Agente', value: (machine) => statusNames[machineStatus(machine)] || machineStatus(machine) },
  { key: 'lastSeen', label: 'Último contato', value: (machine) => machine.agent?.lastSeenAt },
  { key: 'version', label: 'Versão', value: (machine) => machine.agent?.version },
  { key: 'sql', label: 'SQLBackup', value: (machine) => (machine.sqlBackup?.present ? (machine.sqlBackup.appVersion || 'Detectado') : 'Não detectado') },
  { key: 'jobs', label: 'Jobs', value: (machine) => machine.jobs.length },
  { key: 'execution', label: 'Último backup', value: (machine) => machine.lastExecution?.startedAt },
];

function renderMachines() {
  const filter = $('#machineFilter').value.trim();
  const allowManage = can('machines:manage');
  const machines = filterAndSort(state.machines, filter, (machine) => [
    machine.displayName,
    machine.hostname,
    machineOrg(machine),
    clientName(machine.clientId),
    machine.agent?.version,
    statusNames[machineStatus(machine)],
  ], machineColumns, state.machineOrder);
  $('#machineCount').textContent = `${number.format(machines.length)} de ${number.format(state.machines.length)} máquinas`;
  const container = $('#machinesTable');
  const rows = machines.map((m) => `<tr class="clickable" data-machine="${esc(m.id)}"><td>${esc(machineOrg(m))}</td><td>${esc(clientName(m.clientId))}</td><td>${machineButton(m)}</td><td>${esc(m.hostname || '')}</td><td>${status(machineStatus(m))}</td><td>${esc(formatDate(m.agent?.lastSeenAt))}</td><td>${esc(m.agent?.version || '')}</td><td>${m.sqlBackup?.present ? esc(m.sqlBackup.appVersion || 'Detectado') : 'Não detectado'}</td><td>${m.jobs.length}</td><td>${m.lastExecution ? status(m.lastExecution.status) : '-'}</td><td>${rowActions('machine', m.id, allowManage) || '—'}</td></tr>`);
  container.innerHTML = table([...machineColumns, 'Ações'], rows, { sort: state.machineOrder, empty: filter ? 'Nenhuma máquina corresponde à busca.' : 'Nenhuma máquina cadastrada.' });
  bindSort(container, state.machineOrder, renderMachines);
  bindMachineRows(container);
  if (allowManage) {
    bindRowAction(container, 'edit-machine', machines, editMachine);
    bindRowAction(container, 'delete-machine', machines, removeMachine);
  }
}

function bindMachineRows(container) {
  if (!container) return;
  container.querySelectorAll('[data-open-machine]').forEach((button) => {
    button.onclick = () => openMachine(button.dataset.openMachine);
  });
  container.querySelectorAll('[data-machine]').forEach((row) => {
    row.onclick = (event) => {
      if (!event.target.closest('button, a, input, select')) openMachine(row.dataset.machine);
    };
  });
}

function syncSelectOptions(select, optionsData) {
  const existing = [...select.options];
  const unchanged = existing.length === optionsData.length && existing.every((opt, i) => opt.value === optionsData[i].value && opt.textContent === optionsData[i].label);
  if (unchanged) return;
  const previous = select.value;
  const fragment = document.createDocumentFragment();
  for (const item of optionsData) {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = item.label;
    fragment.appendChild(option);
  }
  select.replaceChildren(fragment);
  if (previous && optionsData.some((item) => item.value === previous)) {
    select.value = previous;
  }
}

function populateSelectors() {
  const orgOptions = state.organizations.map((o) => ({ value: o.id, label: o.name }));
  syncSelectOptions($('#enrollOrg'), orgOptions);
  syncSelectOptions($('#integrationOrg'), orgOptions);
  updateEnrollmentClients();
}

function updateEnrollmentClients() {
  const org = $('#enrollOrg').value;
  const clientOptions = state.clients
    .filter((c) => !org || c.organizationId === org)
    .map((c) => ({ value: c.id, label: `${c.name}${c.code ? ` (${c.code})` : ''}` }));
  syncSelectOptions($('#enrollClient'), clientOptions);
}

function renderMachineJobs(machine) {
  if (!machine.jobs.length) return '<div class="empty">Nenhum job inventariado.</div>';
  const runnable = canRunMachineJob(machine);
  return machine.jobs.map((j) => `<div class="job"><div><strong>${esc(j.name)}</strong><div class="muted">${j.isScheduled ? 'Agendado' : 'Manual/indeterminado'} · ${esc(j.source || '')}</div></div>
    <div><select id="type-${esc(j.id)}" data-job-select="${esc(j.id)}" aria-label="Tipo de backup para ${esc(j.name)}"><option>Default</option><option>Full</option><option>FullCopy</option><option>Diff</option><option>TranLog</option><option>TranLogCopy</option></select>
    <button type="button" class="primary small run-job" data-job="${esc(j.id)}" data-job-name="${esc(j.name)}" ${runnable ? '' : 'disabled'}>Executar</button></div></div>`).join('');
}

function bindMachineJobButtons(machine) {
  $$('#modalBody .run-job').forEach((button) => {
    button.onclick = () => {
      const backupType = button.closest('.job')?.querySelector('select')?.value || 'Default';
      const jobId = button.dataset.job;
      const jobName = button.dataset.jobName || jobId;
      confirmModal(
        'Confirmar execução de backup',
        `Deseja enfileirar a execução do job "${jobName}" (${backupType}) em ${machine.displayName}?`,
        'Executar backup',
        () => runJob(jobId, backupType),
      );
    };
  });
}

async function openMachine(id) {
  const m = state.machines.find((x) => x.id === id);
  if (!m) return;
  const context = [machineOrg(m), clientName(m.clientId)].filter(Boolean).map(esc).join(' · ');
  const environment = [m.hostname, m.agent?.version && `Agente ${m.agent.version}`, [m.osName, m.osVersion].filter(Boolean).join(' ')].filter(Boolean).map(esc).join(' · ');
  const canRefresh = can('jobs:read') && m.agent?.capabilities?.inventoryRefresh;
  $('#modalBody').innerHTML = `<h2 id="modalTitle" tabindex="-1">${esc(m.displayName)}</h2><p class="muted">${context}</p><p class="muted">${environment}</p>
    <div class="cards" data-machine-details="${esc(m.id)}"><div class="panel metric"><small>Agente</small><b id="machineAgentStatus" class="metric-small">${status(machineStatus(m))}</b></div>
    <div class="panel metric"><small>Último contato</small><b id="machineLastSeen" class="metric-small">${esc(formatDate(m.agent?.lastSeenAt))}</b></div>
    <div class="panel metric"><small>SQLBackupAndFTP</small><b id="machineSqlBackup" class="metric-small">${m.sqlBackup?.present ? esc(m.sqlBackup.appVersion || 'Detectado') : 'Ausente'}</b></div></div>
    <div class="panel-title"><h3>Jobs</h3><button type="button" id="refreshMachine" class="ghost small" ${canRefresh ? '' : 'disabled'}>Atualizar inventário</button></div>
    <div class="job-list">${renderMachineJobs(m)}</div>`;
  openModal($('#modalClose'));
  bindMachineJobButtons(m);
  $('#refreshMachine').onclick = async () => {
    const button = $('#refreshMachine');
    const latest = state.machines.find((machine) => machine.id === id);
    const agent = latest?.agent;
    if (!agent?.capabilities?.inventoryRefresh || !can('jobs:read') || button.disabled) return;
    const intentKey = `refresh:${agent.id}`;
    button.disabled = true;
    try {
      await command(`/api/v1/agents/${encodeURIComponent(agent.id)}/inventory-refresh`, {}, intentKey);
      toast('Atualização de inventário enfileirada.');
    } catch (error) {
      toast(error.message, 6000, { error: true });
    } finally {
      if (button.isConnected) {
        const current = state.machines.find((machine) => machine.id === id);
        button.disabled = !(can('jobs:read') && current?.agent?.capabilities?.inventoryRefresh);
      }
    }
  };
}

function refreshOpenMachinePresence() {
  const details = $('#modal:not(.hidden) [data-machine-details]');
  if (!details) return;
  const machine = state.machines.find((item) => item.id === details.dataset.machineDetails);
  if (!machine) {
    closeModal();
    return;
  }
  $('#machineAgentStatus').innerHTML = status(machineStatus(machine));
  $('#machineLastSeen').textContent = formatDate(machine.agent?.lastSeenAt);
  $('#machineSqlBackup').textContent = machine.sqlBackup?.present ? (machine.sqlBackup.appVersion || 'Detectado') : 'Ausente';
  $('#refreshMachine').disabled = !(can('jobs:read') && machine.agent?.capabilities?.inventoryRefresh);

  const jobList = $('#modalBody .job-list');
  if (!jobList) return;
  const selectedTypes = new Map(
    [...jobList.querySelectorAll('select[data-job-select]')].map((select) => [select.dataset.jobSelect, select.value]),
  );
  jobList.innerHTML = renderMachineJobs(machine);
  jobList.querySelectorAll('select[data-job-select]').forEach((select) => {
    const saved = selectedTypes.get(select.dataset.jobSelect);
    if (saved && [...select.options].some((opt) => opt.value === saved)) {
      select.value = saved;
    }
  });
  bindMachineJobButtons(machine);
}

async function command(url, payload, intentKey = null) {
  let idempotencyKey = intentKey ? activeCommandKeys.get(intentKey) : null;
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID();
    if (intentKey) activeCommandKeys.set(intentKey, idempotencyKey);
  }
  const result = await json(url, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
  if (intentKey) activeCommandKeys.delete(intentKey);
  return result;
}

async function runJob(id, backupType) {
  const intentKey = `run:${id}:${backupType}`;
  const r = await command(`/api/v1/jobs/${encodeURIComponent(id)}/executions`, { backupType }, intentKey);
  toast(`Comando ${r.commandId} enfileirado.`);
  closeModal();
  return false;
}

function executionMachine(execution) { return state.machines.find((machine) => machine.id === execution.machineId); }
function executionJobName(execution) { return executionMachine(execution)?.jobs.find((job) => job.id === execution.jobId)?.name || execution.jobId; }

const executionColumns = [
  { key: 'commandId', label: 'Comando' },
  { key: 'machineId', label: 'Máquina', value: (e) => executionMachine(e)?.displayName || e.machineId },
  { key: 'jobId', label: 'Job', value: executionJobName },
  { key: 'backupType', label: 'Tipo' },
  { key: 'status', label: 'Status', value: (e) => statusNames[e.status] || e.status },
  { key: 'startedAt', label: 'Início' },
  { key: 'exitCode', label: 'Código de saída' },
  { key: 'summary', label: 'Resumo' },
];

function renderExecutions() {
  const container = $('#commandsTable');
  const filter = $('#executionFilter').value.trim();
  const executions = filterAndSort(state.executions, filter, (e) => [
    e.id, e.commandId, e.machineId, e.jobId, e.exitCode,
    executionMachine(e)?.displayName, executionJobName(e), e.backupType, statusNames[e.status], e.summary,
  ], executionColumns, state.executionOrder);
  $('#executionCount').textContent = `${number.format(executions.length)} de ${number.format(state.executions.length)} execuções`;
  const rows = executions.map((e) => `<tr><td>${esc(e.commandId || '—')}</td><td>${esc(executionMachine(e)?.displayName || e.machineId)}</td><td>${esc(executionJobName(e) || '—')}</td><td>${esc(e.backupType || '—')}</td><td>${status(e.status)}</td><td>${esc(formatDate(e.startedAt))}</td><td>${esc(e.exitCode ?? '—')}</td><td>${esc(e.summary || '')}</td></tr>`);
  const loadMore = state.executionsPageInfo?.hasNextPage
    ? '<div class="table-actions"><button type="button" id="loadMoreExecutions" class="ghost small">Carregar mais</button></div>'
    : '';
  container.innerHTML = table(executionColumns, rows, { sort: state.executionOrder, empty: filter ? 'Nenhuma execução corresponde à busca.' : 'Nenhuma execução registrada.' }) + loadMore;
  bindSort(container, state.executionOrder, renderExecutions);
  const moreButton = $('#loadMoreExecutions');
  if (moreButton) {
    moreButton.onclick = async () => {
      if (moreButton.disabled) return;
      moreButton.disabled = true;
      moreButton.textContent = 'Carregando…';
      try {
        await loadCommands({ append: true });
      } finally {
        if (moreButton.isConnected) {
          moreButton.disabled = false;
          moreButton.textContent = 'Carregar mais';
        }
      }
    };
  }
}

function mergeExecutions(fresh, existing) {
  const freshIds = new Set(fresh.map((item) => item.id));
  return [...fresh, ...existing.filter((item) => !freshIds.has(item.id))];
}

async function loadCommands({ append = false, refreshFirstPage = false } = {}) {
  const req = beginRequest(commandsTracker);
  const container = $('#commandsTable');
  container.setAttribute('aria-busy', 'true');
  if (!append && !refreshFirstPage && !state.executions.length) {
    container.innerHTML = '<div class="empty">Carregando execuções…</div>';
  }
  try {
    const query = `query ExecutionHistory($after:String){executions(first:100,after:$after){
      edges{node{id jobId machineId commandId backupType status startedAt exitCode summary}}
      pageInfo{hasNextPage endCursor}
    }}`;
    const after = append ? (state.executionsPageInfo?.endCursor || null) : null;
    const data = await gql(query, { after }, { signal: req.signal });
    if (!req.isCurrent()) return true;
    const nodes = data.executions.edges.map(({ node }) => node);
    const pageInfo = data.executions.pageInfo;
    if (append) {
      const seen = new Set(state.executions.map((item) => item.id));
      state.executions = [...state.executions, ...nodes.filter((item) => !seen.has(item.id))];
      state.executionsPageInfo = pageInfo;
    } else if (refreshFirstPage && state.executions.length > 100) {
      state.executions = mergeExecutions(nodes, state.executions);
    } else {
      state.executions = nodes;
      state.executionsPageInfo = pageInfo;
    }
    renderExecutions();
    return true;
  } catch (error) {
    if (error.name === 'AbortError' || !req.isCurrent()) return true;
    if (!append && !refreshFirstPage) {
      container.innerHTML = `<div class="error">${esc(error.message)}</div>`;
    } else {
      toast(error.message, 6000, { error: true });
    }
    return false;
  } finally {
    if (req.isCurrent()) container.removeAttribute('aria-busy');
  }
}

async function enrollment(event) {
  event.preventDefault();
  if (!can('agents:enroll')) {
    toast('Sem permissão para gerar tokens de matrícula.', 6000, { error: true });
    return;
  }
  const button = event.currentTarget.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  $('#copyEnrollment').classList.add('hidden');
  state.enrollmentToken = '';
  try {
    const result = await json('/api/v1/agents/enrollments', {
      method: 'POST',
      body: JSON.stringify({
        organizationId: $('#enrollOrg').value,
        clientId: $('#enrollClient').value,
        label: $('#enrollLabel').value,
        ttlSeconds: 1800,
      }),
    });
    state.enrollmentToken = result.token;
    $('#enrollResult').textContent = `${result.token}\n\nExpira em ${formatDate(result.expires_at || result.expiresAt)}`;
    $('#copyEnrollment').classList.remove('hidden');
    toast('Token de matrícula criado.');
  } catch (error) {
    $('#enrollResult').textContent = 'Nenhum token disponível.';
    toast(error.message, 6000, { error: true });
  } finally {
    button.disabled = false;
  }
}

function getFocusableInModal() {
  const card = $('#modal .modal-card');
  if (!card) return [];
  return [...card.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function openModal(focusTarget = null) {
  const modal = $('#modal');
  if (modal.classList.contains('hidden')) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  modal.classList.remove('hidden');
  $('#app').inert = true;
  $('#modalClose').disabled = false;
  const target = focusTarget || $('#modalTitle') || $('#modalClose');
  target?.focus();
}

function closeModal() {
  const modal = $('#modal');
  modal.classList.add('hidden');
  $('#modalClose').disabled = false;
  $('#app').inert = false;
  $('#modalBody').replaceChildren();
  activeCommandKeys.clear();
  if (previousFocus && previousFocus.isConnected) {
    previousFocus.focus();
  }
  previousFocus = null;
}

function formModal(title, html, onSubmit, { submitLabel = 'Salvar', danger = false, refresh = load } = {}) {
  $('#modalBody').innerHTML = `<h2 id="modalTitle" tabindex="-1">${esc(title)}</h2><form id="dynamicForm">${html}<div class="inline-actions"><button type="submit" class="${danger ? 'danger' : 'primary'}">${esc(submitLabel)}</button><button type="button" id="dynamicCancel" class="ghost">Cancelar</button></div></form>`;
  const initialFocus = danger ? $('#dynamicCancel') : $('#dynamicForm').querySelector('input, select, button');
  openModal(initialFocus);
  $('#dynamicCancel').onclick = closeModal;
  $('#dynamicForm').onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    const cancel = $('#dynamicCancel');
    cancel.disabled = true;
    $('#modalClose').disabled = true;
    try {
      const close = await onSubmit(new FormData(form));
      if (close !== false) closeModal();
      if (typeof refresh === 'function') await refresh();
    } catch (error) {
      toast(error.message, 6000, { error: true });
    } finally {
      if (submit.isConnected) submit.disabled = false;
      if (cancel.isConnected) cancel.disabled = false;
      $('#modalClose').disabled = false;
    }
  };
}

function submitChanges(url, method, fields) {
  return json(url, { method, body: fields === undefined ? undefined : JSON.stringify(fields) });
}

function textInput(label, name, value = '', { min = 1, max = 200, required = true } = {}) {
  return `<label>${esc(label)}<input name="${esc(name)}" value="${esc(value)}" minlength="${min}" maxlength="${max}" ${required ? 'required' : ''}></label>`;
}

function statusInput(current, values) {
  return `<label>Status<select name="status">${values.map((value) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(statusNames[value])}</option>`).join('')}</select></label>`;
}

function confirmModal(title, detail, label, onConfirm, { danger = false, refresh = null } = {}) {
  formModal(title, `<p>${esc(detail)}</p>`, onConfirm, { submitLabel: label, danger, refresh });
}

function confirmAction(title, detail, label, onConfirm, refresh = load) {
  confirmModal(title, detail, label, onConfirm, { danger: true, refresh });
}

function editOrganization(org) {
  formModal('Editar organização', textInput('Nome', 'name', org.name, { min: 2 }) + statusInput(org.status, ['active', 'suspended', 'archived']), async (fields) => {
    await submitChanges(`/api/v1/organizations/${encodeURIComponent(org.id)}`, 'PATCH', Object.fromEntries(fields));
    toast('Organização atualizada.');
  });
}

function removeOrganization(org) {
  if (state.clients.some((client) => client.organizationId === org.id)) {
    toast('Exclua primeiro os clientes desta organização.', 6000, { error: true });
    return;
  }
  confirmAction('Excluir organização', `Excluir ${org.name}? Webhooks e chaves vinculados também serão removidos.`, 'Excluir organização', async () => {
    await submitChanges(`/api/v1/organizations/${encodeURIComponent(org.id)}`, 'DELETE');
    toast('Organização excluída.');
  });
}

function editClient(client) {
  const form = textInput('Nome', 'name', client.name, { min: 2 }) + textInput('Código', 'code', client.code, { max: 100, required: false }) + statusInput(client.status, ['active', 'inactive', 'archived']);
  formModal('Editar cliente', form, async (fields) => {
    await submitChanges(`/api/v1/clients/${encodeURIComponent(client.id)}`, 'PATCH', Object.fromEntries(fields));
    toast('Cliente atualizado.');
  });
}

function removeClient(client) {
  if (client.machinesTotal > 0) {
    toast('Exclua primeiro as máquinas deste cliente.', 6000, { error: true });
    return;
  }
  confirmAction('Excluir cliente', `Deseja excluir ${client.name}?`, 'Excluir cliente', async () => {
    await submitChanges(`/api/v1/clients/${encodeURIComponent(client.id)}`, 'DELETE');
    toast('Cliente excluído.');
  });
}

function editMachine(machine) {
  const form = textInput('Nome', 'displayName', machine.displayName, { min: 2 }) + textInput('Host', 'hostname', machine.hostname, { max: 253, required: false });
  formModal('Editar máquina', form, async (fields) => {
    await submitChanges(`/api/v1/machines/${encodeURIComponent(machine.id)}`, 'PATCH', Object.fromEntries(fields));
    toast('Máquina atualizada.');
  });
}

function removeMachine(machine) {
  confirmAction('Excluir máquina', `Excluir ${machine.displayName}? O agente será desconectado e o inventário e o histórico desta máquina serão removidos da Central.`, 'Excluir máquina', async () => {
    await submitChanges(`/api/v1/machines/${encodeURIComponent(machine.id)}`, 'DELETE');
    toast('Máquina excluída.');
  });
}

function showSecret(title, secret, detail = 'O novo segredo será exibido somente agora.') {
  $('#modalBody').innerHTML = `<h2 id="modalTitle" tabindex="-1">${esc(title)}</h2><p class="danger-text">${esc(detail)}</p><div class="secret-box">${esc(secret)}</div><div class="inline-actions spaced-top"><button type="button" id="copySecret" class="primary">Copiar</button><button type="button" id="closeSecret" class="ghost">Fechar</button></div>`;
  $('#copySecret').onclick = () => navigator.clipboard.writeText(secret).then(() => toast('Copiado.')).catch(() => toast('Selecione e copie o valor manualmente.', 6000, { error: true }));
  $('#closeSecret').onclick = closeModal;
  openModal($('#copySecret'));
}

function openNewOrganization() {
  formModal('Nova organização', '<label>Nome<input name="name" minlength="2" maxlength="200" required></label>', async (fd) => {
    await json('/api/v1/organizations', { method: 'POST', body: JSON.stringify({ name: fd.get('name') }) });
    toast('Organização criada.');
  });
}

function openNewClient() {
  if (!state.organizations.length) {
    toast('Crie uma organização primeiro.');
    return;
  }
  const options = state.organizations.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
  formModal('Novo cliente', `<label>Organização<select name="organizationId" required>${options}</select></label><label>Código<input name="code" maxlength="100"></label><label>Nome<input name="name" minlength="2" maxlength="200" required></label>`, async (fd) => {
    await json('/api/v1/clients', { method: 'POST', body: JSON.stringify({ organizationId: fd.get('organizationId'), code: fd.get('code') || null, name: fd.get('name') }) });
    toast('Cliente criado.');
  });
}

function openNewWebhook() {
  if (!state.organizations.length) {
    toast('Crie uma organização primeiro.');
    return;
  }
  const options = state.organizations.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
  formModal('Novo webhook', `<label>Organização<select name="organizationId" required>${options}</select></label><label>Nome<input name="name" maxlength="100" required></label><label>URL HTTPS<input name="url" type="url" placeholder="https://sistema.exemplo/webhooks/autorunner" required></label><label>Eventos (separados por vírgula)<input name="events" placeholder="execution.completed,agent.offline"></label>`, async (fd) => {
    const eventTypes = String(fd.get('events') || '').split(',').map((x) => x.trim()).filter(Boolean);
    const result = await json('/api/v1/webhooks', { method: 'POST', body: JSON.stringify({ organizationId: fd.get('organizationId'), name: fd.get('name'), url: fd.get('url'), eventTypes }) });
    showSecret('Webhook criado', result.secret, 'Guarde o segredo HMAC agora. Ele não será exibido novamente.');
    toast('Webhook criado.');
    return false;
  }, { refresh: loadIntegrations });
}

function openNewApiKey() {
  if (!state.organizations.length) {
    toast('Crie uma organização primeiro.');
    return;
  }
  const org = $('#integrationOrg').value || state.organizations[0].id;
  formModal('Nova API Key', `<input type="hidden" name="organizationId" value="${esc(org)}"><label>Nome<input name="name" placeholder="Ex.: Sistema de suporte" maxlength="100" required></label><label>Finalidade<input name="purpose" value="integracao" maxlength="100"></label><label><span><input name="execute" type="checkbox" checked class="check-inline"> Permitir executar jobs remotamente</span></label>`, async (fd) => {
    const permissions = { clients: ['read'], machines: ['read'], jobs: ['read'], executions: ['read'] };
    if (fd.get('execute')) permissions.jobs.push('execute');
    const result = await json('/api/v1/integrations/api-keys', { method: 'POST', body: JSON.stringify({ organizationId: fd.get('organizationId'), name: fd.get('name'), purpose: fd.get('purpose'), permissions }) });
    showSecret('API Key criada', result.key, 'Copie agora. O segredo não será exibido novamente.');
    toast('API Key criada.');
    return false;
  }, { refresh: loadIntegrations });
}

async function loadWebhooks() {
  const webhooks = $('#webhooksTable');
  if (!can('webhooks:read')) {
    webhooks.innerHTML = '<div class="empty">Sem permissão para visualizar webhooks.</div>';
    return true;
  }
  const req = beginRequest(webhooksTracker);
  webhooks.setAttribute('aria-busy', 'true');
  if (!webhooks.children.length) webhooks.innerHTML = '<div class="empty">Carregando webhooks…</div>';
  try {
    const wh = await json('/api/v1/webhooks', { signal: req.signal });
    if (!req.isCurrent()) return true;
    const allowManage = can('webhooks:manage');
    webhooks.innerHTML = table(['Nome', 'URL', 'Eventos', 'Status', 'Ações'], (wh.items || []).map((w) => {
      const actions = allowManage
        ? `<div class="inline-actions"><button type="button" class="small ghost" data-edit-webhook="${esc(w.id)}">Renomear</button><button type="button" class="small ghost" data-renew-webhook="${esc(w.id)}">Renovar</button><button type="button" class="small ghost danger-text" data-remove-webhook="${esc(w.id)}">Remover</button></div>`
        : '—';
      return `<tr><td>${esc(w.name)}</td><td>${esc(w.url)}</td><td>${esc((w.event_types || []).join(', ') || 'todos')}</td><td>${status(w.enabled ? 'active' : 'inactive')}</td><td>${actions}</td></tr>`;
    }));
    if (allowManage) {
      bindRowAction(webhooks, 'edit-webhook', wh.items, (w) => renameIntegration('webhook', w.name, `/api/v1/webhooks/${encodeURIComponent(w.id)}`));
      bindRowAction(webhooks, 'renew-webhook', wh.items, (w) => {
        confirmAction('Renovar segredo HMAC', `Renovar o segredo de ${w.name}? Atualize a configuração do serviço que recebe este webhook.`, 'Renovar segredo', async () => {
          const result = await submitChanges(`/api/v1/webhooks/${encodeURIComponent(w.id)}/renew`, 'POST');
          showSecret('Novo segredo HMAC', result.secret);
          return false;
        }, loadWebhooks);
      });
      bindRowAction(webhooks, 'remove-webhook', wh.items, (w) => confirmAction('Remover webhook', `Deseja remover ${w.name}?`, 'Remover webhook', async () => {
        await submitChanges(`/api/v1/webhooks/${encodeURIComponent(w.id)}`, 'DELETE');
        toast('Webhook removido.');
      }, loadWebhooks));
    }
    return true;
  } catch (error) {
    if (error.name === 'AbortError' || !req.isCurrent()) return true;
    webhooks.innerHTML = `<div class="error">${esc(error.message)}</div>`;
    return false;
  } finally {
    if (req.isCurrent()) webhooks.removeAttribute('aria-busy');
  }
}

async function loadApiKeys(orgId = $('#integrationOrg').value || state.organizations[0]?.id) {
  const apiKeys = $('#apiKeysTable');
  if (!can('integrations:manage')) {
    apiKeys.innerHTML = '<div class="empty">Sem permissão para gerenciar chaves de API.</div>';
    return true;
  }
  if (!orgId) {
    apiKeys.innerHTML = '<div class="empty">Nenhuma organização.</div>';
    return true;
  }
  const req = beginRequest(apiKeysTracker);
  apiKeys.setAttribute('aria-busy', 'true');
  if (!apiKeys.children.length) apiKeys.innerHTML = '<div class="empty">Carregando chaves de API…</div>';
  try {
    const keys = await json(`/api/v1/integrations/api-keys?organizationId=${encodeURIComponent(orgId)}`, { signal: req.signal });
    if (!req.isCurrent()) return true;
    const url = (key, action = '') => `/api/v1/integrations/api-keys/${encodeURIComponent(key.id)}${action}?organizationId=${encodeURIComponent(orgId)}`;
    apiKeys.innerHTML = table(['Nome', 'Prefixo', 'Status', 'Último uso', 'Ações'], (keys.items || []).map((k) => {
      const keyStatus = !k.enabled ? 'revoked' : k.expiresAt && new Date(k.expiresAt) <= new Date() ? 'expired' : 'active';
      return `<tr><td>${esc(k.name || 'Integração')}</td><td>${esc(k.start || k.prefix || 'ar_')}</td><td>${status(keyStatus)}</td><td>${esc(formatDate(k.lastRequest))}</td><td><div class="inline-actions"><button type="button" class="small ghost" data-edit-key="${esc(k.id)}">Renomear</button><button type="button" class="small ghost" data-renew-key="${esc(k.id)}" ${keyStatus === 'active' ? '' : 'disabled'}>Renovar</button><button type="button" class="small ghost danger-text" data-revoke-key="${esc(k.id)}" ${keyStatus === 'active' ? '' : 'disabled'}>Revogar</button><button type="button" class="small ghost danger-text" data-remove-key="${esc(k.id)}">Remover</button></div></td></tr>`;
    }));
    bindRowAction(apiKeys, 'edit-key', keys.items, (k) => renameIntegration('chave de API', k.name, url(k)));
    bindRowAction(apiKeys, 'renew-key', keys.items, (k) => confirmAction('Renovar chave de API', 'A chave atual deixará de funcionar imediatamente. Atualize suas integrações com a nova chave.', 'Renovar chave', async () => {
      const result = await submitChanges(url(k, '/renew'), 'POST');
      showSecret('Nova chave de API', result.key);
      return false;
    }, () => loadApiKeys(orgId)));
    bindRowAction(apiKeys, 'revoke-key', keys.items, (k) => confirmAction('Revogar chave de API', `Revogar ${k.name || 'esta chave'}? A chave deixará de autenticar chamadas.`, 'Revogar chave', async () => {
      await submitChanges(url(k, '/revoke'), 'POST');
      toast('Chave revogada.');
    }, () => loadApiKeys(orgId)));
    bindRowAction(apiKeys, 'remove-key', keys.items, (k) => confirmAction('Remover chave de API', `Remover ${k.name || 'esta chave'} do cadastro? Ela deixará de autenticar chamadas.`, 'Remover chave', async () => {
      await submitChanges(url(k), 'DELETE');
      toast('Chave removida.');
    }, () => loadApiKeys(orgId)));
    return true;
  } catch (error) {
    if (error.name === 'AbortError' || !req.isCurrent()) return true;
    apiKeys.innerHTML = `<div class="error">${esc(error.message)}</div>`;
    return false;
  } finally {
    if (req.isCurrent()) apiKeys.removeAttribute('aria-busy');
  }
}

async function loadIntegrations() {
  const [webhooksOk, keysOk] = await Promise.all([loadWebhooks(), loadApiKeys()]);
  return webhooksOk && keysOk;
}

function renameIntegration(type, current, url) {
  formModal(`Renomear ${type}`, textInput('Nome', 'name', current, { max: 100 }), async (fields) => {
    await submitChanges(url, 'PATCH', { name: fields.get('name') });
    toast('Nome atualizado.');
  }, { refresh: loadIntegrations });
}

function refreshAfterRealtimeEvent() {
  realtimeRefreshPending = true;
  if (realtimeRefreshTimer !== undefined) return;
  realtimeRefreshTimer = setTimeout(async () => {
    realtimeRefreshPending = false;
    try {
      if (!state.me) return;
      await load();
      if (state.view === 'commands') await loadCommands({ refreshFirstPage: true });
    } catch (error) {
      if (error.name !== 'AbortError') console.warn('Falha ao atualizar o painel em tempo real', error.message);
    } finally {
      realtimeRefreshTimer = undefined;
      if (realtimeRefreshPending && state.me) refreshAfterRealtimeEvent();
    }
  }, 500);
}

function setConnection(label, online = false) {
  $('#connectionDot').classList.toggle('online', online);
  $('#connectionText').textContent = label;
}

function retryRealtime() {
  if (!state.me) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  if (!navigator.onLine) {
    setConnection('Sem conexão');
    return;
  }
  setConnection('Reconectando');
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    void realtime();
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30000);
}

async function realtime() {
  if (!state.me) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  if (state.socket) {
    try {
      state.socket.onclose = null;
      state.socket.onmessage = null;
      state.socket.close();
    } catch {}
    state.socket = null;
  }
  if (!navigator.onLine) {
    setConnection('Sem conexão');
    return;
  }
  try {
    const r = await json('/api/v1/realtime/token', { method: 'POST', body: '{}', signal: AbortSignal.timeout(15000) });
    if (!state.me) return;
    const url = new URL(r.url, location.href);
    if (url.protocol === 'ws:' && location.protocol === 'https:') url.protocol = 'wss:';
    url.searchParams.delete('token');
    const ws = new WebSocket(url, ['autorunner-ui', `token.${r.token}`]);
    state.socket = ws;
    const welcomeTimeout = setTimeout(() => ws.close(), 15000);
    ws.onclose = () => {
      clearTimeout(welcomeTimeout);
      if (state.socket !== ws) return;
      state.socket = null;
      retryRealtime();
    };
    ws.onmessage = (event) => {
      if (state.socket !== ws) return;
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'welcome') {
          clearTimeout(welcomeTimeout);
          setConnection('Ao vivo', true);
          reconnectDelay = 3000;
          const reconnected = hasConnected;
          hasConnected = true;
          if (reconnected) refreshAfterRealtimeEvent();
        } else if (message.type === 'event' && /^(organization\.|client\.|machine\.|agent\.|inventory\.|execution\.|command\.)/.test(message.payload?.event_type || '')) {
          refreshAfterRealtimeEvent();
        }
      } catch (error) {
        console.warn('Falha ao processar atualização em tempo real', error.message);
      }
    };
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      handleUnauthorized();
    } else {
      retryRealtime();
    }
  }
}

async function boot() {
  let s;
  try {
    s = await session();
  } catch (error) {
    $('#login').classList.remove('hidden');
    $('#app').classList.add('hidden');
    $('#loginError').textContent = error.message || 'Não foi possível verificar a sessão.';
    return;
  }
  if (!s) {
    $('#login').classList.remove('hidden');
    $('#app').classList.add('hidden');
    return;
  }

  state.me = s;
  $('#loginError').textContent = '';
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#userBadge').textContent = s.user.email || s.user.name;

  const mainEl = $('#main');
  mainEl.setAttribute('aria-busy', 'true');
  $('#summary').innerHTML = '<div class="empty">Carregando painel…</div>';

  try {
    const meData = await json('/api/v1/me', { method: 'GET' });
    state.principal = meData?.principal || null;
  } catch (error) {
    if (error.status === 401 || error.status === 403) return;
    toast(error.message, 6000, { error: true });
  }
  applyPermissions();

  void realtime();
  if (presenceRefreshTimer === undefined) {
    presenceRefreshTimer = setInterval(() => {
      if (!document.hidden && ['dashboard', 'clients', 'machines'].includes(state.view)) refreshAfterRealtimeEvent();
    }, 60000);
  }

  const initialHash = location.hash.slice(1);
  const initialView = VALID_VIEWS.has(initialHash) ? initialHash : 'dashboard';
  try {
    await load();
    await view(initialView, { updateHash: false });
  } catch (error) {
    if (error.name !== 'AbortError') toast(error.message, 6000, { error: true });
  } finally {
    mainEl.removeAttribute('aria-busy');
  }
}

$('#loginForm').addEventListener('submit', login);
$('#logout').onclick = logout;

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#themeToggle').setAttribute('aria-pressed', String(dark));
  $('#themeToggle').textContent = dark ? 'Modo claro' : 'Modo escuro';
}

let savedTheme;
try { savedTheme = localStorage.getItem('autorunner-theme'); } catch {}
setTheme(savedTheme === 'dark' || (savedTheme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches));

$('#themeToggle').onclick = () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  setTheme(dark);
  try { localStorage.setItem('autorunner-theme', dark ? 'dark' : 'light'); } catch {}
};

$('#refresh').onclick = async () => {
  const button = $('#refresh');
  if (button.disabled) return;
  button.disabled = true;
  try {
    const loaded = await load();
    if (!loaded) return;
    const viewOk = await view(state.view);
    if (viewOk !== false) toast('Painel atualizado.');
  } catch (error) {
    if (error.name !== 'AbortError') toast(error.message, 6000, { error: true });
  } finally {
    button.disabled = false;
  }
};

$('#modalClose').onclick = closeModal;
$('#modal').onclick = (event) => {
  if (event.target === $('#modal') && !$('#modalClose').disabled) $('#modalClose').click();
};

document.addEventListener('keydown', (event) => {
  const modal = $('#modal');
  if (modal.classList.contains('hidden')) return;
  if (event.key === 'Escape') {
    if (!$('#modalClose').disabled) $('#modalClose').click();
    return;
  }
  if (event.key === 'Tab') {
    const focusable = getFocusableInModal();
    if (!focusable.length) {
      event.preventDefault();
      $('#modalClose').focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const inside = $('#modal .modal-card').contains(document.activeElement);
    if (event.shiftKey) {
      if (!inside || document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    } else if (!inside || document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

window.addEventListener('hashchange', () => {
  if (!state.me) return;
  const target = location.hash.slice(1) || 'dashboard';
  if (VALID_VIEWS.has(target) && state.view !== target) {
    void view(target, { updateHash: false });
  }
});

window.addEventListener('online', () => {
  if (state.me && !state.socket) {
    reconnectDelay = 3000;
    void realtime();
  }
});

window.addEventListener('offline', () => {
  if (state.me) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    setConnection('Sem conexão');
  }
});

$('#enrollForm').addEventListener('submit', enrollment);
$('#enrollOrg').onchange = updateEnrollmentClients;
$('#copyEnrollment').onclick = () => navigator.clipboard.writeText(state.enrollmentToken).then(() => toast('Token copiado.')).catch(() => toast('Selecione e copie o token manualmente.', 6000, { error: true }));
$('#integrationOrg').onchange = () => { void loadApiKeys(); };
$('#machineFilter').addEventListener('input', debounce(renderMachines, 180));
$('#clientFilter').addEventListener('input', debounce(renderClients, 180));
$('#executionFilter').addEventListener('input', debounce(renderExecutions, 180));
$$('[data-new-organization]').forEach((button) => { button.onclick = openNewOrganization; });
$('#newClient').onclick = openNewClient;
$('#newWebhook').onclick = openNewWebhook;
$('#newApiKey').onclick = openNewApiKey;
$$('.nav,[data-open-view]').forEach((button) => { button.onclick = () => view(button.dataset.view || button.dataset.openView); });

void loadVersion();
boot().catch((error) => toast(error.message, 6000, { error: true }));
