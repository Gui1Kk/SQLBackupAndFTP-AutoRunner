const $ = (q) => document.querySelector(q);
const $$ = (q) => [...document.querySelectorAll(q)];

const VALID_VIEWS = new Set(['dashboard', 'organizations', 'clients', 'machines', 'commands', 'enrollment', 'webhooks', 'admin', 'users']);

const ROLE_PERMISSIONS = {
  platform_owner: ['*'],
  support_admin: [
    'clients:read', 'clients:manage', 'machines:read', 'machines:manage',
    'agents:read', 'agents:enroll', 'agents:revoke', 'agents:update', 'agents:refresh',
    'jobs:read', 'jobs:execute', 'jobs:create', 'jobs:update', 'jobs:delete',
    'executions:read', 'executions:cancel', 'executions:delete',
    'diagnostics:read', 'diagnostics:request', 'webhooks:read', 'webhooks:manage',
    'audit:read', 'integrations:manage', 'users:manage',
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
  account: null,
  companies: [],
  users: [],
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
  executionFilter: { organizationId: '', clientId: '', status: '' },
  executionDeleteMode: false,
  selectedExecutionIds: new Set(),
  clientSelectMode: false,
  selectedClientIds: new Set(),
  machineSelectMode: false,
  selectedMachineIds: new Set(),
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
  soon: 'Expira em breve',
  revoked: 'Revogado',
  dead_letter: 'Falha definitiva',
  unknown: 'Desconhecido',
};

const THEME_KEY = 'autorunner-theme';
const SESSION_KEY = 'autorunner-session';
const SNAPSHOT_KEY = 'autorunner-snapshot';
const VIEW_KEY = 'autorunner-view';
const SNAPSHOT_MAX_AGE_MS = 7 * 86400000;

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

// The session flag lets the early script skip the sign-in screen; sign-out clears it with the data snapshot.
function rememberSession(signedIn) {
  writeStorage(SESSION_KEY, signedIn ? '1' : null);
  if (!signedIn) writeStorage(SNAPSHOT_KEY, null);
  delete document.documentElement.dataset.session;
}

// The last dashboard data is kept in this browser (per user, up to 7 days) so the panel paints at once
// and is refreshed from the server right after.
function saveSnapshot() {
  if (!state.me?.user?.id) return;
  writeStorage(SNAPSHOT_KEY, JSON.stringify({
    at: Date.now(),
    userId: state.me.user.id,
    principal: state.principal,
    summary: state.summary,
    organizations: state.organizations,
    clients: state.clients,
    machines: state.machines,
  }));
}

function readSnapshot(userId) {
  try {
    const snapshot = JSON.parse(readStorage(SNAPSHOT_KEY) || 'null');
    return snapshot && snapshot.userId === userId && Date.now() - snapshot.at < SNAPSHOT_MAX_AGE_MS ? snapshot : null;
  } catch {
    return null;
  }
}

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

function setBusy(button, busy) {
  if (!button) return;
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

// Remembers a per-table signature of each row so realtime refreshes can highlight only rows that changed.
const rowSignatures = new Map();
function flashChangedRows(container, scope) {
  if (!container) return;
  let seen = rowSignatures.get(scope);
  const firstRender = !seen;
  if (!seen) rowSignatures.set(scope, (seen = new Map()));
  container.querySelectorAll('tr[data-row-key]').forEach((row) => {
    const key = row.dataset.rowKey;
    const signature = row.dataset.rowSig || '';
    if (!firstRender && seen.get(key) !== signature) row.classList.add('row-updated');
    seen.set(key, signature);
  });
}

function machineRowAttrs(m) {
  const sig = [machineStatus(m), m.lastExecution?.id, m.lastExecution?.status, visibleMachineJobs(m).length, m.agent?.version].join('|');
  return `data-row-key="${esc(m.id)}" data-row-sig="${esc(sig)}"`;
}

function debounce(fn, ms = 180) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function isAbortError(error, signal = null) {
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  return Boolean(signal?.aborted && error.name !== 'TimeoutError');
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

  state.account = null;
  rememberSession(false);
  state.companies = [];
  state.users = [];
  $('#companiesTable').replaceChildren();
  $('#usersTable').replaceChildren();
  $('#userBadge').textContent = '';
  $('#userAvatar').replaceChildren();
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
      handleUnauthorized(String(body?.code || '').startsWith('ACCOUNT_') ? detail : undefined);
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
    if (header.selectAllId) {
      return `<th scope="col" class="checkbox-cell"><input type="checkbox" id="${esc(header.selectAllId)}" aria-label="${esc(header.label || 'Selecionar todos')}"></th>`;
    }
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

// ---- Central de Contas (#51) ----
const ACCOUNT_TABS = [['perfil', 'Perfil'], ['foto', 'Foto'], ['seguranca', 'Segurança'], ['sessoes', 'Sessões']];
const BRAZIL_UF = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
const MAX_AVATAR_BYTES = 512 * 1024;
const authOptions = { signUpEnabled: false, passwordMinLength: 6 };

function initials(value) {
  const parts = String(value || '').trim().split(/[\s@._-]+/).filter(Boolean);
  return (parts.slice(0, 2).map((part) => part[0]).join('') || '?').toUpperCase();
}

function avatarMarkup(account, size = '') {
  const user = account?.user || state.me?.user || {};
  const cls = `avatar ${size}`.trim();
  if (account?.avatar?.url) return `<span class="${cls}" aria-hidden="true"><img src="${esc(account.avatar.url)}" alt="" width="72" height="72"></span>`;
  return `<span class="${cls}" aria-hidden="true">${esc(initials(user.name || user.email))}</span>`;
}

function renderAccountBadge() {
  const user = state.account?.user || state.me?.user || {};
  $('#userBadge').textContent = user.name || user.email || '';
  const holder = $('#userAvatar');
  if (state.account?.avatar?.url) {
    const img = document.createElement('img');
    img.src = state.account.avatar.url;
    img.alt = '';
    img.width = 28;
    img.height = 28;
    holder.replaceChildren(img);
  } else {
    holder.textContent = initials(user.name || user.email);
  }
}

async function loadAccount() {
  try {
    state.account = await json('/api/v1/account', { method: 'GET' });
  } catch (error) {
    if (error.status !== 401) state.account = null;
    throw error;
  } finally {
    renderAccountBadge();
  }
  return state.account;
}

async function loadAuthOptions() {
  try {
    Object.assign(authOptions, await json('/api/v1/auth/options', { method: 'GET', skipUnauthorizedHandler: true }));
  } catch {}
}

// With public sign-up off (the default), "Criar conta" leads to the administrator's contact instead of a form.
function setAuthMode(mode) {
  const signup = mode === 'signup' && authOptions.signUpEnabled;
  const contact = mode === 'signup' && !authOptions.signUpEnabled;
  $('#loginForm').classList.toggle('hidden', signup || contact);
  $('#signupForm').classList.toggle('hidden', !signup);
  $('#contactCard').classList.toggle('hidden', !contact);
  $('#loginError').textContent = '';
  $('#signupError').textContent = '';
  (signup ? $('#signupName') : contact ? $('#contactTitle') : $('#email')).focus();
}

function syncSignupType() {
  const business = $('#signupForm').querySelector('input[name="signupType"]:checked')?.value === 'business';
  $('#signupNameLabel').textContent = business ? 'Razão social' : 'Nome completo';
  $('#signupName').autocomplete = business ? 'organization' : 'name';
}

function authErrorMessage(error) {
  const code = error?.body?.code || '';
  const known = {
    USER_ALREADY_EXISTS: 'Já existe uma conta com este e-mail.',
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'Já existe uma conta com este e-mail.',
    PASSWORD_TOO_SHORT: `A senha deve ter pelo menos ${authOptions.passwordMinLength} caracteres.`,
    PASSWORD_TOO_LONG: 'A senha é longa demais.',
    INVALID_PASSWORD: 'Senha atual incorreta.',
    INVALID_EMAIL: 'E-mail inválido.',
    INVALID_EMAIL_OR_PASSWORD: 'E-mail ou senha inválidos.',
    EMAIL_AND_PASSWORD_SIGN_UP_IS_NOT_ENABLED: 'O cadastro público está desativado.',
  };
  return known[code] || error?.message || 'Não foi possível concluir a operação.';
}

async function signup(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const errorEl = $('#signupError');
  errorEl.textContent = '';
  if ($('#signupPassword').value !== $('#signupConfirm').value) {
    errorEl.textContent = 'As senhas não conferem.';
    return;
  }
  const accountType = form.querySelector('input[name="signupType"]:checked')?.value === 'business' ? 'business' : 'personal';
  const name = $('#signupName').value.trim();
  button.disabled = true;
  setBusy(button, true);
  try {
    await json('/api/auth/sign-up/email', {
      method: 'POST',
      skipUnauthorizedHandler: true,
      body: JSON.stringify({ name, email: $('#signupEmail').value.trim(), password: $('#signupPassword').value }),
    });
    $('#signupPassword').value = '';
    $('#signupConfirm').value = '';
    try {
      await json('/api/v1/account', {
        method: 'PATCH',
        skipUnauthorizedHandler: true,
        body: JSON.stringify(accountType === 'business' ? { accountType, legalName: name } : { accountType, fullName: name }),
      });
    } catch {}
    form.reset();
    syncSignupType();
    setAuthMode('login');
    await boot();
  } catch (error) {
    errorEl.textContent = authErrorMessage(error);
  } finally {
    button.disabled = false;
    setBusy(button, false);
  }
}

function showNoAccessState() {
  $('#summary').innerHTML = `<div class="empty no-access"><strong>Sua conta ainda não está vinculada a uma empresa.</strong>
    <span>Peça ao administrador da Central para vincular seu usuário. Enquanto isso, complete seu perfil em <button type="button" class="text-button" data-open-account>Minha conta</button>.</span></div>`;
  $('#summary').querySelector('[data-open-account]').onclick = () => openAccountCenter();
  $('#dashboardMachines').replaceChildren();
  $('#failures').replaceChildren();
  setConnection('Sem organização');
}

function accountField(label, name, value, { type = 'text', max = 200, auto = 'off', placeholder = '', inputmode = '' } = {}) {
  return `<label>${esc(label)}<input name="${esc(name)}" type="${esc(type)}" value="${esc(value ?? '')}" maxlength="${max}" autocomplete="${esc(auto)}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}${inputmode ? ` inputmode="${esc(inputmode)}"` : ''}></label>`;
}

function formatCpf(value) {
  const d = String(value || '');
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : d;
}

function formatCnpj(value) {
  const c = String(value || '');
  return c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c;
}

function describeUserAgent(ua) {
  const text = String(ua || '');
  if (!text) return 'Dispositivo desconhecido';
  const browser = /Edg\//.test(text) ? 'Edge' : /OPR\//.test(text) ? 'Opera' : /Firefox\//.test(text) ? 'Firefox' : /Chrome\//.test(text) ? 'Chrome' : /Safari\//.test(text) ? 'Safari' : 'Navegador';
  const os = /Windows/.test(text) ? 'Windows' : /Android/.test(text) ? 'Android' : /iPhone|iPad/.test(text) ? 'iOS' : /Mac OS X/.test(text) ? 'macOS' : /Linux/.test(text) ? 'Linux' : '';
  return os ? `${browser} · ${os}` : browser;
}

function accountProfilePanel(account) {
  const p = account.profile;
  const business = p.accountType === 'business';
  const ufOptions = ['<option value="">—</option>', ...BRAZIL_UF.map((uf) => `<option value="${uf}" ${uf === p.stateUf ? 'selected' : ''}>${uf}</option>`)].join('');
  return `<form id="accountProfileForm" class="tab-panel">
    <div class="form-grid">
      ${accountField('Nome de exibição', 'name', account.user.name, { max: 120, auto: 'nickname' })}
      <label>Tipo de conta<select name="accountType"><option value="personal" ${business ? '' : 'selected'}>Pessoal (Pessoa Física)</option><option value="business" ${business ? 'selected' : ''}>Empresarial (Pessoa Jurídica)</option></select></label>
    </div>
    <div class="sub-panel${business ? ' hidden' : ''}" data-kind="personal">
      <div class="form-grid">
        ${accountField('Nome completo', 'fullName', p.fullName, { max: 160, auto: 'name' })}
        ${accountField('CPF', 'cpf', formatCpf(p.cpf), { max: 20, placeholder: '000.000.000-00', inputmode: 'numeric' })}
        ${accountField('Telefone / WhatsApp', 'phone', p.phone, { type: 'tel', max: 30, auto: 'tel', placeholder: '(11) 91234-5678' })}
        ${accountField('Cargo / observação', 'jobTitle', p.jobTitle, { max: 120, auto: 'organization-title' })}
      </div>
    </div>
    <div class="sub-panel${business ? '' : ' hidden'}" data-kind="business">
      <div class="form-grid">
        ${accountField('Razão social', 'legalName', p.legalName, { auto: 'organization' })}
        ${accountField('Nome fantasia', 'tradeName', p.tradeName)}
        ${accountField('CNPJ', 'cnpj', formatCnpj(p.cnpj), { max: 24, placeholder: '00.000.000/0000-00' })}
        ${accountField('Telefone de contato', 'contactPhone', p.contactPhone, { type: 'tel', max: 30, auto: 'tel' })}
        ${accountField('E-mail financeiro', 'billingEmail', p.billingEmail, { type: 'email', max: 254, auto: 'email' })}
        ${accountField('E-mail técnico', 'technicalEmail', p.technicalEmail, { type: 'email', max: 254, auto: 'email' })}
        ${accountField('Endereço', 'addressLine', p.addressLine, { max: 240, auto: 'street-address' })}
        ${accountField('Cidade', 'city', p.city, { max: 120, auto: 'address-level2' })}
        <label>UF<select name="stateUf">${ufOptions}</select></label>
      </div>
    </div>
    <div class="inline-actions"><button type="submit" class="primary">Salvar perfil</button></div>
  </form>`;
}

function accountPhotoPanel(account) {
  return `<div class="tab-panel account-photo">
    ${avatarMarkup(account, 'avatar-xl')}
    <div class="account-photo-actions">
      <label>Nova foto (PNG, JPEG ou WebP, até 512 KB)<input id="avatarFile" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <p class="muted">A imagem é validada no servidor e os metadados (EXIF, localização, comentários) são removidos.</p>
      <div class="inline-actions">
        <button type="button" id="avatarUpload" class="primary" disabled>Enviar foto</button>
        ${account.avatar ? '<button type="button" id="avatarRemove" class="ghost danger-text">Remover foto</button>' : ''}
      </div>
    </div>
  </div>`;
}

function accountSecurityPanel() {
  return `<form id="accountPasswordForm" class="tab-panel">
    <h3>Alterar senha</h3>
    <div class="form-grid">
      <label>Senha atual<input name="currentPassword" type="password" autocomplete="current-password" required></label>
      <span></span>
      <label>Nova senha<input name="newPassword" type="password" autocomplete="new-password" minlength="${authOptions.passwordMinLength}" maxlength="128" required></label>
      <label>Confirmar nova senha<input name="confirmPassword" type="password" autocomplete="new-password" minlength="${authOptions.passwordMinLength}" maxlength="128" required></label>
    </div>
    <label class="check-row"><input type="checkbox" name="revokeOtherSessions" class="check-inline" checked> Encerrar as outras sessões abertas</label>
    <p class="muted">Mínimo de ${authOptions.passwordMinLength} caracteres. A redefinição por e-mail ("esqueci minha senha") ainda não está disponível.</p>
    <div class="inline-actions"><button type="submit" class="primary">Alterar senha</button></div>
  </form>`;
}

async function renderAccountSessions(panel) {
  panel.innerHTML = '<div class="loading-box">Carregando sessões…</div>';
  const data = await json('/api/v1/account/sessions', { method: 'GET', signal: modalAbort?.signal });
  const items = data?.items || [];
  const rows = items.map((s) => `<tr><td>${esc(describeUserAgent(s.userAgent))}${s.current ? ' <span class="status active">Esta sessão</span>' : ''}</td><td>${esc(s.ipAddress || '—')}</td><td>${esc(formatDate(s.lastActiveAt))}</td><td>${esc(formatDate(s.expiresAt))}</td><td>${s.current ? '—' : `<button type="button" class="ghost small" data-revoke-session="${esc(s.id)}">Encerrar</button>`}</td></tr>`);
  panel.innerHTML = `<div class="panel-title"><h3>Sessões ativas</h3>${items.some((s) => !s.current) ? '<button type="button" id="revokeOtherSessions" class="ghost small danger-text">Encerrar todas as outras</button>' : ''}</div>
    ${table(['Dispositivo', 'IP', 'Último acesso', 'Expira em', 'Ações'], rows, { compact: true, empty: 'Nenhuma sessão ativa.' })}`;
  panel.querySelectorAll('[data-revoke-session]').forEach((button) => {
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      setBusy(button, true);
      try {
        await json(`/api/v1/account/sessions/${encodeURIComponent(button.dataset.revokeSession)}`, { method: 'DELETE' });
        toast('Sessão encerrada.');
        await renderAccountSessions(panel);
      } catch (error) {
        if (!isAbortError(error)) toast(error.message, 6000, { error: true });
        if (button.isConnected) { button.disabled = false; setBusy(button, false); }
      }
    };
  });
  const revokeAll = panel.querySelector('#revokeOtherSessions');
  if (revokeAll) {
    revokeAll.onclick = async () => {
      if (revokeAll.disabled) return;
      revokeAll.disabled = true;
      setBusy(revokeAll, true);
      try {
        const result = await json('/api/v1/account/sessions/revoke-others', { method: 'POST', body: '{}' });
        toast(`${number.format(result?.revoked ?? 0)} sessão(ões) encerrada(s).`);
        await renderAccountSessions(panel);
      } catch (error) {
        if (!isAbortError(error)) toast(error.message, 6000, { error: true });
        if (revokeAll.isConnected) { revokeAll.disabled = false; setBusy(revokeAll, false); }
      }
    };
  }
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.readAsDataURL(file);
  });
}

function bindAccountPanel(tab, panel) {
  if (tab === 'perfil') {
    const form = panel.querySelector('#accountProfileForm') || panel;
    const typeSelect = form.querySelector('select[name="accountType"]');
    typeSelect.onchange = () => {
      form.querySelectorAll('[data-kind]').forEach((group) => group.classList.toggle('hidden', group.dataset.kind !== typeSelect.value));
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      if (submit.disabled) return;
      const data = new FormData(form);
      const value = (key) => { const v = String(data.get(key) ?? '').trim(); return v || null; };
      const accountType = value('accountType');
      const keys = accountType === 'business'
        ? ['legalName', 'tradeName', 'cnpj', 'contactPhone', 'billingEmail', 'technicalEmail', 'addressLine', 'city', 'stateUf']
        : ['fullName', 'cpf', 'phone', 'jobTitle'];
      const payload = { accountType, ...Object.fromEntries(keys.map((key) => [key, value(key)])) };
      if (value('name')) payload.name = value('name');
      submit.disabled = true;
      setBusy(submit, true);
      try {
        state.account = await json('/api/v1/account', { method: 'PATCH', body: JSON.stringify(payload) });
        renderAccountBadge();
        toast('Perfil atualizado.');
        renderAccountCenter('perfil');
      } catch (error) {
        if (!isAbortError(error)) toast(error.message, 6000, { error: true });
      } finally {
        if (submit.isConnected) { submit.disabled = false; setBusy(submit, false); }
      }
    };
  } else if (tab === 'foto') {
    const input = panel.querySelector('#avatarFile');
    const upload = panel.querySelector('#avatarUpload');
    input.onchange = () => { upload.disabled = !input.files?.length; };
    upload.onclick = async () => {
      const file = input.files?.[0];
      if (!file || upload.disabled) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return toast('Use uma imagem PNG, JPEG ou WebP.', 6000, { error: true });
      if (file.size > MAX_AVATAR_BYTES) return toast('A imagem deve ter no máximo 512 KB.', 6000, { error: true });
      upload.disabled = true;
      setBusy(upload, true);
      try {
        const data = await readFileAsBase64(file);
        state.account = await json('/api/v1/account/avatar', { method: 'PUT', body: JSON.stringify({ contentType: file.type, data }) });
        renderAccountBadge();
        toast('Foto de perfil atualizada.');
        renderAccountCenter('foto');
      } catch (error) {
        if (!isAbortError(error)) toast(error.message, 6000, { error: true });
        if (upload.isConnected) { upload.disabled = false; setBusy(upload, false); }
      }
    };
    const remove = panel.querySelector('#avatarRemove');
    if (remove) {
      remove.onclick = async () => {
        if (remove.disabled) return;
        remove.disabled = true;
        setBusy(remove, true);
        try {
          state.account = await json('/api/v1/account/avatar', { method: 'DELETE' });
          renderAccountBadge();
          toast('Foto removida.');
          renderAccountCenter('foto');
        } catch (error) {
          if (!isAbortError(error)) toast(error.message, 6000, { error: true });
          if (remove.isConnected) { remove.disabled = false; setBusy(remove, false); }
        }
      };
    }
  } else if (tab === 'seguranca') {
    const form = panel.querySelector('#accountPasswordForm') || panel;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      if (submit.disabled) return;
      const data = new FormData(form);
      if (data.get('newPassword') !== data.get('confirmPassword')) return toast('As novas senhas não conferem.', 6000, { error: true });
      submit.disabled = true;
      setBusy(submit, true);
      try {
        await json('/api/auth/change-password', {
          method: 'POST',
          skipUnauthorizedHandler: true,
          body: JSON.stringify({
            currentPassword: data.get('currentPassword'),
            newPassword: data.get('newPassword'),
            revokeOtherSessions: data.get('revokeOtherSessions') === 'on',
          }),
        });
        form.reset();
        toast('Senha alterada.');
      } catch (error) {
        toast(authErrorMessage(error), 6000, { error: true });
      } finally {
        if (submit.isConnected) { submit.disabled = false; setBusy(submit, false); }
      }
    };
  } else if (tab === 'sessoes') {
    renderAccountSessions(panel).catch((error) => {
      if (!isAbortError(error)) panel.innerHTML = `<div class="info-banner err">${esc(error.message)}</div>`;
    });
  }
}

function renderAccountCenter(tab = 'perfil') {
  const account = state.account;
  const active = ACCOUNT_TABS.some(([id]) => id === tab) ? tab : 'perfil';
  const user = account.user;
  const kind = account.profile.accountType === 'business' ? 'Conta empresarial' : 'Conta pessoal';
  const company = account.company ? ` · ${account.company.name} (${ROLE_LABELS[account.company.role] || account.company.role})` : '';
  const until = account.access?.expiresAt ? ` · Acesso até ${formatDay(account.access.expiresAt)}` : '';
  $('#modalBody').innerHTML = `<h2 id="modalTitle" tabindex="-1">Minha conta</h2>
    <div class="account-head">${avatarMarkup(account, 'avatar-lg')}<div><strong>${esc(user.name || user.email)}</strong><p class="muted">${esc(user.email)} · ${esc(kind)}${esc(company)}${esc(until)}</p></div></div>
    <div class="section-tabs" role="tablist" aria-label="Seções da conta">${ACCOUNT_TABS.map(([id, label]) => `<button type="button" role="tab" class="tab-btn ${id === active ? 'active' : ''}" aria-selected="${id === active}" data-account-tab="${id}">${esc(label)}</button>`).join('')}</div>
    <div id="accountPanel"></div>`;
  const panel = $('#accountPanel');
  panel.innerHTML = active === 'perfil' ? accountProfilePanel(account)
    : active === 'foto' ? accountPhotoPanel(account)
      : active === 'seguranca' ? accountSecurityPanel()
        : '<div class="tab-panel"></div>';
  bindAccountPanel(active, active === 'sessoes' ? panel.firstElementChild : panel);
  $$('#modalBody [data-account-tab]').forEach((button) => {
    button.onclick = () => renderAccountCenter(button.dataset.accountTab);
  });
  openModal($(`#modalBody [data-account-tab="${active}"]`));
}

async function openAccountCenter(tab = 'perfil') {
  resetModalAbort();
  $('#modalCard').classList.add('wide');
  $('#modalBody').innerHTML = '<h2 id="modalTitle" tabindex="-1">Minha conta</h2><div class="loading-box">Carregando…</div>';
  openModal();
  try {
    await loadAccount();
    if (!$('#modal').classList.contains('hidden') && !isModalClosing()) renderAccountCenter(tab);
  } catch (error) {
    if (!isAbortError(error)) $('#modalBody').innerHTML = `<h2 id="modalTitle" tabindex="-1">Minha conta</h2><div class="info-banner err">${esc(error.message)}</div>`;
  }
}

// ---- Empresas (dono da plataforma) e Usuários (dono e Administrador da empresa) ----
const ROLE_LABELS = { support_admin: 'Administrador', support_operator: 'Operador', viewer: 'Somente leitura', auditor: 'Auditor' };
const BR_TZ = 'America/Sao_Paulo';
const DAY_MS = 86400000;

function dateInputValue(value) {
  return value ? new Date(value).toLocaleDateString('sv-SE', { timeZone: BR_TZ }) : '';
}

function formatDay(value) {
  return value ? new Date(value).toLocaleDateString('pt-BR', { timeZone: BR_TZ }) : 'Sem limite';
}

// Access lasts through the chosen day in Brasília time (UTC-3, no daylight saving since 2019).
function accessExpiry(day) {
  return day ? `${day}T23:59:59-03:00` : null;
}

function randomPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint32Array(16)), (n) => alphabet[n % alphabet.length]).join('');
}

function isCompanyAdmin() {
  return state.principal?.role === 'support_admin';
}

function canManageUsers() {
  return isPlatformOwner() || isCompanyAdmin();
}

function companyAccessState(company) {
  if (company.state === 'active' && company.accessExpiresAt && new Date(company.accessExpiresAt).getTime() - Date.now() <= 7 * DAY_MS) return 'soon';
  return company.state;
}

async function loadCompanies() {
  if (!isPlatformOwner()) return false;
  const container = $('#companiesTable');
  if (!state.companies.length) container.innerHTML = '<div class="loading-box">Carregando empresas…</div>';
  try {
    state.companies = (await json('/api/v1/admin/companies', { method: 'GET' }))?.items || [];
    renderCompanies();
  } catch (error) {
    if (!isAbortError(error)) container.innerHTML = `<div class="info-banner err">${esc(error.message)}</div>`;
  }
  return true;
}

function renderCompanies() {
  const container = $('#companiesTable');
  const filter = searchText($('#companyFilter').value);
  const wanted = $('#companyState').value;
  const companies = state.companies.filter((company) => {
    const current = companyAccessState(company);
    if (wanted && current !== wanted && !(wanted === 'active' && current === 'soon')) return false;
    return !filter || searchText(company.name).includes(filter);
  });
  $('#companyCount').textContent = `${number.format(companies.length)} de ${number.format(state.companies.length)} empresas`;
  const rows = companies.map((company) => {
    const current = companyAccessState(company);
    const ended = company.accessExpiresAt && new Date(company.accessExpiresAt).getTime() <= Date.now();
    const until = !company.accessExpiresAt ? 'sem limite' : `${ended ? 'expirou em' : 'até'} ${formatDay(company.accessExpiresAt)}`;
    const toggle = company.status === 'inactive'
      ? `<button type="button" class="small ghost" data-company-toggle="${esc(company.id)}">Reativar</button>`
      : `<button type="button" class="small ghost danger-text" data-company-toggle="${esc(company.id)}">Inativar</button>`;
    return `<tr data-row-key="${esc(company.id)}" data-row-sig="${esc(`${current}|${company.accessExpiresAt}|${company.users}|${company.organizations}`)}">
      <td>${esc(company.name)}</td>
      <td>${status(current)}<br><span class="muted">${esc(until)}</span></td>
      <td>${number.format(company.organizations)}</td>
      <td>${number.format(company.users)}</td>
      <td>${esc(company.lastActiveAt ? formatDate(company.lastActiveAt) : 'Nunca')}</td>
      <td><div class="inline-actions"><button type="button" class="small ghost" data-company-edit="${esc(company.id)}">Editar</button>${toggle}</div></td></tr>`;
  });
  container.innerHTML = table(['Empresa', 'Acesso', 'Organizações', 'Usuários', 'Último acesso', 'Ações'], rows, { empty: 'Nenhuma empresa cadastrada.' });
  flashChangedRows(container, 'companies');
  const byId = (id) => state.companies.find((company) => company.id === id);
  container.querySelectorAll('[data-company-edit]').forEach((button) => { button.onclick = () => openCompanyForm(byId(button.dataset.companyEdit)); });
  container.querySelectorAll('[data-company-toggle]').forEach((button) => {
    button.onclick = async () => {
      const company = byId(button.dataset.companyToggle);
      if (!company || button.disabled) return;
      const next = company.status === 'inactive' ? 'active' : 'inactive';
      button.disabled = true;
      setBusy(button, true);
      try {
        await json(`/api/v1/admin/companies/${encodeURIComponent(company.id)}`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
        toast(next === 'inactive' ? 'Empresa inativada; os usuários dela foram desconectados.' : 'Empresa reativada.');
        await loadCompanies();
      } catch (error) {
        if (!isAbortError(error)) toast(error.message, 6000, { error: true });
        if (button.isConnected) { button.disabled = false; setBusy(button, false); }
      }
    };
  });
}

function accessDateFields(expiresAt, status) {
  return `<div class="form-grid">
      <label>Acesso liberado até<input name="accessUntil" type="date" value="${esc(dateInputValue(expiresAt))}"></label>
      <label>Situação<select name="status"><option value="active" ${status === 'inactive' ? '' : 'selected'}>Ativa</option><option value="inactive" ${status === 'inactive' ? 'selected' : ''}>Inativa</option></select></label>
    </div>
    <div class="inline-actions"><button type="button" class="small ghost" data-extend="30">+30 dias</button><button type="button" class="small ghost" data-extend="365">+1 ano</button><button type="button" class="small ghost" data-extend="0">Sem limite</button></div>
    <p class="muted">Depois dessa data nenhum usuário da empresa entra, e as sessões abertas são encerradas. Em branco, o acesso não tem limite.</p>`;
}

function bindAccessDateButtons(form) {
  form.querySelectorAll('[data-extend]').forEach((button) => {
    button.onclick = () => {
      const input = form.querySelector('input[name="accessUntil"]');
      const days = Number(button.dataset.extend);
      if (!days) { input.value = ''; return; }
      // Renewals add to the current end date when it is still in the future.
      const today = dateInputValue(new Date());
      const base = input.value && input.value > today ? input.value : today;
      input.value = dateInputValue(new Date(`${base}T12:00:00-03:00`).getTime() + days * DAY_MS);
    };
  });
}

// Profile fields shared by the company's first Administrador and by every user form.
function personFields(u, { prefix = '', withPassword = false } = {}) {
  const business = u.accountType === 'business';
  return `<label>Tipo de conta<select name="${prefix}accountType"><option value="business" ${business ? 'selected' : ''}>Empresarial (PJ)</option><option value="personal" ${business ? '' : 'selected'}>Pessoal (PF)</option></select></label>
      ${textInput('Nome de exibição', `${prefix}name`, u.name || '', { min: 2, max: 120 })}
      <label><span data-holder-label>${business ? 'Razão social' : 'Nome completo'}</span><input name="${prefix}holder" value="${esc((business ? u.legalName : u.fullName) || '')}" maxlength="200"></label>
      <label><span data-doc-label>${business ? 'CNPJ' : 'CPF'}</span><input name="${prefix}document" value="${esc(business ? formatCnpj(u.cnpj) : formatCpf(u.cpf))}" maxlength="24"></label>
      <label>E-mail de login<input name="${prefix}email" type="email" value="${esc(u.email || '')}" maxlength="254" autocomplete="off" required${u.platformAdmin ? ' readonly' : ''}></label>
      <label>Telefone / WhatsApp<input name="${prefix}phone" type="tel" value="${esc(u.phone || '')}" maxlength="30" placeholder="(11) 91234-5678"></label>
      ${withPassword ? `<label>Senha inicial<input name="${prefix}password" type="text" minlength="6" maxlength="128" autocomplete="off" spellcheck="false" required value="${esc(randomPassword())}"></label><p class="muted">Envie a senha à pessoa; ela pode trocá-la em Minha conta.</p>` : ''}`;
}

function readPerson(fd, prefix = '') {
  const value = (key) => { const v = String(fd.get(prefix + key) ?? '').trim(); return v || null; };
  const accountType = value('accountType');
  const person = {
    accountType,
    name: value('name'),
    email: value('email'),
    phone: value('phone'),
    [accountType === 'business' ? 'legalName' : 'fullName']: value('holder'),
    [accountType === 'business' ? 'cnpj' : 'cpf']: value('document'),
  };
  if (fd.has(prefix + 'password')) person.password = value('password');
  return person;
}

function bindPersonType(form) {
  const type = form.querySelector('select[name$="accountType"]');
  type.onchange = () => {
    const isBusiness = type.value === 'business';
    form.querySelector('[data-holder-label]').textContent = isBusiness ? 'Razão social' : 'Nome completo';
    form.querySelector('[data-doc-label]').textContent = isBusiness ? 'CNPJ' : 'CPF';
  };
}

function openCompanyForm(company) {
  const editing = Boolean(company);
  const c = company || { status: 'active', accessExpiresAt: null };
  formModal(editing ? `Editar ${c.name}` : 'Nova empresa', `
    ${textInput('Nome da empresa', 'name', c.name || '', { min: 2, max: 200 })}
    ${accessDateFields(c.accessExpiresAt, c.status)}
    ${editing ? '' : `<h3>Administrador da empresa</h3><p class="muted">Primeiro acesso da empresa. Depois, ele cria os demais usuários em Usuários.</p><div class="form-grid">${personFields({ accountType: 'personal' }, { prefix: 'admin_', withPassword: true })}</div>`}`, async (fd) => {
    const body = { name: String(fd.get('name') || '').trim(), status: fd.get('status'), accessExpiresAt: accessExpiry(String(fd.get('accessUntil') || '')) };
    if (editing) {
      await json(`/api/v1/admin/companies/${encodeURIComponent(c.id)}`, { method: 'PATCH', body: JSON.stringify(body) });
      toast('Empresa atualizada.');
    } else {
      await json('/api/v1/admin/companies', { method: 'POST', body: JSON.stringify({ ...body, admin: readPerson(fd, 'admin_') }) });
      toast('Empresa criada. Envie o e-mail e a senha inicial ao administrador dela.', 6000);
    }
  }, { submitLabel: editing ? 'Salvar' : 'Criar empresa', refresh: loadCompanies });
  const form = $('#dynamicForm');
  bindAccessDateButtons(form);
  if (!editing) bindPersonType(form);
}

async function loadUsers() {
  if (!canManageUsers()) return false;
  const container = $('#usersTable');
  if (!state.users.length) container.innerHTML = '<div class="loading-box">Carregando usuários…</div>';
  try {
    const [users, companies] = await Promise.all([
      json('/api/v1/users', { method: 'GET' }),
      isPlatformOwner() ? json('/api/v1/admin/companies', { method: 'GET' }) : null,
    ]);
    state.users = users?.items || [];
    if (companies) state.companies = companies.items || [];
    renderUserCompanyFilter();
    renderUsers();
  } catch (error) {
    if (!isAbortError(error)) container.innerHTML = `<div class="info-banner err">${esc(error.message)}</div>`;
  }
  return true;
}

function renderUserCompanyFilter() {
  const select = $('#userCompanyFilter');
  select.closest('label').classList.toggle('hidden', !isPlatformOwner());
  if (!isPlatformOwner()) return;
  const current = select.value;
  select.innerHTML = ['<option value="">Todas as empresas</option>', ...state.companies.map((company) => `<option value="${esc(company.id)}">${esc(company.name)}</option>`)].join('');
  select.value = state.companies.some((company) => company.id === current) ? current : '';
}

function renderUsers() {
  const container = $('#usersTable');
  const filter = searchText($('#userFilter').value);
  const company = isPlatformOwner() ? $('#userCompanyFilter').value : '';
  const users = state.users.filter((user) => {
    if (company && user.company?.id !== company) return false;
    if (!filter) return true;
    return searchText([user.name, user.email, user.fullName, user.legalName, user.cpf, user.cnpj, user.company?.name].join(' ')).includes(filter);
  });
  $('#userCount').textContent = `${number.format(users.length)} de ${number.format(state.users.length)} usuários`;
  const headers = isPlatformOwner() ? ['Usuário', 'Empresa', 'Papel', 'Situação', 'Último acesso', 'Ações'] : ['Usuário', 'Papel', 'Situação', 'Último acesso', 'Ações'];
  const rows = users.map((user) => {
    const self = user.id === state.principal?.userId;
    const actions = [`<button type="button" class="small ghost" data-user-edit="${esc(user.id)}">Editar</button>`];
    if (!self) actions.push(`<button type="button" class="small ghost" data-user-password="${esc(user.id)}">Senha</button>`);
    if (!self && !user.platformAdmin) {
      actions.push(user.accessStatus === 'inactive'
        ? `<button type="button" class="small ghost" data-user-toggle="${esc(user.id)}">Reativar</button>`
        : `<button type="button" class="small ghost danger-text" data-user-toggle="${esc(user.id)}">Inativar</button>`);
    }
    const role = user.platformAdmin ? 'Administrador da plataforma' : ROLE_LABELS[user.role] || 'Sem empresa';
    return `<tr data-row-key="${esc(user.id)}" data-row-sig="${esc(`${user.accessStatus}|${user.role}|${user.company?.id}`)}">
      <td>${esc(user.name)}<br><span class="muted">${esc(user.email)}</span></td>
      ${isPlatformOwner() ? `<td>${esc(user.platformAdmin ? '—' : user.company?.name || 'Sem empresa')}</td>` : ''}
      <td>${esc(role)}</td>
      <td>${status(user.accessStatus)}</td>
      <td>${esc(user.lastActiveAt ? formatDate(user.lastActiveAt) : 'Nunca')}</td>
      <td><div class="inline-actions">${actions.join('')}</div></td></tr>`;
  });
  container.innerHTML = table(headers, rows, { empty: 'Nenhum usuário encontrado.' });
  flashChangedRows(container, 'users');
  const byId = (id) => state.users.find((user) => user.id === id);
  container.querySelectorAll('[data-user-edit]').forEach((button) => { button.onclick = () => openUserForm(byId(button.dataset.userEdit)); });
  container.querySelectorAll('[data-user-password]').forEach((button) => { button.onclick = () => openUserPassword(byId(button.dataset.userPassword)); });
  container.querySelectorAll('[data-user-toggle]').forEach((button) => {
    button.onclick = async () => {
      const user = byId(button.dataset.userToggle);
      if (!user || button.disabled) return;
      const accessStatus = user.accessStatus === 'inactive' ? 'active' : 'inactive';
      button.disabled = true;
      setBusy(button, true);
      try {
        await json(`/api/v1/users/${encodeURIComponent(user.id)}`, { method: 'PATCH', body: JSON.stringify({ accessStatus }) });
        toast(accessStatus === 'inactive' ? 'Usuário inativado e sessões encerradas.' : 'Usuário reativado.');
        await loadUsers();
      } catch (error) {
        if (!isAbortError(error)) toast(error.message, 6000, { error: true });
        if (button.isConnected) { button.disabled = false; setBusy(button, false); }
      }
    };
  });
}

function openUserForm(user) {
  const editing = Boolean(user);
  const u = user || { accountType: 'personal', accessStatus: 'active', role: 'support_operator' };
  const self = editing && u.id === state.principal?.userId;
  const roleOptions = Object.entries(ROLE_LABELS).map(([role, label]) => `<option value="${role}" ${role === u.role ? 'selected' : ''}>${esc(label)}</option>`).join('');
  const companyOptions = state.companies.map((company) => `<option value="${esc(company.id)}" ${company.id === u.company?.id ? 'selected' : ''}>${esc(company.name)}</option>`).join('');
  const membership = u.platformAdmin ? '<p class="muted">O administrador da plataforma não pertence a nenhuma empresa.</p>' : `<div class="form-grid">
      ${isPlatformOwner() ? `<label>Empresa<select name="companyId" required><option value="">Escolha a empresa</option>${companyOptions}</select></label>` : ''}
      <label>Papel<select name="role"${self ? ' disabled' : ''}>${roleOptions}</select></label>
      ${editing ? `<label>Situação<select name="accessStatus"${self ? ' disabled' : ''}><option value="active" ${u.accessStatus === 'inactive' ? '' : 'selected'}>Ativo</option><option value="inactive" ${u.accessStatus === 'inactive' ? 'selected' : ''}>Inativo</option></select></label>` : ''}
    </div>
    <p class="muted">Administrador cria usuários e organizações da empresa; Operador executa backups; Somente leitura e Auditor apenas consultam.</p>`;
  formModal(editing ? `Editar ${u.name}` : 'Novo usuário', `
    <div class="form-grid">${personFields(u, { withPassword: !editing })}</div>
    ${membership}`, async (fd) => {
    const payload = readPerson(fd);
    if (editing && u.platformAdmin) delete payload.email;
    if (!u.platformAdmin) {
      if (isPlatformOwner()) payload.companyId = fd.get('companyId') || null;
      if (!self) payload.role = fd.get('role');
      if (editing && !self) payload.accessStatus = fd.get('accessStatus');
    }
    if (editing) {
      await json(`/api/v1/users/${encodeURIComponent(u.id)}`, { method: 'PATCH', body: JSON.stringify(payload) });
      toast('Usuário atualizado.');
    } else {
      await json('/api/v1/users', { method: 'POST', body: JSON.stringify(payload) });
      toast('Usuário criado. Envie o e-mail e a senha inicial à pessoa.', 6000);
    }
  }, { submitLabel: editing ? 'Salvar' : 'Criar usuário', refresh: loadUsers });
  bindPersonType($('#dynamicForm'));
}

function openUserPassword(user) {
  if (!user) return;
  formModal(`Nova senha para ${user.name}`, `
    <label>Nova senha<input name="password" type="text" minlength="6" maxlength="128" autocomplete="off" spellcheck="false" required value="${esc(randomPassword())}"></label>
    <p class="muted">As sessões abertas desse usuário serão encerradas. Envie a nova senha à pessoa.</p>`, async (fd) => {
    await json(`/api/v1/users/${encodeURIComponent(user.id)}/password`, { method: 'POST', body: JSON.stringify({ password: fd.get('password') }) });
    toast('Senha redefinida.');
  }, { submitLabel: 'Redefinir senha', refresh: loadUsers });
}

async function login(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  setBusy(button, true);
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
    setBusy(button, false);
  }
}

async function logout() {
  const button = $('#logout');
  if (button.disabled) return;
  button.disabled = true;
  try {
    await json('/api/auth/sign-out', { method: 'POST', body: '{}', skipUnauthorizedHandler: true });
    stopRealtime();
    rememberSession(false);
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

  $$('[data-new-organization]').forEach((btn) => btn.classList.toggle('hidden', !isCompanyAdmin()));
  $('#adminButton').classList.toggle('hidden', !isPlatformOwner());
  $$('[data-view="users"]').forEach((btn) => btn.classList.toggle('hidden', !canManageUsers()));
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
  const allowed = name === 'admin' ? isPlatformOwner() : name === 'users' ? canManageUsers() : true;
  const target = VALID_VIEWS.has(name) && allowed ? name : 'dashboard';
  state.view = target;
  if (target !== 'commands') {
    state.executionDeleteMode = false;
    state.selectedExecutionIds.clear();
  }
  if (updateHash && location.hash !== `#${target}`) {
    location.hash = target;
  }
  writeStorage(VIEW_KEY, target);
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
    admin: ['Empresas', 'Cadastre seus clientes da plataforma, o administrador de cada um e até quando cada empresa acessa.'],
    users: ['Usuários', 'Crie usuários, defina o papel de cada um e inative acessos.'],
  };
  $('#title').textContent = map[target]?.[0] || target;
  $('#subtitle').textContent = map[target]?.[1] || '';
  $('#adminButton').toggleAttribute('aria-current', target === 'admin');
  if (target === 'admin') return loadCompanies();
  if (target === 'users') return loadUsers();
  if (target === 'commands') return loadCommands();
  if (target === 'webhooks') return loadIntegrations();
  return true;
}

async function load() {
  const req = beginRequest(loadTracker);
  try {
    const clientFields = `{
      edges{node{id organizationId code name status machinesTotal jobsTotal agentsOnline}}
      pageInfo{hasNextPage endCursor}
    }`;
    const machineFields = `{
      edges{node{id clientId organizationId displayName hostname osName osVersion architecture metadata agent{id status version channel capabilities lastSeenAt} sqlBackup{present appVersion cliVersion installPath serviceStatus} jobs{id nativeJobId name jobType isScheduled scheduleState lastNativeRunAt source confidence metadata} lastExecution{id jobId status startedAt summary exitCode}}}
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
    saveSnapshot();
    return true;
  } catch (error) {
    if (isAbortError(error, req.signal) || !req.isCurrent()) return false;
    throw error;
  }
}

function machineButton(machine) {
  return `<button type="button" class="text-button machine-open" data-open-machine="${esc(machine.id)}">${esc(machine.displayName)}</button>`;
}

function render() {
  const s = state.summary || {};
  const summaryEl = $('#summary');
  if (!render.introDone) {
    render.introDone = true;
    summaryEl.classList.add('intro');
    setTimeout(() => summaryEl.classList.remove('intro'), 700);
  }
  summaryEl.innerHTML = [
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
  const rows = state.machines.slice(0, 10).map((m) => `<tr class="clickable" data-machine="${esc(m.id)}" ${machineRowAttrs(m)}><td>${machineButton(m)}</td><td>${esc(m.hostname)}</td><td>${status(machineStatus(m))}</td><td>${m.sqlBackup?.present ? 'Sim' : 'Não'}</td><td>${visibleMachineJobs(m).length}</td></tr>`);
  dashboardContainer.innerHTML = table(['Máquina', 'Host', 'Agente', 'SQLBackup', 'Jobs'], rows, { compact: true, empty: 'Nenhuma máquina cadastrada. Use Matricular máquina para começar.' });
  const failuresContainer = $('#failures');
  const failures = state.machines.filter((m) => m.lastExecution?.status === 'failed').map((m) => {
    const jName = m.jobs.find((j) => j.id === m.lastExecution?.jobId)?.name || '';
    const shortSum = shortExecutionSummary(m.lastExecution, jName);
    return `<tr class="clickable" data-machine="${esc(m.id)}" ${machineRowAttrs(m)}><td>${machineButton(m)}</td><td>${status('failed')}</td><td class="summary-ellipsis" title="${esc(shortSum)}">${esc(shortSum)}</td></tr>`;
  });
  failuresContainer.innerHTML = table(['Máquina', 'Status', 'Resumo'], failures.slice(0, 20), { compact: true, empty: 'Nenhuma falha na última execução das máquinas listadas.' });
  bindMachineRows(dashboardContainer);
  bindMachineRows(failuresContainer);
  flashChangedRows(dashboardContainer, 'dashboardMachines');
  flashChangedRows(failuresContainer, 'failures');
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
  const allowManage = isCompanyAdmin();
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
  const validIds = new Set(state.clients.map((c) => c.id));
  for (const sid of [...state.selectedClientIds]) {
    if (!validIds.has(sid)) state.selectedClientIds.delete(sid);
  }
  if (!allowManage) {
    state.clientSelectMode = false;
    state.selectedClientIds.clear();
  }
  const clients = filterAndSort(state.clients, filter, (client) => [client.code, client.name], clientColumns, state.clientOrder);
  $('#clientCount').textContent = `${number.format(clients.length)} de ${number.format(state.clients.length)} clientes`;

  const selectControls = $('#clientSelectControls');
  if (selectControls) {
    if (!allowManage) {
      selectControls.replaceChildren();
    } else if (!state.clientSelectMode) {
      selectControls.innerHTML = `<button type="button" id="toggleClientSelectMode" class="ghost small" ${state.clients.length ? '' : 'disabled'}>Selecionar</button>`;
      const toggleBtn = $('#toggleClientSelectMode');
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          state.clientSelectMode = true;
          state.selectedClientIds.clear();
          renderClients();
        };
      }
    } else {
      const selectedCount = state.selectedClientIds.size;
      selectControls.innerHTML = `<span id="clientSelectedCount" class="muted">${number.format(selectedCount)} selecionado(s)</span>
        <button type="button" id="confirmClientBulkDelete" class="danger small" ${selectedCount ? '' : 'disabled'}>Excluir selecionados</button>
        <button type="button" id="cancelClientSelectMode" class="ghost small">Cancelar</button>`;
      const cancelBtn = $('#cancelClientSelectMode');
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          state.clientSelectMode = false;
          state.selectedClientIds.clear();
          renderClients();
        };
      }
      const confirmBtn = $('#confirmClientBulkDelete');
      if (confirmBtn) {
        confirmBtn.onclick = () => {
          const selectedClients = state.clients.filter((c) => state.selectedClientIds.has(c.id));
          if (!selectedClients.length) return;
          const deletable = selectedClients.filter((c) => c.machinesTotal === 0);
          const blockedCount = selectedClients.length - deletable.length;
          if (!deletable.length) {
            toast('Os clientes selecionados possuem máquinas vinculadas. Exclua as máquinas primeiro.', 6000, { error: true });
            return;
          }
          const detail = blockedCount > 0
            ? `Excluir ${deletable.length} cliente(s) sem máquinas vinculadas? (${blockedCount} selecionado(s) com máquinas vinculadas serão ignorado(s).)`
            : `Deseja excluir ${deletable.length} cliente(s) selecionado(s)?`;
          confirmAction('Excluir clientes selecionados', detail, 'Excluir selecionados', async () => {
            let deleted = 0;
            let failed = 0;
            for (const c of deletable) {
              try {
                await submitChanges(`/api/v1/clients/${encodeURIComponent(c.id)}`, 'DELETE');
                deleted += 1;
              } catch {
                failed += 1;
              }
            }
            state.clientSelectMode = false;
            state.selectedClientIds.clear();
            if (failed > 0) {
              toast(`${number.format(deleted)} cliente(s) excluído(s); ${number.format(failed)} falha(s).`, 6000, { error: true });
            } else {
              toast(`${number.format(deleted)} cliente(s) excluído(s).${blockedCount > 0 ? ` (${number.format(blockedCount)} com máquinas ignorado(s)).` : ''}`);
            }
          });
        };
      }
    }
  }

  const selectionMode = allowManage && state.clientSelectMode;
  const rows = clients.map((c) => {
    const checked = state.selectedClientIds.has(c.id) ? 'checked' : '';
    if (selectionMode) {
      return `<tr class="clickable" data-select-client-row="${esc(c.id)}"><td class="checkbox-cell"><input type="checkbox" class="client-select-cb" data-select-client="${esc(c.id)}" aria-label="Selecionar cliente ${esc(c.name)}" ${checked}></td><td>${esc(orgName(c.organizationId))}</td><td class="code-cell">${esc(c.code || '—')}</td><td>${esc(c.name)}</td><td>${status(c.status)}</td><td>${c.machinesTotal}</td><td>${c.agentsOnline}</td><td>${c.jobsTotal}</td></tr>`;
    }
    return `<tr><td>${esc(orgName(c.organizationId))}</td><td class="code-cell">${esc(c.code || '—')}</td><td>${esc(c.name)}</td><td>${status(c.status)}</td><td>${c.machinesTotal}</td><td>${c.agentsOnline}</td><td>${c.jobsTotal}</td><td><div class="inline-actions">${rowActions('client', c.id, allowManage)}<button type="button" class="small text-button" data-copy-client="${esc(c.id)}">Copiar ID</button></div></td></tr>`;
  });
  const headers = selectionMode
    ? [{ selectAllId: 'selectAllClients', label: 'Selecionar todos os clientes visíveis' }, ...clientColumns]
    : [...clientColumns, 'Ações'];
  container.innerHTML = table(headers, rows, { sort: state.clientOrder, empty: filter ? 'Nenhum cliente corresponde à busca.' : 'Nenhum cliente cadastrado.' });
  bindSort(container, state.clientOrder, renderClients);
  if (selectionMode) {
    const syncClientSelectionUi = () => {
      const countEl = $('#clientSelectedCount');
      const confirmBtn = $('#confirmClientBulkDelete');
      const selectAll = $('#selectAllClients');
      if (countEl) countEl.textContent = `${number.format(state.selectedClientIds.size)} selecionado(s)`;
      if (confirmBtn) confirmBtn.disabled = state.selectedClientIds.size === 0;
      if (selectAll) {
        selectAll.checked = clients.length > 0 && clients.every((c) => state.selectedClientIds.has(c.id));
      }
    };
    const selectAll = $('#selectAllClients');
    if (selectAll) {
      syncClientSelectionUi();
      selectAll.onchange = () => {
        for (const c of clients) {
          if (selectAll.checked) state.selectedClientIds.add(c.id);
          else state.selectedClientIds.delete(c.id);
        }
        container.querySelectorAll('.client-select-cb').forEach((cb) => {
          cb.checked = selectAll.checked;
        });
        syncClientSelectionUi();
      };
    }
    container.querySelectorAll('.client-select-cb').forEach((cb) => {
      cb.onchange = () => {
        const cid = cb.getAttribute('data-select-client');
        if (!cid) return;
        if (cb.checked) state.selectedClientIds.add(cid);
        else state.selectedClientIds.delete(cid);
        syncClientSelectionUi();
      };
    });
    container.querySelectorAll('[data-select-client-row]').forEach((row) => {
      row.onclick = (event) => {
        if (event.target.closest('input, button, a, select')) return;
        const cid = row.getAttribute('data-select-client-row');
        const cb = row.querySelector('.client-select-cb');
        if (!cid || !cb) return;
        cb.checked = !cb.checked;
        if (cb.checked) state.selectedClientIds.add(cid);
        else state.selectedClientIds.delete(cid);
        syncClientSelectionUi();
      };
    });
  } else {
    if (allowManage) {
      bindRowAction(container, 'edit-client', clients, editClient);
      bindRowAction(container, 'delete-client', clients, removeClient);
    }
    bindRowAction(container, 'copy-client', clients, (c) => navigator.clipboard.writeText(c.id).then(() => toast('ID copiado.')).catch(() => toast('Não foi possível copiar o ID.', 6000, { error: true })));
  }
}

const machineStatus = (machine) => machine.agent?.status || 'unlinked';
const machineOrg = (machine) => orgName(machine.organizationId || state.clients.find((client) => client.id === machine.clientId)?.organizationId);
const canRunMachineJob = (machine) => can('jobs:execute') && machine.agent?.status === 'online' && machine.agent.capabilities?.jobRun === true;
const JOB_CAPABILITY_PERMISSION = { jobCreate: 'jobs:create', jobUpdate: 'jobs:update', jobDelete: 'jobs:delete' };
const canManageMachineJob = (machine, cap) => can(JOB_CAPABILITY_PERMISSION[cap]) && machine.agent?.status === 'online' && machine.agent.capabilities?.[cap] === true;
const canExportDiagnostics = (machine) => can('diagnostics:request') && machine.agent?.status === 'online' && machine.agent?.capabilities?.diagnostics === true;
const canViewLocalLogs = (machine) => can('diagnostics:read') && machine.agent?.status === 'online' && machine.agent?.capabilities?.localLogs === true;
const canManageLocalLogs = (machine) => can('machines:manage') && machine.agent?.status === 'online' && machine.agent?.capabilities?.localLogs === true;
const canManageAutomation = (machine, perm = 'machines:manage') => can(perm) && machine.agent?.status === 'online' && machine.agent?.capabilities?.automationManage === true;

const isRestoreJob = (job) => String(job?.jobType || '').trim().toLowerCase() === 'restore';
const isJobAvailable = (job) => !isRestoreJob(job) && String(job?.jobType || '').trim().toLowerCase() === 'backup' && job?.metadata?.selectable !== false;
const visibleMachineJobs = (machine) => (machine?.jobs || []).filter((job) => !isRestoreJob(job));

const machineColumns = [
  { key: 'organizationId', label: 'Organização', value: machineOrg },
  { key: 'clientId', label: 'Cliente', value: (machine) => clientName(machine.clientId) },
  { key: 'displayName', label: 'Máquina' },
  { key: 'hostname', label: 'Host' },
  { key: 'agent', label: 'Agente', value: (machine) => statusNames[machineStatus(machine)] || machineStatus(machine) },
  { key: 'lastSeen', label: 'Último contato', value: (machine) => machine.agent?.lastSeenAt },
  { key: 'version', label: 'Versão', value: (machine) => machine.agent?.version },
  { key: 'sql', label: 'SQLBackup', value: (machine) => (machine.sqlBackup?.present ? (machine.sqlBackup.appVersion || 'Detectado') : 'Não detectado') },
  { key: 'jobs', label: 'Jobs', value: (machine) => visibleMachineJobs(machine).length },
  { key: 'execution', label: 'Último backup', value: (machine) => machine.lastExecution?.startedAt },
];

function renderMachines() {
  const filter = $('#machineFilter').value.trim();
  const allowManage = can('machines:manage');
  const validIds = new Set(state.machines.map((m) => m.id));
  for (const sid of [...state.selectedMachineIds]) {
    if (!validIds.has(sid)) state.selectedMachineIds.delete(sid);
  }
  if (!allowManage) {
    state.machineSelectMode = false;
    state.selectedMachineIds.clear();
  }
  const machines = filterAndSort(state.machines, filter, (machine) => [
    machine.displayName,
    machine.hostname,
    machineOrg(machine),
    clientName(machine.clientId),
    machine.agent?.version,
    statusNames[machineStatus(machine)],
  ], machineColumns, state.machineOrder);
  $('#machineCount').textContent = `${number.format(machines.length)} de ${number.format(state.machines.length)} máquinas`;

  const selectControls = $('#machineSelectControls');
  if (selectControls) {
    if (!allowManage) {
      selectControls.replaceChildren();
    } else if (!state.machineSelectMode) {
      selectControls.innerHTML = `<button type="button" id="toggleMachineSelectMode" class="ghost small" ${state.machines.length ? '' : 'disabled'}>Selecionar</button>`;
      const toggleBtn = $('#toggleMachineSelectMode');
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          state.machineSelectMode = true;
          state.selectedMachineIds.clear();
          renderMachines();
        };
      }
    } else {
      const selectedCount = state.selectedMachineIds.size;
      selectControls.innerHTML = `<span id="machineSelectedCount" class="muted">${number.format(selectedCount)} selecionada(s)</span>
        <button type="button" id="confirmMachineBulkDelete" class="danger small" ${selectedCount ? '' : 'disabled'}>Excluir selecionadas</button>
        <button type="button" id="cancelMachineSelectMode" class="ghost small">Cancelar</button>`;
      const cancelBtn = $('#cancelMachineSelectMode');
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          state.machineSelectMode = false;
          state.selectedMachineIds.clear();
          renderMachines();
        };
      }
      const confirmBtn = $('#confirmMachineBulkDelete');
      if (confirmBtn) {
        confirmBtn.onclick = () => {
          const ids = [...state.selectedMachineIds];
          if (!ids.length) return;
          confirmAction(
            'Excluir máquinas selecionadas',
            `Excluir ${ids.length} máquina(s) selecionada(s)? Os agentes serão desconectados e os inventários e históricos dessas máquinas serão removidos da Central.`,
            'Excluir selecionadas',
            async () => {
              let deleted = 0;
              let failed = 0;
              for (const mid of ids) {
                try {
                  await submitChanges(`/api/v1/machines/${encodeURIComponent(mid)}`, 'DELETE');
                  deleted += 1;
                } catch {
                  failed += 1;
                }
              }
              state.machineSelectMode = false;
              state.selectedMachineIds.clear();
              if (failed > 0) {
                toast(`${number.format(deleted)} máquina(s) excluída(s); ${number.format(failed)} falha(s).`, 6000, { error: true });
              } else {
                toast(`${number.format(deleted)} máquina(s) excluída(s).`);
              }
            },
          );
        };
      }
    }
  }

  const container = $('#machinesTable');
  const selectionMode = allowManage && state.machineSelectMode;
  const rows = machines.map((m) => {
    const checked = state.selectedMachineIds.has(m.id) ? 'checked' : '';
    if (selectionMode) {
      return `<tr class="clickable" data-select-machine-row="${esc(m.id)}"><td class="checkbox-cell"><input type="checkbox" class="machine-select-cb" data-select-machine="${esc(m.id)}" aria-label="Selecionar máquina ${esc(m.displayName)}" ${checked}></td><td>${esc(machineOrg(m))}</td><td>${esc(clientName(m.clientId))}</td><td>${esc(m.displayName)}</td><td>${esc(m.hostname || '')}</td><td>${status(machineStatus(m))}</td><td>${esc(formatDate(m.agent?.lastSeenAt))}</td><td>${esc(m.agent?.version || '')}</td><td>${m.sqlBackup?.present ? esc(m.sqlBackup.appVersion || 'Detectado') : 'Não detectado'}</td><td>${visibleMachineJobs(m).length}</td><td>${m.lastExecution ? status(m.lastExecution.status) : '-'}</td></tr>`;
    }
    return `<tr class="clickable" data-machine="${esc(m.id)}" ${machineRowAttrs(m)}><td>${esc(machineOrg(m))}</td><td>${esc(clientName(m.clientId))}</td><td>${machineButton(m)}</td><td>${esc(m.hostname || '')}</td><td>${status(machineStatus(m))}</td><td>${esc(formatDate(m.agent?.lastSeenAt))}</td><td>${esc(m.agent?.version || '')}</td><td>${m.sqlBackup?.present ? esc(m.sqlBackup.appVersion || 'Detectado') : 'Não detectado'}</td><td>${visibleMachineJobs(m).length}</td><td>${m.lastExecution ? status(m.lastExecution.status) : '-'}</td><td>${rowActions('machine', m.id, allowManage) || '—'}</td></tr>`;
  });
  const headers = selectionMode
    ? [{ selectAllId: 'selectAllMachines', label: 'Selecionar todas as máquinas visíveis' }, ...machineColumns]
    : [...machineColumns, 'Ações'];
  container.innerHTML = table(headers, rows, { sort: state.machineOrder, empty: filter ? 'Nenhuma máquina corresponde à busca.' : 'Nenhuma máquina cadastrada.' });
  bindSort(container, state.machineOrder, renderMachines);
  if (selectionMode) {
    const syncMachineSelectionUi = () => {
      const countEl = $('#machineSelectedCount');
      const confirmBtn = $('#confirmMachineBulkDelete');
      const selectAll = $('#selectAllMachines');
      if (countEl) countEl.textContent = `${number.format(state.selectedMachineIds.size)} selecionada(s)`;
      if (confirmBtn) confirmBtn.disabled = state.selectedMachineIds.size === 0;
      if (selectAll) {
        selectAll.checked = machines.length > 0 && machines.every((m) => state.selectedMachineIds.has(m.id));
      }
    };
    const selectAll = $('#selectAllMachines');
    if (selectAll) {
      syncMachineSelectionUi();
      selectAll.onchange = () => {
        for (const m of machines) {
          if (selectAll.checked) state.selectedMachineIds.add(m.id);
          else state.selectedMachineIds.delete(m.id);
        }
        container.querySelectorAll('.machine-select-cb').forEach((cb) => {
          cb.checked = selectAll.checked;
        });
        syncMachineSelectionUi();
      };
    }
    container.querySelectorAll('.machine-select-cb').forEach((cb) => {
      cb.onchange = () => {
        const mid = cb.getAttribute('data-select-machine');
        if (!mid) return;
        if (cb.checked) state.selectedMachineIds.add(mid);
        else state.selectedMachineIds.delete(mid);
        syncMachineSelectionUi();
      };
    });
    container.querySelectorAll('[data-select-machine-row]').forEach((row) => {
      row.onclick = (event) => {
        if (event.target.closest('input, button, a, select')) return;
        const mid = row.getAttribute('data-select-machine-row');
        const cb = row.querySelector('.machine-select-cb');
        if (!mid || !cb) return;
        cb.checked = !cb.checked;
        if (cb.checked) state.selectedMachineIds.add(mid);
        else state.selectedMachineIds.delete(mid);
        syncMachineSelectionUi();
      };
    });
  } else {
    bindMachineRows(container);
    flashChangedRows(container, 'machines');
    if (allowManage) {
      bindRowAction(container, 'edit-machine', machines, editMachine);
      bindRowAction(container, 'delete-machine', machines, removeMachine);
    }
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
  const execOrg = $('#executionOrgFilter');
  if (execOrg) {
    syncSelectOptions(execOrg, [{ value: '', label: 'Todas as organizações' }, ...orgOptions]);
    if (state.executionFilter.organizationId && orgOptions.some((o) => o.value === state.executionFilter.organizationId)) {
      execOrg.value = state.executionFilter.organizationId;
    } else {
      execOrg.value = '';
      state.executionFilter.organizationId = '';
    }
    updateExecutionClients();
  }
}

function updateExecutionClients() {
  const clientSelect = $('#executionClientFilter');
  if (!clientSelect) return;
  const org = $('#executionOrgFilter')?.value || '';
  const clients = state.clients
    .filter((c) => !org || c.organizationId === org)
    .map((c) => ({ value: c.id, label: `${c.name}${c.code ? ` (${c.code})` : ''}` }));
  syncSelectOptions(clientSelect, [{ value: '', label: 'Todos os clientes' }, ...clients]);
  if (state.executionFilter.clientId && clients.some((c) => c.value === state.executionFilter.clientId)) {
    clientSelect.value = state.executionFilter.clientId;
  } else {
    clientSelect.value = '';
    state.executionFilter.clientId = '';
  }
}

function updateEnrollmentClients() {
  const org = $('#enrollOrg').value;
  const clientOptions = state.clients
    .filter((c) => !org || c.organizationId === org)
    .map((c) => ({ value: c.id, label: `${c.name}${c.code ? ` (${c.code})` : ''}` }));
  syncSelectOptions($('#enrollClient'), clientOptions);
}

function renderMachineJobs(machine) {
  const jobs = visibleMachineJobs(machine);
  if (!jobs.length) return '<div class="empty">Nenhum job inventariado.</div>';
  const runnable = canRunMachineJob(machine);
  const canUpdate = canManageMachineJob(machine, 'jobUpdate');
  const canDelete = canManageMachineJob(machine, 'jobDelete');
  return jobs.map((j) => {
    const available = isJobAvailable(j);
    const reason = esc(j.metadata?.unavailableReason || 'Somente jobs do tipo Backup podem ser alterados ou executados.');
    return `<div class="job">
      <div class="job-main">
        <div class="job-title-row"><strong>${esc(j.name)}</strong><span class="job-badge ${available ? '' : 'warn'}"${available ? '' : ` title="${reason}"`}>${available ? esc(j.jobType || 'Backup') : 'Indisponível'}</span><span class="job-badge">${j.isScheduled ? 'Agendado' : 'Manual'}</span></div>
        <div class="muted">${j.lastNativeRunAt ? `Última execução: ${esc(formatDate(j.lastNativeRunAt))}` : 'Sem execução nativa registrada'} · ${esc(j.source || '')}</div>
      </div>
      <div class="job-actions">
        <select id="type-${esc(j.id)}" data-job-select="${esc(j.id)}" aria-label="Tipo de backup para ${esc(j.name)}" ${available ? '' : 'disabled'}><option>Default</option><option>Full</option><option>FullCopy</option><option>Diff</option><option>TranLog</option><option>TranLogCopy</option></select>
        <button type="button" class="primary small run-job" data-job="${esc(j.id)}" data-job-name="${esc(j.name)}" ${(runnable && available) ? '' : 'disabled'}>Executar</button>
        <button type="button" class="ghost small logs-job" data-logs-job="${esc(j.id)}" ${can('jobs:read') ? '' : 'disabled'}>Logs</button>
        <button type="button" class="ghost small edit-job" data-edit-job="${esc(j.id)}" ${(canUpdate && available) ? '' : 'disabled'}>Editar</button>
        <button type="button" class="ghost small danger-text delete-job" data-delete-job="${esc(j.id)}" ${(canDelete && available) ? '' : 'disabled'}>Excluir</button>
      </div>
    </div>`;
  }).join('');
}

function bindMachineJobButtons(machine) {
  $$('#modalBody .logs-job').forEach((button) => { button.onclick = () => openJobLogs(machine.id, button.dataset.logsJob); });
  $$('#modalBody .edit-job').forEach((button) => { button.onclick = () => openJobEditor(machine.id, button.dataset.editJob); });
  $$('#modalBody .delete-job').forEach((button) => { button.onclick = () => confirmDeleteJob(machine.id, button.dataset.deleteJob); });
  const newJob = $('#newMachineJob');
  if (newJob) newJob.onclick = () => openJobEditor(machine.id, null);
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

function renderAutomationSection(machine) {
  const auto = machine.metadata?.automation || null;
  const installed = Boolean(auto?.installed);
  const taskState = auto?.taskState || (auto?.hasTask ? 'Ready' : 'Ausente');
  const jobs = Array.isArray(auto?.jobs) ? auto.jobs : [];
  const jobSummary = jobs.length
    ? jobs.map((j) => `${esc(j.name)}${j.backupType && j.backupType !== 'Default' ? ` (${esc(j.backupType)})` : ''}`).join(', ')
    : 'Nenhum job configurado';
  const canConfig = canManageAutomation(machine, 'machines:manage');
  const canValidate = canManageAutomation(machine, 'machines:read');
  return `<div class="automation-panel" id="machineAutomationPanel">
    <div class="panel-title">
      <h3>Automação local (boot)</h3>
      <div class="inline-actions">
        <button type="button" id="configureAutomationBtn" class="primary small" ${canConfig ? '' : 'disabled'}>${installed ? 'Reconfigurar automação' : 'Instalar automação'}</button>
        <button type="button" id="repairAutomationBtn" class="ghost small" ${(canConfig && auto?.hasConfiguration) ? '' : 'disabled'}>Reparar</button>
        <button type="button" id="validateAutomationBtn" class="ghost small" ${(canValidate && (installed || auto?.hasConfiguration)) ? '' : 'disabled'}>Validar</button>
        <button type="button" id="removeAutomationBtn" class="ghost small danger-text" ${(canConfig && (installed || auto?.hasConfiguration || auto?.hasTask)) ? '' : 'disabled'}>Remover</button>
      </div>
    </div>
    <div class="automation-meta">
      <span class="status ${installed ? 'online' : ''}">${installed ? 'Instalada' : 'Não instalada'}</span>
      <span class="muted">Tarefa agendada: <strong>${esc(taskState)}</strong></span>
      ${auto?.appVersion ? `<span class="muted">· Versão config: <strong>v${esc(auto.appVersion)}</strong></span>` : ''}
      ${auto?.lastTaskRunAt ? `<span class="muted">· Última execução: ${esc(formatDate(auto.lastTaskRunAt))}</span>` : ''}
    </div>
    <div class="muted">Jobs no boot (${jobs.length}): ${jobSummary}</div>
    <div id="automationStatusMsg" class="muted"></div>
  </div>`;
}

function bindMachineAutomationButtons(machine) {
  const signal = modalAbort?.signal;
  $('#exportDiagBtn')?.addEventListener('click', () => triggerMachineDiagnosticDownload(machine.id));
  $('#openLocalLogsBtn')?.addEventListener('click', () => openMachineLocalLogs(machine.id));
  $('#configureAutomationBtn')?.addEventListener('click', () => openAutomationConfigurator(machine.id));

  const runAutoOp = async (endpoint, label, confirmTitle, confirmBody, confirmBtnLabel, danger = false) => {
    const execOp = async () => {
      const box = $('#automationStatusMsg');
      if (box) box.textContent = `${label} em andamento no agente...`;
      try {
        const queued = await command(`/api/v1/machines/${encodeURIComponent(machine.id)}/automation/${endpoint}`, {});
        const completed = await waitForCommand(queued.commandId, { signal, timeoutMs: 120000 });
        if (signal?.aborted) return;
        if (endpoint === 'validate') {
          const checks = Array.isArray(completed.result?.checks) ? completed.result.checks : [];
          const valid = Boolean(completed.result?.isValid);
          if (box) {
            box.innerHTML = `<div class="info-banner ${valid ? 'ok' : 'err'} spaced-top">Validação: ${valid ? 'Íntegra' : 'Com falhas'} (${checks.length} verificações)</div>`
              + `<div class="validation-list">${checks.map((c) => `<div class="validation-row"><span class="log-icon ${c.ok ? 'ok' : 'err'}">${c.ok ? '✓' : '✕'}</span><div><strong>${esc(c.name)}</strong><div class="muted">${esc(c.detail)}</div></div></div>`).join('')}</div>`;
          }
          toast(valid ? 'Automação validada sem falhas.' : 'Validação identificou falhas.', 5000, { error: !valid });
        } else {
          toast(`${label} concluído.`);
          await load();
          openMachine(machine.id);
        }
      } catch (error) {
        if (!signal?.aborted && !isAbortError(error)) {
          if (box) box.innerHTML = `<span class="error">${esc(error.message)}</span>`;
          toast(error.message, 6000, { error: true });
        }
      }
    };
    if (confirmTitle) {
      confirmModal(confirmTitle, confirmBody, confirmBtnLabel, execOp, danger);
    } else {
      await execOp();
    }
  };

  $('#repairAutomationBtn')?.addEventListener('click', () => runAutoOp(
    'repair',
    'Reparo da automação',
    'Reparar automação',
    `Deseja reparar scripts, ACLs e a tarefa agendada de boot em ${machine.displayName}? Os jobs configurados serão preservados.`,
    'Reparar automação',
  ));
  $('#validateAutomationBtn')?.addEventListener('click', () => runAutoOp('validate', 'Validação da automação'));
  $('#removeAutomationBtn')?.addEventListener('click', () => runAutoOp(
    'remove',
    'Remoção da automação',
    'Remover automação',
    `Deseja remover a automação de boot em ${machine.displayName}? Os jobs do SQLBackupAndFTP não serão alterados.`,
    'Remover automação',
    true,
  ));
}

async function triggerMachineDiagnosticDownload(machineId) {
  const machine = state.machines.find((x) => x.id === machineId);
  if (!machine?.agent) return;
  const btn = $('#exportDiagBtn');
  const box = $('#machineToolsStatus');
  if (btn) btn.disabled = true;
  if (box) box.textContent = 'Coletando diagnóstico seguro no agente (pode levar alguns segundos)...';
  const signal = modalAbort?.signal;
  try {
    const queued = await command(`/api/v1/agents/${encodeURIComponent(machine.agent.id)}/diagnostics`, { includeLogs: true });
    if (box) box.textContent = 'Empacotando e transferindo ZIP redigido...';
    const completed = await waitForCommand(queued.commandId, { signal, timeoutMs: 120000 });
    if (signal?.aborted) return;
    const res = completed.result || {};
    if (!res.downloadable && !res.downloadPath) {
      throw new Error(res.note || 'O diagnóstico não pôde ser transferido em ZIP.');
    }
    const resp = await fetch(`/api/v1/commands/${encodeURIComponent(queued.commandId)}/diagnostic-download`, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
    });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try { const j = await resp.json(); msg = j?.detail || j?.message || msg; } catch {}
      throw new Error(msg);
    }
    const blob = await resp.blob();
    const filename = String(res.filename || res.path || `diagnostico-${machine.displayName}.zip`).replace(/[^A-Za-z0-9._-]/g, '_');
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    if (box) box.innerHTML = `<div class="info-banner ok">Diagnóstico baixado: <strong>${esc(filename)}</strong> (${esc(formatBytes(res.size))})${res.archiveTruncated ? ' · logs longos compactados' : ''}</div>`;
    toast(`Diagnóstico baixado: ${filename}`);
  } catch (error) {
    if (!signal?.aborted && !isAbortError(error)) {
      if (box) box.innerHTML = `<span class="error">${esc(error.message)}</span>`;
      toast(error.message, 6000, { error: true });
    }
  } finally {
    const latest = state.machines.find((x) => x.id === machineId);
    if (btn && btn.isConnected) btn.disabled = !latest || !canExportDiagnostics(latest);
  }
}

function openAutomationConfigurator(machineId) {
  const machine = state.machines.find((x) => x.id === machineId);
  if (!machine) return;
  const signal = resetModalAbort();
  const auto = machine.metadata?.automation || {};
  const isReconfigure = Boolean(auto?.installed || auto?.hasConfiguration);
  const existingMap = new Map((Array.isArray(auto?.jobs) ? auto.jobs : []).map((j) => [String(j.name).toLowerCase(), j]));
  const backupJobs = visibleMachineJobs(machine).filter((j) => !isRestoreJob(j));
  const mergedJobs = backupJobs.map((j) => ({
    name: j.name,
    jobType: j.jobType || 'Backup',
    isScheduled: Boolean(j.isScheduled),
    source: j.source || 'Discovery',
    selected: existingMap.has(String(j.name).toLowerCase()),
    backupType: existingMap.get(String(j.name).toLowerCase())?.backupType || 'Default',
  }));
  for (const [k, ej] of existingMap.entries()) {
    if (!mergedJobs.some((m) => m.name.toLowerCase() === k)) {
      mergedJobs.push({
        name: ej.name,
        jobType: 'Backup',
        isScheduled: false,
        source: 'Configurado',
        selected: true,
        backupType: ej.backupType || 'Default',
      });
    }
  }
  const execDef = auto?.execution || {};
  const logDef = auto?.logging || {};
  $('#modalCard').classList.add('wide');
  $('#modalBody').innerHTML = `<div class="modal-nav"><button type="button" id="backToMachine" class="ghost small">← Voltar para ${esc(machine.displayName)}</button></div>
    <h2 id="modalTitle" tabindex="-1">${isReconfigure ? 'Reconfigurar automação no boot' : 'Instalar automação no boot'}</h2>
    <p class="muted">Selecione os jobs de backup que devem executar na inicialização do Windows em <strong>${esc(machine.displayName)}</strong>. Jobs do tipo Restore não são permitidos.</p>
    <form id="automationConfigForm" class="spaced-top">
      <div class="inline-actions">
        <button type="button" id="autoSelectAll" class="ghost small">Marcar todos</button>
        <button type="button" id="autoClearAll" class="ghost small">Desmarcar todos</button>
      </div>
      <div class="job-list" id="autoJobsList">
        ${mergedJobs.length ? mergedJobs.map((j, idx) => `<div class="job">
          <label class="check-row"><input type="checkbox" class="check-inline auto-job-cb" data-idx="${idx}" ${j.selected ? 'checked' : ''}><span><strong>${esc(j.name)}</strong> <span class="muted">· ${esc(j.jobType)} · ${j.isScheduled ? 'Agendado' : 'Manual'}</span></span></label>
          <select class="auto-job-type" data-idx="${idx}" aria-label="Tipo de backup para ${esc(j.name)}">${['Default', 'Full', 'FullCopy', 'Diff', 'TranLog', 'TranLogCopy'].map((t) => `<option value="${t}" ${j.backupType === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        </div>`).join('') : '<div class="empty">Nenhum job de backup descoberto nesta máquina.</div>'}
      </div>
      <label class="check-row"><input type="checkbox" class="check-inline" id="autoAdvancedToggle"> Usar configurações avançadas</label>
      <div id="autoAdvancedPanel" class="sub-panel hidden">
        <h3>Execução, resiliência e logs</h3>
        <div class="form-grid three">
          <label>Atraso inicial (min)<input type="number" name="startupDelayMinutes" min="0" max="120" value="${esc(execDef.startupDelayMinutes ?? 0)}"></label>
          <label>Intervalo mínimo (h)<input type="number" name="minimumIntervalHours" min="0" max="720" value="${esc(execDef.minimumIntervalHours ?? 0)}"></label>
          <label>Novas tentativas<input type="number" name="retryCount" min="0" max="10" value="${esc(execDef.retryCount ?? 0)}"></label>
          <label>Espera entre tentativas (min)<input type="number" name="retryDelayMinutes" min="0" max="60" value="${esc(execDef.retryDelayMinutes ?? 5)}"></label>
          <label>Espera serviço SQLBackup (s)<input type="number" name="serviceWaitSeconds" min="0" max="1800" value="${esc(execDef.serviceWaitSeconds ?? 60)}"></label>
          <label>Espera serviços SQL (s)<input type="number" name="sqlServiceWaitSeconds" min="0" max="1800" value="${esc(execDef.sqlServiceWaitSeconds ?? 60)}"></label>
          <label>Modo espera SQL<select name="sqlServiceWaitMode">${['None', 'AnyAutomaticLocal', 'AllAutomaticLocal'].map((v) => `<option value="${v}" ${(execDef.sqlServiceWaitMode || 'AnyAutomaticLocal') === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>Limite execução (h)<input type="number" name="executionTimeLimitHours" min="1" max="168" value="${esc(execDef.executionTimeLimitHours ?? 8)}"></label>
          <label>Pausa entre jobs (s)<input type="number" name="postJobDelaySeconds" min="0" max="600" value="${esc(execDef.postJobDelaySeconds ?? 0)}"></label>
          <label>Tamanho máx. log (MB)<input type="number" name="maxSizeMB" min="1" max="1024" value="${esc(logDef.maxSizeMB ?? 10)}"></label>
          <label>Arquivos mantidos<input type="number" name="keepFiles" min="1" max="50" value="${esc(logDef.keepFiles ?? 10)}"></label>
          <label>Retenção de logs (dias)<input type="number" name="retentionDays" min="1" max="3650" value="${esc(logDef.retentionDays ?? 90)}"></label>
        </div>
        <div class="form-grid three">
          <label class="check-row"><input type="checkbox" class="check-inline" name="retryOnCliError" ${execDef.retryOnCliError ? 'checked' : ''}> Retentar erro CLI</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="stopOnFirstFailure" ${execDef.stopOnFirstFailure ? 'checked' : ''}> Parar na primeira falha</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="taskRestartOnFailure" ${execDef.taskRestartOnFailure ? 'checked' : ''}> Reiniciar tarefa em falha</label>
        </div>
      </div>
      <div id="autoFormStatus" class="muted"></div>
      <div class="inline-actions">
        <button type="submit" id="saveAutomationBtn" class="primary" ${mergedJobs.length ? '' : 'disabled'}>Aplicar automação</button>
        <button type="button" id="cancelAutomationBtn" class="ghost">Cancelar</button>
      </div>
    </form>`;
  $('#backToMachine').onclick = () => openMachine(machineId);
  $('#cancelAutomationBtn').onclick = () => openMachine(machineId);
  $('#autoSelectAll').onclick = () => $$('#autoJobsList .auto-job-cb').forEach((cb) => { cb.checked = true; });
  $('#autoClearAll').onclick = () => $$('#autoJobsList .auto-job-cb').forEach((cb) => { cb.checked = false; });
  $('#autoAdvancedToggle').onchange = (e) => {
    $('#autoAdvancedPanel').classList.toggle('hidden', !e.target.checked);
  };
  $('#automationConfigForm').onsubmit = async (e) => {
    e.preventDefault();
    const selectedJobs = [];
    $$('#autoJobsList .auto-job-cb').forEach((cb) => {
      if (!cb.checked) return;
      const idx = Number(cb.dataset.idx);
      const item = mergedJobs[idx];
      const typeSel = $(`#autoJobsList .auto-job-type[data-idx="${idx}"]`);
      if (item) {
        selectedJobs.push({
          name: item.name,
          backupType: $('#autoAdvancedToggle').checked ? (typeSel?.value || 'Default') : 'Default',
          type: item.jobType,
          source: item.source,
          isScheduled: item.isScheduled,
        });
      }
    });
    if (!selectedJobs.length) {
      toast('Selecione ao menos um job de backup.', 5000, { error: true });
      return;
    }
    const fd = new FormData(e.currentTarget);
    const body = {
      mode: isReconfigure ? 'Reconfigure' : 'Install',
      jobs: selectedJobs,
    };
    if ($('#autoAdvancedToggle').checked) {
      body.execution = {
        startupDelayMinutes: Number(fd.get('startupDelayMinutes') || 0),
        minimumIntervalHours: Number(fd.get('minimumIntervalHours') || 0),
        retryCount: Number(fd.get('retryCount') || 0),
        retryDelayMinutes: Number(fd.get('retryDelayMinutes') || 5),
        serviceWaitSeconds: Number(fd.get('serviceWaitSeconds') || 60),
        sqlServiceWaitSeconds: Number(fd.get('sqlServiceWaitSeconds') || 60),
        sqlServiceWaitMode: String(fd.get('sqlServiceWaitMode') || 'AnyAutomaticLocal'),
        executionTimeLimitHours: Number(fd.get('executionTimeLimitHours') || 8),
        postJobDelaySeconds: Number(fd.get('postJobDelaySeconds') || 0),
        retryOnCliError: Boolean(fd.get('retryOnCliError')),
        stopOnFirstFailure: Boolean(fd.get('stopOnFirstFailure')),
        taskRestartOnFailure: Boolean(fd.get('taskRestartOnFailure')),
      };
      body.logging = {
        maxSizeMB: Number(fd.get('maxSizeMB') || 10),
        keepFiles: Number(fd.get('keepFiles') || 10),
        retentionDays: Number(fd.get('retentionDays') || 90),
      };
    }
    const saveBtn = $('#saveAutomationBtn');
    const cancelBtn = $('#cancelAutomationBtn');
    saveBtn.disabled = true; cancelBtn.disabled = true;
    $('#autoFormStatus').textContent = 'Instalando e validando automação no agente...';
    try {
      const queued = await command(`/api/v1/machines/${encodeURIComponent(machineId)}/automation/configure`, body);
      await waitForCommand(queued.commandId, { signal, timeoutMs: 120000 });
      if (signal.aborted) return;
      toast('Automação configurada e validada na máquina.');
      await load();
      openMachine(machineId);
    } catch (error) {
      if (!signal.aborted && !isAbortError(error)) {
        $('#autoFormStatus').innerHTML = `<span class="error">${esc(error.message)}</span>`;
        saveBtn.disabled = false; cancelBtn.disabled = false;
      }
    }
  };
}

function triggerTextFileDownload(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function openMachineLocalLogs(machineId) {
  const machine = state.machines.find((x) => x.id === machineId);
  if (!machine) return;
  const signal = resetModalAbort();
  $('#modalCard').classList.add('wide');
  $('#modalBody').innerHTML = `<div class="modal-nav">
      <button type="button" id="backToMachine" class="ghost small">← Voltar para ${esc(machine.displayName)}</button>
      <button type="button" id="refreshLocalLogsBtn" class="ghost small">Atualizar lista</button>
    </div>
    <h2 id="modalTitle" tabindex="-1">Logs locais (AutoRunner) — ${esc(machine.displayName)}</h2>
    <p class="muted">Arquivos em <code>C:\\ProgramData\\SQLBackupAndFTPAuto\\logs</code> (incluindo a subpasta <code>jobs\\</code>).</p>
    <div id="localLogsHost" class="spaced-top"><div class="loading-box">Consultando arquivos de log no agente...</div></div>`;
  $('#backToMachine').onclick = () => openMachine(machineId);

  let files = [];
  let filterQuery = '';
  const selectedPaths = new Set();

  function visibleFiles() {
    const q = searchText(filterQuery);
    return files.filter((f) => !q || searchText(`${f.relativePath} ${f.folder}`).includes(q));
  }

  function syncToolbarState() {
    const count = selectedPaths.size;
    const countEl = $('#localLogsSelectedCount');
    const dlBtn = $('#downloadLocalLogsBtn');
    const delBtn = $('#deleteLocalLogsBtn');
    const selectAll = $('#selectAllLocalLogs');
    if (countEl) countEl.textContent = `${number.format(count)} selecionado(s)`;
    if (dlBtn) dlBtn.disabled = count === 0;
    if (delBtn) delBtn.disabled = count === 0 || !canManageLocalLogs(machine);
    const vis = visibleFiles();
    if (selectAll) selectAll.checked = vis.length > 0 && vis.every((f) => selectedPaths.has(f.relativePath));
  }

  function renderLocalLogsTable() {
    const host = $('#localLogsHost');
    if (!host) return;
    const vis = visibleFiles();
    const toolbar = `<div class="local-logs-toolbar">
        <label class="search-label">Filtrar logs<input id="localLogsFilter" type="search" value="${esc(filterQuery)}" placeholder="Nome ou subpasta (ex.: jobs/)"></label>
        <div class="inline-actions">
          <span id="localLogsSelectedCount" class="muted">0 selecionado(s)</span>
          <button type="button" id="downloadLocalLogsBtn" class="primary small" disabled>Importar / baixar selecionados</button>
          <button type="button" id="deleteLocalLogsBtn" class="danger small" disabled>Apagar selecionados</button>
        </div>
      </div>
      <div id="localLogsActionStatus" class="muted spaced-bottom"></div>`;
    const rows = vis.map((f) => {
      const checked = selectedPaths.has(f.relativePath) ? 'checked' : '';
      return `<tr>
        <td class="checkbox-cell"><input type="checkbox" class="local-log-cb" data-log-path="${esc(f.relativePath)}" aria-label="Selecionar ${esc(f.relativePath)}" ${checked}></td>
        <td><button type="button" class="text-button single-local-log" data-download-one="${esc(f.relativePath)}">${esc(f.name)}</button><div class="muted">${esc(f.relativePath)}</div></td>
        <td>${esc(f.folder === 'raiz' ? 'Raiz' : f.folder)}</td>
        <td class="code-cell">${esc(formatBytes(f.sizeBytes))}</td>
        <td>${esc(formatDate(f.createdAt))}</td>
        <td>${esc(formatDate(f.modifiedAt))}</td>
      </tr>`;
    });
    const headers = [
      { selectAllId: 'selectAllLocalLogs', label: 'Selecionar todos os logs visíveis' },
      'Arquivo',
      'Pasta',
      'Tamanho',
      'Criação',
      'Modificação',
    ];
    host.innerHTML = toolbar + table(headers, rows, { empty: files.length ? 'Nenhum arquivo corresponde ao filtro.' : 'Nenhum arquivo encontrado na pasta logs.' });
    syncToolbarState();

    const filterInput = $('#localLogsFilter');
    if (filterInput) {
      filterInput.oninput = () => {
        const pos = filterInput.selectionStart;
        filterQuery = filterInput.value;
        renderLocalLogsTable();
        const next = $('#localLogsFilter');
        if (next) { next.focus(); if (pos !== null) next.setSelectionRange(pos, pos); }
      };
    }
    const selectAll = $('#selectAllLocalLogs');
    if (selectAll) {
      selectAll.onchange = () => {
        for (const f of vis) {
          if (selectAll.checked) selectedPaths.add(f.relativePath);
          else selectedPaths.delete(f.relativePath);
        }
        host.querySelectorAll('.local-log-cb').forEach((cb) => { cb.checked = selectAll.checked; });
        syncToolbarState();
      };
    }
    host.querySelectorAll('.local-log-cb').forEach((cb) => {
      cb.onchange = () => {
        const rel = cb.getAttribute('data-log-path');
        if (!rel) return;
        if (cb.checked) selectedPaths.add(rel);
        else selectedPaths.delete(rel);
        syncToolbarState();
      };
    });
    const downloadPaths = async (paths) => {
      if (!paths.length) return;
      const statusEl = $('#localLogsActionStatus');
      if (statusEl) statusEl.textContent = `Baixando ${paths.length} arquivo(s) do agente...`;
      try {
        for (let i = 0; i < paths.length; i += 25) {
          const batch = paths.slice(i, i + 25);
          const queued = await command(`/api/v1/machines/${encodeURIComponent(machineId)}/local-logs/read`, { relativePaths: batch });
          const completed = await waitForCommand(queued.commandId, { signal, timeoutMs: 60000 });
          if (signal.aborted) return;
          const gotFiles = Array.isArray(completed.result?.files) ? completed.result.files : [];
          gotFiles.forEach((gf, idx) => {
            const safeName = String(gf.relativePath || gf.name || 'log.txt').replaceAll('/', '_');
            setTimeout(() => triggerTextFileDownload(safeName, String(gf.content || '')), idx * 140);
          });
        }
        if (statusEl) statusEl.innerHTML = `<div class="info-banner ok">${paths.length} arquivo(s) importado(s) para o seu computador.</div>`;
        toast(`${paths.length} log(s) baixado(s).`);
      } catch (error) {
        if (!signal.aborted && !isAbortError(error)) {
          if (statusEl) statusEl.innerHTML = `<span class="error">${esc(error.message)}</span>`;
          toast(error.message, 6000, { error: true });
        }
      }
    };
    host.querySelectorAll('[data-download-one]').forEach((btn) => {
      btn.onclick = () => downloadPaths([btn.dataset.downloadOne]);
    });
    $('#downloadLocalLogsBtn')?.addEventListener('click', () => downloadPaths([...selectedPaths]));
    $('#deleteLocalLogsBtn')?.addEventListener('click', () => {
      const paths = [...selectedPaths];
      if (!paths.length) return;
      confirmAction(
        'Apagar logs selecionados',
        `Deseja apagar ${paths.length} arquivo(s) de log diretamente na máquina ${machine.displayName}? Esta ação não pode ser desfeita.`,
        'Apagar selecionados',
        async () => {
          const queued = await command(`/api/v1/machines/${encodeURIComponent(machineId)}/local-logs/delete`, { relativePaths: paths });
          const completed = await waitForCommand(queued.commandId, { signal, timeoutMs: 60000 });
          if (signal.aborted) return;
          const deletedCount = Number(completed.result?.deletedCount ?? 0);
          const failedCount = Number(completed.result?.failedCount ?? 0);
          selectedPaths.clear();
          toast(failedCount ? `${deletedCount} apagado(s), ${failedCount} falha(s).` : `${deletedCount} arquivo(s) apagado(s) no cliente.`, 5000, { error: failedCount > 0 });
          await fetchList();
        },
        true,
      );
    });
  }

  async function fetchList() {
    $('#localLogsHost').innerHTML = '<div class="loading-box">Listando logs em C:\\ProgramData\\SQLBackupAndFTPAuto\\logs...</div>';
    try {
      const queued = await command(`/api/v1/machines/${encodeURIComponent(machineId)}/local-logs/list`, {});
      const completed = await waitForCommand(queued.commandId, { signal, timeoutMs: 45000 });
      if (signal.aborted) return;
      files = Array.isArray(completed.result?.files) ? completed.result.files : [];
      const valid = new Set(files.map((f) => f.relativePath));
      for (const s of [...selectedPaths]) { if (!valid.has(s)) selectedPaths.delete(s); }
      renderLocalLogsTable();
    } catch (error) {
      if (!signal.aborted && !isAbortError(error)) {
        $('#localLogsHost').innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    }
  }

  $('#refreshLocalLogsBtn').onclick = () => fetchList();
  await fetchList();
}

async function openMachine(id) {
  const m = state.machines.find((x) => x.id === id);
  if (!m) return;
  const context = [machineOrg(m), clientName(m.clientId)].filter(Boolean).map(esc).join(' · ');
  const environment = [m.hostname, m.agent?.version && `Agente ${m.agent.version}`, [m.osName, m.osVersion].filter(Boolean).join(' ')].filter(Boolean).map(esc).join(' · ');
  const canRefresh = can('jobs:read') && m.agent?.capabilities?.inventoryRefresh;
  resetModalAbort();
  $('#modalCard').classList.add('wide');
  $('#modalBody').innerHTML = `<h2 id="modalTitle" tabindex="-1">${esc(m.displayName)}</h2><p class="muted">${context}</p><p class="muted">${environment}</p>
    <div class="cards" data-machine-details="${esc(m.id)}"><div class="panel metric"><small>Agente</small><b id="machineAgentStatus" class="metric-small">${status(machineStatus(m))}</b></div>
    <div class="panel metric"><small>Último contato</small><b id="machineLastSeen" class="metric-small">${esc(formatDate(m.agent?.lastSeenAt))}</b></div>
    <div class="panel metric"><small>SQLBackupAndFTP</small><b id="machineSqlBackup" class="metric-small">${m.sqlBackup?.present ? esc(m.sqlBackup.appVersion || 'Detectado') : 'Ausente'}</b></div></div>
    <div class="machine-tools">
      <div class="inline-actions">
        <button type="button" id="exportDiagBtn" class="ghost small" ${canExportDiagnostics(m) ? '' : 'disabled'}>Exportar diagnóstico (.zip)</button>
        <button type="button" id="openLocalLogsBtn" class="ghost small" ${canViewLocalLogs(m) ? '' : 'disabled'}>Logs locais (AutoRunner)</button>
      </div>
      <div id="machineToolsStatus" class="muted"></div>
    </div>
    ${renderAutomationSection(m)}
    <div class="panel-title"><h3>Jobs</h3><div class="inline-actions"><button type="button" id="newMachineJob" class="primary small" ${canManageMachineJob(m, 'jobCreate') ? '' : 'disabled'}>+ Novo Job</button><button type="button" id="refreshMachine" class="ghost small" ${canRefresh ? '' : 'disabled'}>Atualizar inventário</button></div></div>
    <div class="job-list">${renderMachineJobs(m)}</div>`;
  openModal($('#modalClose'));
  bindMachineJobButtons(m);
  bindMachineAutomationButtons(m);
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
  const details = $('#modal:not(.hidden):not(.closing) [data-machine-details]');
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
  const diagBtn = $('#exportDiagBtn');
  if (diagBtn) diagBtn.disabled = !canExportDiagnostics(machine);
  const logsBtn = $('#openLocalLogsBtn');
  if (logsBtn) logsBtn.disabled = !canViewLocalLogs(machine);
  const autoHost = $('#machineAutomationPanel');
  if (autoHost) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderAutomationSection(machine);
    if (wrapper.firstElementChild) {
      autoHost.replaceWith(wrapper.firstElementChild);
      bindMachineAutomationButtons(machine);
    }
  }
  const newJob = $('#newMachineJob');
  if (newJob) newJob.disabled = !canManageMachineJob(machine, 'jobCreate');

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

async function command(url, payload, intentKey = null, method = 'POST') {
  let idempotencyKey = intentKey ? activeCommandKeys.get(intentKey) : null;
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID();
    if (intentKey) activeCommandKeys.set(intentKey, idempotencyKey);
  }
  const result = await json(url, {
    method,
    headers: { 'Idempotency-Key': idempotencyKey },
    body: payload === undefined ? undefined : JSON.stringify(payload),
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

let modalAbort=null;
function resetModalAbort(){
  if(modalAbort){try{modalAbort.abort();}catch{}}
  modalAbort=new AbortController();
  return modalAbort.signal;
}
function formatBytes(bytes){
  if(bytes===null||bytes===undefined||Number.isNaN(Number(bytes)))return '—';
  const units=['B','KB','MB','GB','TB'];
  let val=Number(bytes),idx=0;
  while(val>=1024&&idx<units.length-1){val/=1024;idx++;}
  return `${val.toFixed(idx===0?0:1)} ${units[idx]}`;
}
async function waitForCommand(commandId,{timeoutMs=60000,signal}={}){
  const started=Date.now();
  while(true){
    if(signal?.aborted)throw new Error('Operação cancelada pelo fechamento da janela.');
    const cmd=await json(`/api/v1/commands/${encodeURIComponent(commandId)}`,{method:'GET',signal});
    if(cmd.status==='succeeded')return cmd;
    if(['failed','rejected','expired','cancelled'].includes(cmd.status)){
      throw new Error(cmd.errorSummary||cmd.errorCode||`Comando falhou (${cmd.status}).`);
    }
    if(Date.now()-started>timeoutMs)throw new Error('Tempo limite aguardando resposta do agente.');
    await new Promise((resolve)=>{
      const timer=setTimeout(done,800);
      const onEvt=(e)=>{if(e.detail?.commandId===commandId)done();};
      const onAbort=()=>done();
      function done(){
        clearTimeout(timer);
        window.removeEventListener('ar:command-event',onEvt);
        signal?.removeEventListener('abort',onAbort);
        resolve();
      }
      window.addEventListener('ar:command-event',onEvt);
      signal?.addEventListener('abort',onAbort,{once:true});
    });
  }
}

function confirmDeleteJob(machineId,jobId){
  const machine=state.machines.find(x=>x.id===machineId);
  const job=machine?.jobs.find(j=>j.id===jobId);
  if(!machine||!job)return;
  const signal=resetModalAbort();
  $('#modalCard').classList.remove('wide');
  $('#modalBody').innerHTML=`<div class="modal-nav"><button type="button" id="backToMachine" class="ghost small">← Voltar</button></div>
    <h2 id="modalTitle" tabindex="-1">Excluir job</h2>
    <p>Deseja excluir o job <strong>${esc(job.name)}</strong> do SQLBackupAndFTP nesta máquina? Esta ação utiliza a CLI oficial (<code>--delete-job</code>) e não pode ser desfeita.</p>
    <div id="deleteJobStatus" class="muted spaced-top"></div>
    <div class="inline-actions spaced-top">
      <button type="button" id="confirmDeleteJobBtn" class="danger">Excluir job</button>
      <button type="button" id="cancelDeleteJobBtn" class="ghost">Cancelar</button>
    </div>`;
  $('#backToMachine').onclick=()=>openMachine(machineId);
  $('#cancelDeleteJobBtn').onclick=()=>openMachine(machineId);
  $('#confirmDeleteJobBtn').onclick=async()=>{
    const btn=$('#confirmDeleteJobBtn');
    const cancelBtn=$('#cancelDeleteJobBtn');
    btn.disabled=true;cancelBtn.disabled=true;
    $('#deleteJobStatus').textContent='Enviando exclusão para o agente...';
    try{
      const queued=await command(`/api/v1/jobs/${encodeURIComponent(jobId)}`,undefined,null,'DELETE');
      $('#deleteJobStatus').textContent='Aguardando confirmação do agente...';
      await waitForCommand(queued.commandId,{signal});
      toast('Job excluído no SQLBackupAndFTP.');
      await load();
      openMachine(machineId);
    }catch(error){
      if(!signal.aborted && !isAbortError(error)){
        $('#deleteJobStatus').innerHTML=`<span class="error">${esc(error.message)}</span>`;
        btn.disabled=false;cancelBtn.disabled=false;
      }
    }
  };
}

async function openJobLogs(machineId,jobId){
  const machine=state.machines.find(x=>x.id===machineId);
  const job=machine?.jobs.find(j=>j.id===jobId);
  if(!machine||!job)return;
  const signal=resetModalAbort();
  $('#modalCard').classList.add('wide');
  const canFetchNative=canManageMachineJob(machine,'jobLogs');
  $('#modalBody').innerHTML=`<div class="modal-nav">
      <button type="button" id="backToMachine" class="ghost small">← Voltar para ${esc(machine.displayName)}</button>
      <button type="button" id="refreshJobLogs" class="primary small" ${canFetchNative?'':'disabled'}>Atualizar logs nativos</button>
    </div>
    <h2 id="modalTitle" tabindex="-1">Logs do job: ${esc(job.name)}</h2>
    <p class="muted">${esc(job.jobType||'Backup')} · ${job.isScheduled?'Agendado':'Manual'}</p>
    <div id="nativeLogsSection" class="spaced-top"><div class="loading-box">Carregando histórico...</div></div>
    <div id="remoteLogsSection" class="spaced-top"></div>`;
  $('#backToMachine').onclick=()=>openMachine(machineId);

  let nativeRuns=[];
  let runStatusFilter='all';
  let severityFilter='all';

  function renderNativeRuns(){
    const box=$('#nativeLogsSection');
    if(!box)return;
    const filtered=nativeRuns.filter(r=>runStatusFilter==='all'||(runStatusFilter==='success'&&r.isSuccess===true)||(runStatusFilter==='failed'&&r.isSuccess===false));
    const toolbar=`<div class="panel-title"><h3>Histórico nativo (SQLBackupAndFTP)</h3></div>
      <div class="log-toolbar">
        <div class="inline-actions">
          <label>Status da execução<select id="logRunFilter"><option value="all" ${runStatusFilter==='all'?'selected':''}>Todos</option><option value="success" ${runStatusFilter==='success'?'selected':''}>Sucesso</option><option value="failed" ${runStatusFilter==='failed'?'selected':''}>Falha</option></select></label>
          <label>Severidade dos passos<select id="logSevFilter"><option value="all" ${severityFilter==='all'?'selected':''}>Todas</option><option value="Error" ${severityFilter==='Error'?'selected':''}>Erro</option><option value="Warning" ${severityFilter==='Warning'?'selected':''}>Aviso</option><option value="Info" ${severityFilter==='Info'?'selected':''}>Info</option><option value="Detail" ${severityFilter==='Detail'?'selected':''}>Detalhe</option></select></label>
        </div>
        <span class="muted">${number.format(filtered.length)} execução(ões) exibida(s)</span>
      </div>`;
    if(!filtered.length){
      box.innerHTML=toolbar+`<div class="empty">${nativeRuns.length?'Nenhuma execução corresponde ao filtro.':'Nenhum log nativo retornado para este job.'}</div>`;
    }else{
      const cards=filtered.map((run,idx)=>{
        const ok=run.isSuccess===true;
        const statusKey=run.isSuccess===null?'unknown':(ok?'succeeded':'failed');
        const logs=(run.logs||[]).filter(l=>severityFilter==='all'||l.severity===severityFilter);
        const logRows=logs.map(l=>{
          const params=Object.entries(l.params||{}).map(([k,v])=>`${k}=${v}`).join(' · ');
          const sevClass=`sev-${esc(l.severity||'Info')}`;
          return `<div class="log-line"><span class="log-line-time">${esc(formatDate(l.createdDate))}</span><span class="sev-badge ${sevClass}">${esc(l.severity||'Info')}</span><div class="log-line-msg"><strong>${esc(l.actionType||'')}</strong>${params?` — <span class="muted">${esc(params)}</span>`:''}</div></div>`;
        }).join('');
        const objResRows=(run.objectResults||[]).map(o=>`<tr><td>${esc(o.fullObjectName||o.objectName)}</td><td>${status(o.isSuccess?'succeeded':'failed')}</td><td>${esc(o.detailInfo||'—')}</td></tr>`);
        const objRows=(run.objects||[]).map(o=>`<tr><td>${esc(o.objectName)}</td><td>${esc(o.folder||'—')}</td><td>${esc(formatBytes(o.archiveSize??o.size))}</td><td>${status(o.isSuccess?'succeeded':'failed')}</td></tr>`);
        return `<details class="log-run" ${idx===0?'open':''}>
          <summary>
            <div class="inline-actions"><strong>Execução #${esc(run.id)}</strong><span class="job-badge">${esc(run.backupType||run.backupTypeCode||'Backup')}</span>${status(statusKey)}</div>
            <div class="muted">${esc(formatDate(run.startTime))} → ${esc(formatDate(run.endTime))} · Tamanho: ${esc(formatBytes(run.size))} / Arquivo: ${esc(formatBytes(run.archiveSize))}</div>
          </summary>
          <div class="log-run-body">
            ${objResRows.length?`<div><h4>Bancos / Objetos</h4>${table(['Objeto','Status','Detalhes'],objResRows,{compact:true})}</div>`:''}
            ${objRows.length?`<div><h4>Arquivos enviados</h4>${table(['Arquivo','Pasta','Tamanho','Status'],objRows,{compact:true})}</div>`:''}
            <div><h4>Passos do log (${logs.length})</h4><div class="log-lines">${logRows||'<div class="empty">Nenhum passo corresponde ao filtro de severidade.</div>'}</div></div>
          </div>
        </details>`;
      }).join('');
      box.innerHTML=toolbar+cards;
    }
    const rf=$('#logRunFilter'),sf=$('#logSevFilter');
    if(rf)rf.onchange=()=>{runStatusFilter=rf.value;renderNativeRuns();};
    if(sf)sf.onchange=()=>{severityFilter=sf.value;renderNativeRuns();};
  }

  async function loadAllLogs(fetchNative){
    const remotePromise=json(`/api/v1/jobs/${encodeURIComponent(jobId)}/logs`,{method:'GET',signal}).catch(e=>({error:e.message,items:[]}));
    const remoteData=await remotePromise;
    if(signal.aborted)return;
    const normalizedRemote=(remoteData.items||[]).map(e=>({
      id:e.id,
      jobId:e.jobId||e.job_id||jobId,
      machineId:e.machineId||e.machine_id||machineId,
      clientId:e.clientId||e.client_id||machine.clientId||null,
      organizationId:e.organizationId||e.organization_id||machine.organizationId||null,
      backupType:e.backupType||e.backup_type||'',
      status:e.status,
      startedAt:e.startedAt||e.started_at,
      completedAt:e.completedAt||e.completed_at||null,
      durationSeconds:e.durationSeconds??e.duration_seconds??null,
      exitCode:e.exitCode??e.exit_code??null,
      summary:e.summary||'',
    }));
    const remoteRows=normalizedRemote.map(e=>{
      const shortSum=shortExecutionSummary(e,job.name);
      return `<tr><td>${esc(formatDate(e.startedAt))}</td><td>${esc(e.backupType||'—')}</td><td>${status(e.status)}</td><td>${esc(e.exitCode??'—')}</td><td>${esc(formatDuration(e.durationSeconds,e.startedAt,e.completedAt))}</td><td class="summary-ellipsis" title="${esc(shortSum)}">${esc(shortSum)}</td><td><button type="button" class="small ghost" data-view-remote-log="${esc(e.id)}">Ver log</button></td></tr>`;
    });
    const remoteHost=$('#remoteLogsSection');
    remoteHost.innerHTML=`<div class="panel-title"><h3>Execuções remotas (Control Plane)</h3></div>`+table(['Início','Tipo','Status','Saída','Duração','Resumo','Ações'],remoteRows,{compact:true,empty:remoteData.error||'Nenhuma execução remota registrada para este job.'});
    bindRowAction(remoteHost,'view-remote-log',normalizedRemote,(item)=>{
      void openExecutionLog(item.id,{execution:item,returnTo:()=>openJobLogs(machineId,jobId),returnLabel:'← Voltar para logs do job'});
    });

    if(!fetchNative){return;}
    const btn=$('#refreshJobLogs');
    if(btn)btn.disabled=true;
    $('#nativeLogsSection').innerHTML='<div class="loading-box">Consultando logs nativos (routines.db read-only) no agente...</div>';
    try{
      const queued=await command(`/api/v1/jobs/${encodeURIComponent(jobId)}/logs-fetch`,{limitRuns:15,limitLogEntriesPerRun:100});
      const completed=await waitForCommand(queued.commandId,{signal});
      if(signal.aborted)return;
      const nl=completed.result?.nativeLogs;
      nativeRuns=Array.isArray(nl?.runs)?nl.runs:[];
      renderNativeRuns();
    }catch(error){
      if(!signal.aborted){
        $('#nativeLogsSection').innerHTML=`<div class="panel-title"><h3>Histórico nativo (SQLBackupAndFTP)</h3></div><div class="error">${esc(error.message)}</div>`;
      }
    }finally{
      if(btn&&!signal.aborted)btn.disabled=!canManageMachineJob(machine,'jobLogs');
    }
  }

  $('#refreshJobLogs').onclick=()=>loadAllLogs(true);
  if(canFetchNative){
    await loadAllLogs(true);
  }else{
    $('#nativeLogsSection').innerHTML='<div class="panel-title"><h3>Histórico nativo (SQLBackupAndFTP)</h3></div><div class="empty">Agente offline ou sem capacidade jobLogs para consultar logs locais no momento.</div>';
    await loadAllLogs(false);
  }
}

function normalizeDbArray(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/[\r\n,]+/).map((item) => item.trim()).filter(Boolean);
  return [];
}

function normalizeNativeCompressionValue(value) {
  if (value === true) return 'Compress';
  if (value === false) return 'DoNotCompress';
  const str = String(value || 'Default').trim();
  return ['Default', 'Compress', 'DoNotCompress'].includes(str) ? str : 'Default';
}

function normalizeDbTimeoutValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value));
  const raw = String(value ?? '').trim();
  if (/^\d+$/.test(raw)) return Math.max(0, Number(raw));
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(raw);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return 0;
}

function formatLocalDatetimeInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function utcIsoToLocalInput(value) {
  const raw = String(value || '').trim();
  if (raw) {
    const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) return formatLocalDatetimeInput(parsed);
  }
  const fallback = new Date();
  fallback.setHours(23, 0, 0, 0);
  return formatLocalDatetimeInput(fallback);
}

function localInputToUtcIso(value) {
  const raw = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!match) return raw;
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] || 0));
  if (Number.isNaN(dt.getTime())) return raw;
  return dt.toISOString().slice(0, 19);
}

function normalizeSqlServerInput(connType, server) {
  const s = String(server || '').trim();
  if (!s) return '';
  if (['local-sql', 'remote-sql', 'sql-server', 'sql-server-local', 'mssql', ''].includes(String(connType || '').toLowerCase())) {
    return s.replaceAll('/', '\\');
  }
  return s;
}

function defaultJobTemplate(){
  const now=new Date();
  now.setHours(23,0,0,0);
  return {
    version:1,jobType:'backup',name:'',localStorageMethod:'BackupAllAndSend',outputFileNameFormat:'DateAndTime',
    backupToSubFolders:false,publishWebLog:false,
    connection:{$t:'local-sql',server:'.\\SQLEXPRESS',timeout:30,encrypt:false,trustServerCertificate:true,name:'',userName:'',password:'',integratedSecurity:true},
    backup:{$t:'mssql',enableCheckSum:false,verifyAfterBackup:false,copyOnly:false,brokenChainBehavior:'Warning',nativeBackupCompression:'Default',ignoreOfflineDatabases:true,allNonSystemDatabases:false,databases:[],excludeDatabases:[],dbTimeout:0},
    destinations:[],
    schedule:{enabled:false,startAt:now.toISOString().slice(0,19),runMissedBackup:true,weekdays:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],full:{enabled:true,scheduleType:'Direct',intervalMinutes:1440},differential:{enabled:false,scheduleType:'Direct',intervalMinutes:0},transactionLog:{enabled:false,scheduleType:'Direct',intervalMinutes:0},incremental:{enabled:false,scheduleType:'Direct',intervalMinutes:0}},
    compression:{compressionEnabled:true,level:'Normal',method:'MZip',engine:'EInternal',priority:'Normal',encryptionMethod:'Compatible',encryptionEnabled:false},
    folderBackup:{enabled:false,folders:[],includeMasks:[],excludeMasks:[],backupTypes:[1,2,3,5]},
    scripts:[
      {phase:'before',scriptType:'CommandLine',text:'',stopOnFailed:true,timeout:'00:15:00'},
      {phase:'before',scriptType:'Sql',text:'',stopOnFailed:true,timeout:'00:15:00'},
      {phase:'after',scriptType:'CommandLine',text:'',stopOnFailed:true,timeout:'00:15:00'},
      {phase:'after',scriptType:'Sql',text:'',stopOnFailed:true,timeout:'00:15:00'}
    ]
  };
}

async function fetchMachineJobEnvironment(machine, { signal } = {}) {
  if (!machine?.agent || machine.agent.status !== 'online' || machine.agent.capabilities?.jobEnvironment !== true) {
    return null;
  }
  const queued = await command(`/api/v1/machines/${encodeURIComponent(machine.id)}/jobs/environment`, {}, null, 'POST');
  const completed = await waitForCommand(queued.commandId, { signal, timeoutMs: 45000 });
  return completed.result?.environment || null;
}

async function openJobEditor(machineId,jobId=null){
  const machine=state.machines.find(x=>x.id===machineId);
  if(!machine)return;
  const isEdit=Boolean(jobId);
  const job=isEdit?machine.jobs.find(j=>j.id===jobId):null;
  if(isEdit&&!job)return;
  const signal=resetModalAbort();
  $('#modalCard').classList.add('wide');
  $('#modalBody').innerHTML=`<div class="modal-nav"><button type="button" id="backToMachine" class="ghost small">← Voltar para ${esc(machine.displayName)}</button></div>
    <h2 id="modalTitle" tabindex="-1">${isEdit?`Editar job: ${esc(job.name)}`:'Novo job de backup'}</h2>
    <div id="jobEditorHost"><div class="loading-box">${isEdit?'Carregando configuração atual e ambiente do agente...':'Descobrindo instâncias SQL Server, bancos e presets do cliente...'}</div></div>`;
  $('#backToMachine').onclick=()=>openMachine(machineId);

  let cfg=defaultJobTemplate();
  let env=null;
  let envWarning='';
  if(isEdit){
    try{
      const [configCmd, envData] = await Promise.all([
        (async()=>{
          const queued=await command(`/api/v1/jobs/${encodeURIComponent(jobId)}/config-fetch`,{});
          return waitForCommand(queued.commandId,{signal});
        })(),
        fetchMachineJobEnvironment(machine,{signal}).catch((err)=>{ if (!signal.aborted && !isAbortError(err)) envWarning = err?.message || ''; return null; }),
      ]);
      if(signal.aborted)return;
      env=envData;
      if(configCmd.result?.config){
        const raw=configCmd.result.config;
        cfg={
          ...cfg,
          ...raw,
          connection:{...cfg.connection,...(raw.connection||{})},
          backup:{...cfg.backup,...(raw.backup||{})},
          compression:{...cfg.compression,...(raw.compression||{})},
          folderBackup:{...cfg.folderBackup,...(raw.folderBackup||{})},
          schedule:{...cfg.schedule,...(raw.schedule||{})},
        };
      }
    }catch(error){
      if(!signal.aborted)$('#jobEditorHost').innerHTML=`<div class="error">${esc(error.message)}</div>`;
      return;
    }
  }else{
    try{
      env=await fetchMachineJobEnvironment(machine,{signal});
    }catch(err){
      env=null;
      if(!signal.aborted&&!isAbortError(err))envWarning=err?.message||'';
    }
    if(signal.aborted)return;
    const defs=env?.defaults;
    if(defs){
      cfg={
        ...cfg,
        localStorageMethod:defs.localStorageMethod||cfg.localStorageMethod,
        outputFileNameFormat:defs.outputFileNameFormat||cfg.outputFileNameFormat,
        backupToSubFolders:defs.backupToSubFolders??cfg.backupToSubFolders,
        publishWebLog:defs.publishWebLog??cfg.publishWebLog,
        tempFolder:defs.tempFolder??cfg.tempFolder,
        connection:defs.connection?{...cfg.connection,...defs.connection}:cfg.connection,
        backup:defs.backup?{...cfg.backup,...defs.backup,databases:[],excludeDatabases:[],allNonSystemDatabases:false}:cfg.backup,
        compression:defs.compression?{...cfg.compression,...defs.compression}:cfg.compression,
        folderBackup:defs.folderBackup?{...cfg.folderBackup,...defs.folderBackup}:cfg.folderBackup,
        scripts:Array.isArray(defs.scripts)&&defs.scripts.length?defs.scripts:cfg.scripts,
        schedule:{...cfg.schedule,...(defs.schedule||{}),enabled:false},
        destinations:Array.isArray(defs.destinations)?defs.destinations.map((d,i)=>({...d,ord:d.ord??i})):[],
      };
    }else if(Array.isArray(env?.sqlInstances)&&env.sqlInstances.length){
      const preferred=env.sqlInstances.find(inst=>inst.status==='Running')||env.sqlInstances[0];
      if(preferred?.serverName)cfg.connection={...cfg.connection,server:preferred.serverName,integratedSecurity:true};
    }
  }

  const sqlInstances=Array.isArray(env?.sqlInstances)?env.sqlInstances:[];
  const destinationPresets=(env?.destinationPresets&&typeof env.destinationPresets==='object')?env.destinationPresets:{};
  let discoveredDbs=Array.isArray(env?.initialDatabases?.databases)?env.initialDatabases.databases:[];
  let lastConnTest=env?.initialDatabases||null;
  let dbFilter='';

  function applyDestinationPreset(type,ord){
    const preset=destinationPresets[type];
    if(preset&&typeof preset==='object'){
      return {...preset,$t:type,ord,password:'',accessKey:'',secretKey:'',accountKey:'',applicationKey:'',sshPrivateKey:''};
    }
    return {$t:type,name:type==='folder'?'C:\\Backups':'',path:type==='folder'?'C:\\Backups':'/',ord,userName:'',password:''};
  }

  const dests=Array.isArray(cfg.destinations)&&cfg.destinations.length?cfg.destinations.map((d,i)=>({...d,ord:d.ord??i})):[];
  const scripts=Array.isArray(cfg.scripts)?cfg.scripts:defaultJobTemplate().scripts;
  const findScript=(phase,type)=>scripts.find(s=>s.phase===phase&&s.scriptType===type)||{phase,scriptType:type,text:'',stopOnFailed:true,timeout:'00:15:00'};
  const conn=cfg.connection||{};
  const bkp=cfg.backup||{};
  const sched=cfg.schedule||{};
  const comp=cfg.compression||{};
  const fb=cfg.folderBackup||{};
  const initialDbsList=normalizeDbArray(bkp.databases);
  const selectedDbSet=new Set(initialDbsList);
  const initialExcludeList=normalizeDbArray(bkp.excludeDatabases);
  const nativeCompVal=normalizeNativeCompressionValue(bkp.nativeBackupCompression);
  const dbTimeoutVal=normalizeDbTimeoutValue(bkp.dbTimeout);
  let activeTab='geral';

  const weekdaysMeta=[['Sunday','Dom'],['Monday','Seg'],['Tuesday','Ter'],['Wednesday','Qua'],['Thursday','Qui'],['Friday','Sex'],['Saturday','Sáb']];
  const destLabels={folder:'Pasta Local / Rede',ftp:'FTP / SFTP / FTPS','amazon-s3':'Amazon S3','s3-compatible':'S3 Compatível','google-drive':'Google Drive',onedrive:'OneDrive',dropbox:'Dropbox','azure-blob':'Azure Blob Storage'};

  function renderDestFields(d,idx){
    const t=d.$t||'folder';
    const hint=(flag,label='Credencial configurada no agente — deixe em branco para manter')=>flag?`<span class="secret-hint">${esc(label)}</span>`:'';
    const ph=(flag)=>flag?'Deixe em branco para manter':'';
    const presetTag=d.sourceJobName?`<span class="secret-hint">Pré-preenchido do job "${esc(d.sourceJobName)}"</span>`:'';
    let fields='';
    if(t==='folder'){
      fields=`<label>Caminho da pasta<input data-dest-idx="${idx}" data-dest-key="path" value="${esc(d.path||d.name||'')}" placeholder="C:\\Backups" required></label>
        <div class="form-grid"><label>Usuário de rede (opcional)<input data-dest-idx="${idx}" data-dest-key="userName" value="${esc(d.userName||'')}"></label>
        <label>Senha de rede (opcional)<input type="password" data-dest-idx="${idx}" data-dest-key="password" value="" placeholder="${ph(d.hasPassword)}">${hint(d.hasPassword)}</label></div>`;
    }else if(t==='ftp'){
      fields=`<div class="form-grid three">
          <label>Host<input data-dest-idx="${idx}" data-dest-key="hostName" value="${esc(d.hostName||d.host||'')}" placeholder="ftp.exemplo.com" required></label>
          <label>Porta<input type="number" data-dest-idx="${idx}" data-dest-key="port" value="${esc(d.port??21)}"></label>
          <label>Protocolo<select data-dest-idx="${idx}" data-dest-key="protocol">${['Ftp','Sftp','Ftps'].map(p=>`<option value="${p}" ${d.protocol===p?'selected':''}>${p}</option>`).join('')}</select></label>
        </div>
        <label>Pasta remota<input data-dest-idx="${idx}" data-dest-key="path" value="${esc(d.path||'/')}"></label>
        <div class="form-grid"><label>Usuário<input data-dest-idx="${idx}" data-dest-key="userName" value="${esc(d.userName||'')}"></label>
        <label>Senha<input type="password" data-dest-idx="${idx}" data-dest-key="password" value="" placeholder="${ph(d.hasPassword)}">${hint(d.hasPassword)}</label></div>`;
    }else if(t==='amazon-s3'||t==='s3-compatible'){
      fields=`<div class="form-grid">
          <label>Bucket<input data-dest-idx="${idx}" data-dest-key="bucketName" value="${esc(d.bucketName||'')}" required></label>
          ${t==='amazon-s3'
            ?`<label>Região<input data-dest-idx="${idx}" data-dest-key="region" value="${esc(d.region||'us-east-1')}"></label>`
            :`<label>Endpoint S3<input data-dest-idx="${idx}" data-dest-key="endPoint" value="${esc(d.endPoint||'')}" placeholder="https://s3.exemplo.com"></label>`}
        </div>
        <label>Prefixo / Pasta<input data-dest-idx="${idx}" data-dest-key="path" value="${esc(d.path||'')}"></label>
        <div class="form-grid">
          <label>Access Key<input data-dest-idx="${idx}" data-dest-key="accessKey" value="" placeholder="${ph(d.hasAccessKey)}">${hint(d.hasAccessKey,'Access Key configurada')}</label>
          <label>Secret Key<input type="password" data-dest-idx="${idx}" data-dest-key="secretKey" value="" placeholder="${ph(d.hasSecretKey)}">${hint(d.hasSecretKey,'Secret Key configurada')}</label>
        </div>`;
    }else if(t==='azure-blob'){
      fields=`<div class="form-grid">
          <label>Container<input data-dest-idx="${idx}" data-dest-key="containerName" value="${esc(d.containerName||'')}" required></label>
          <label>Account Name<input data-dest-idx="${idx}" data-dest-key="accountName" value="${esc(d.accountName||'')}"></label>
        </div>
        <div class="form-grid">
          <label>Pasta<input data-dest-idx="${idx}" data-dest-key="path" value="${esc(d.path||'')}"></label>
          <label>Account Key<input type="password" data-dest-idx="${idx}" data-dest-key="accountKey" value="" placeholder="${ph(d.hasAccountKey)}">${hint(d.hasAccountKey,'Account Key configurada')}</label>
        </div>`;
    }else{
      fields=`<div class="form-grid">
          <label>Nome / Conta<input data-dest-idx="${idx}" data-dest-key="name" value="${esc(d.name||'')}"></label>
          <label>Pasta remota<input data-dest-idx="${idx}" data-dest-key="path" value="${esc(d.path||'/')}"></label>
        </div>`;
    }
    return `<div class="dest-card" data-dest-card="${idx}">
      <div class="dest-head">
        <div><strong>Destino #${idx+1}</strong>${presetTag?`<div>${presetTag}</div>`:''}</div>
        <div class="inline-actions">
          <select data-dest-type="${idx}" aria-label="Tipo do destino ${idx+1}">${Object.entries(destLabels).map(([k,lbl])=>`<option value="${k}" ${t===k?'selected':''}>${esc(lbl)}</option>`).join('')}</select>
          <button type="button" class="small ghost danger-text" data-remove-dest="${idx}">Remover</button>
        </div>
      </div>
      ${fields}
    </div>`;
  }

  function renderDestList(){
    const listEl=$('#destList');
    if(!listEl)return;
    listEl.innerHTML=dests.length?dests.map((d,i)=>renderDestFields(d,i)).join(''):'<div class="empty">Nenhum destino adicionado. Clique em "+ Adicionar destino".</div>';
    listEl.querySelectorAll('[data-dest-type]').forEach(sel=>{
      sel.onchange=()=>{
        const idx=Number(sel.dataset.destType);
        dests[idx]=applyDestinationPreset(sel.value,idx);
        renderDestList();
      };
    });
    listEl.querySelectorAll('[data-dest-key]').forEach(inp=>{
      inp.oninput=()=>{
        const idx=Number(inp.dataset.destIdx);
        const k=inp.dataset.destKey;
        dests[idx][k]=inp.type==='number'?(Number(inp.value)||0):inp.value;
        if(k==='path'&&dests[idx].$t==='folder'&&!dests[idx].name)dests[idx].name=inp.value;
        if(['password','accessKey','secretKey','accountKey','applicationKey','sshPrivateKey'].includes(k)&&inp.value){
          delete dests[idx].inheritSecretsFromJobId;
          delete dests[idx].inheritSecretsFromDestOrd;
        }
      };
    });
    listEl.querySelectorAll('[data-remove-dest]').forEach(btn=>{
      btn.onclick=()=>{dests.splice(Number(btn.dataset.removeDest),1);renderDestList();};
    });
  }

  const tabs=[
    ['geral','Geral'],
    ['conexao','Conexão com Banco'],
    ['bancos','Bancos de Dados'],
    ['destinos','Destinos'],
    ['agenda','Agendamento'],
    ['avancado','Compressão, Pastas & Scripts'],
  ];
  const sBeforeCmd=findScript('before','CommandLine'),sBeforeSql=findScript('before','Sql');
  const sAfterCmd=findScript('after','CommandLine'),sAfterSql=findScript('after','Sql');
  const connTypes=[['local-sql','SQL Server (Local)'],['remote-sql','SQL Server (Remoto)'],['mysql','MySQL'],['postgresql','PostgreSQL'],['local-postgresql','PostgreSQL (Local)'],['azure-sql','Azure SQL'],['amazon-rds','Amazon RDS']];
  const startAtVal=utcIsoToLocalInput(sched.startAt);
  const selectedDays=new Set(Array.isArray(sched.weekdays)?sched.weekdays:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']);
  const canTestConn=can('jobs:read')&&machine.agent?.status==='online'&&machine.agent?.capabilities?.jobTestConnection===true;
  const connHintLabel=conn.hasPassword
    ?(conn.sourceJobName?`Senha herdada do job "${conn.sourceJobName}" no agente — deixe em branco para manter`:'Senha configurada no agente — deixe em branco para manter')
    :'';
  const prefillBanner=(!isEdit&&env?.templateJobName)
    ?`<div class="info-banner">Configurações pré-preenchidas a partir do job <strong>${esc(env.templateJobName)}</strong>. O agendamento foi mantido desligado por padrão.</div>`
    :(envWarning?`<div class="info-banner err">Não foi possível consultar automaticamente o ambiente do agente: ${esc(envWarning)}</div>`:'');
  const instancesHtml=sqlInstances.length
    ?`<div>
        <label>Instâncias SQL Server detectadas na máquina
          <select id="sqlInstanceSelect">
            <option value="">Personalizado...</option>
            ${sqlInstances.map(inst=>`<option value="${esc(inst.serverName)}" ${(conn.server||'')===inst.serverName?'selected':''}>${esc(inst.serverName)} (${esc(inst.status||'Unknown')})</option>`).join('')}
          </select>
        </label>
        <div class="instance-bar spaced-top">${sqlInstances.map(inst=>`<button type="button" class="chip-btn ${(conn.server||'')===inst.serverName?'active':''}" data-pick-instance="${esc(inst.serverName)}">${esc(inst.serverName)} · ${esc(inst.status||'?')}</button>`).join('')}</div>
      </div>`
    :'';

  $('#jobEditorHost').innerHTML=`
    ${prefillBanner}
    <div class="section-tabs" role="tablist">${tabs.map(([id,lbl])=>`<button type="button" role="tab" class="tab-btn ${id===activeTab?'active':''}" data-tab="${id}">${esc(lbl)}</button>`).join('')}</div>
    <form id="jobEditorForm">
      <div class="tab-panel" data-panel="geral">
        <label>Nome do Job<input name="name" value="${esc(cfg.name||'')}" maxlength="200" required ${isEdit?'readonly':''}></label>
        ${isEdit?'<p class="muted">Na edição, o nome permanece fixo para atualizar o mesmo job com segurança via --import-job.</p>':''}
        <div class="form-grid">
          <label>Armazenamento local<select name="localStorageMethod">${['BackupAllAndSend','BackupOneByOneAndSend','LeaveLocalCopy'].map(v=>`<option value="${v}" ${cfg.localStorageMethod===v?'selected':''}>${v}</option>`).join('')}</select></label>
          <label>Formato do nome de arquivo<select name="outputFileNameFormat">${['DateAndTime','DateOnly','Fixed'].map(v=>`<option value="${v}" ${cfg.outputFileNameFormat===v?'selected':''}>${v}</option>`).join('')}</select></label>
        </div>
        <div class="form-grid">
          <label class="check-row"><input type="checkbox" class="check-inline" name="backupToSubFolders" ${cfg.backupToSubFolders?'checked':''}> Criar subpasta por banco de dados</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="publishWebLog" ${cfg.publishWebLog?'checked':''}> Publicar Web Log</label>
        </div>
      </div>

      <div class="tab-panel hidden" data-panel="conexao">
        ${instancesHtml}
        <div class="form-grid">
          <label>Tipo de SGBD<select id="connTypeSelect" name="connType">${connTypes.map(([v,lbl])=>`<option value="${v}" ${(conn.$t||'local-sql')===v?'selected':''}>${esc(lbl)}</option>`).join('')}</select></label>
          <div class="inline-test-row">
            <label>Servidor / Instância<input id="connServerInput" name="connServer" value="${esc(conn.server||'.\\SQLEXPRESS')}" placeholder=".\\SQLEXPRESS" required></label>
            <button type="button" id="testConnBtn" class="ghost small" ${canTestConn?'':'disabled'}>Testar conexão e listar bancos</button>
          </div>
        </div>
        <div id="connTestStatus"></div>
        <div class="form-grid three">
          <label>Porta (MySQL/PostgreSQL)<input type="number" name="connPort" value="${esc(conn.port??'')}" placeholder="3306 / 5432"></label>
          <label>Timeout conexão (seg)<input type="number" name="connTimeout" value="${esc(conn.timeout??30)}" min="5" max="3600"></label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="integratedSecurity" ${conn.integratedSecurity!==false?'checked':''}> Autenticação integrada (Windows)</label>
        </div>
        <div class="form-grid">
          <label>Usuário<input name="connUserName" value="${esc(conn.userName||'')}"></label>
          <label>Senha<input type="password" name="connPassword" value="" placeholder="${conn.hasPassword?'Deixe em branco para manter a senha atual':''}">${connHintLabel?`<span class="secret-hint">${esc(connHintLabel)}</span>`:''}</label>
        </div>
        <div class="form-grid">
          <label class="check-row"><input type="checkbox" class="check-inline" name="connEncrypt" ${conn.encrypt?'checked':''}> Criptografar conexão (Encrypt)</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="connTrustCert" ${conn.trustServerCertificate!==false?'checked':''}> Confiar no certificado do servidor</label>
        </div>
      </div>

      <div class="tab-panel hidden" data-panel="bancos">
        <label class="check-row"><input type="checkbox" class="check-inline" name="allNonSystemDatabases" ${bkp.allNonSystemDatabases?'checked':''}> Todos os bancos não-sistema</label>
        <div id="dbPickerHost"></div>
        <div class="form-grid">
          <label>Bancos incluídos (separados por vírgula ou linha)<textarea id="databasesTextarea" name="databases" placeholder="betaexpress">${esc(initialDbsList.join(', '))}</textarea></label>
          <label>Bancos excluídos (separados por vírgula ou linha)<textarea name="excludeDatabases" placeholder="temp_db">${esc(initialExcludeList.join(', '))}</textarea></label>
        </div>
        <div class="form-grid three">
          <label class="check-row"><input type="checkbox" class="check-inline" name="enableCheckSum" ${bkp.enableCheckSum?'checked':''}> CHECKSUM</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="verifyAfterBackup" ${bkp.verifyAfterBackup?'checked':''}> Verificar após backup</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="copyOnly" ${bkp.copyOnly?'checked':''}> Copy-Only</label>
          <label>Compressão nativa SQL<select name="nativeBackupCompression">${[['Default','Padrão do servidor'],['Compress','Comprimir'],['DoNotCompress','Não comprimir']].map(([v,lbl])=>`<option value="${v}" ${nativeCompVal===v?'selected':''}>${lbl}</option>`).join('')}</select></label>
          <label>Cadeia quebrada<select name="brokenChainBehavior">${[['Warning','Avisar (Warning)'],['Ignore','Ignorar (Ignore)'],['Error','Falhar (Error)']].map(([v,lbl])=>`<option value="${v}" ${(bkp.brokenChainBehavior||'Warning')===v?'selected':''}>${lbl}</option>`).join('')}</select></label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="ignoreOfflineDatabases" ${bkp.ignoreOfflineDatabases!==false?'checked':''}> Ignorar bancos offline</label>
          <label>Timeout DB (seg)<input type="number" name="dbTimeout" value="${esc(dbTimeoutVal)}" min="0" max="86400"></label>
        </div>
      </div>

      <div class="tab-panel hidden" data-panel="destinos">
        <div class="panel-title"><h3>Destinos configurados</h3><button type="button" id="addDestBtn" class="ghost small">+ Adicionar destino</button></div>
        <div id="destList" class="job-list"></div>
      </div>

      <div class="tab-panel hidden" data-panel="agenda">
        <div class="form-grid">
          <label class="check-row"><input type="checkbox" class="check-inline" name="schedEnabled" ${sched.enabled?'checked':''}> Agendamento ativo</label>
          <label class="check-row"><input type="checkbox" class="check-inline" name="runMissedBackup" ${sched.runMissedBackup!==false?'checked':''}> Executar backup perdido ao iniciar</label>
        </div>
        <label>Data / Hora inicial<input type="datetime-local" name="schedStartAt" value="${esc(startAtVal)}"></label>
        <div>
          <label>Dias da semana</label>
          <div class="weekday-grid">${weekdaysMeta.map(([day,lbl])=>`<label class="weekday-chip"><input type="checkbox" class="check-inline" name="weekday" value="${day}" ${selectedDays.has(day)?'checked':''}> ${lbl}</label>`).join('')}</div>
        </div>
        <div class="form-grid three">
          <div class="sub-panel">
            <label class="check-row"><input type="checkbox" class="check-inline" name="fullEnabled" ${sched.full?.enabled!==false?'checked':''}> Backup Full</label>
            <label>Intervalo (min)<input type="number" name="fullInterval" value="${esc(sched.full?.intervalMinutes??1440)}" min="0"></label>
          </div>
          <div class="sub-panel">
            <label class="check-row"><input type="checkbox" class="check-inline" name="diffEnabled" ${sched.differential?.enabled?'checked':''}> Diferencial</label>
            <label>Intervalo (min)<input type="number" name="diffInterval" value="${esc(sched.differential?.intervalMinutes??0)}" min="0"></label>
          </div>
          <div class="sub-panel">
            <label class="check-row"><input type="checkbox" class="check-inline" name="logEnabled" ${sched.transactionLog?.enabled?'checked':''}> Log de Transação</label>
            <label>Intervalo (min)<input type="number" name="logInterval" value="${esc(sched.transactionLog?.intervalMinutes??0)}" min="0"></label>
          </div>
        </div>
      </div>

      <div class="tab-panel hidden" data-panel="avancado">
        <div class="sub-panel">
          <h3>Compressão e Criptografia</h3>
          <div class="form-grid three">
            <label class="check-row"><input type="checkbox" class="check-inline" name="compEnabled" ${comp.compressionEnabled!==false?'checked':''}> Comprimir arquivos</label>
            <label>Método<select name="compMethod">${['MZip','M7Zip'].map(v=>`<option value="${v}" ${comp.method===v?'selected':''}>${v==='MZip'?'ZIP':'7-Zip'}</option>`).join('')}</select></label>
            <label>Nível<select name="compLevel">${['Optimal','Normal','Fastest','NoCompression'].map(v=>`<option value="${v}" ${comp.level===v?'selected':''}>${v}</option>`).join('')}</select></label>
          </div>
          <div class="form-grid three">
            <label class="check-row"><input type="checkbox" class="check-inline" name="encEnabled" ${comp.encryptionEnabled?'checked':''}> Criptografar arquivo</label>
            <label>Criptografia<select name="encMethod">${['Compatible','Aes128','Aes256'].map(v=>`<option value="${v}" ${comp.encryptionMethod===v?'selected':''}>${v}</option>`).join('')}</select></label>
            <label>Senha do arquivo<input type="password" name="archivePassword" value="" placeholder="${(bkp.hasArchivePassword||comp.hasEncryptionPassword)?'Deixe em branco para manter':''}">${(bkp.hasArchivePassword||comp.hasEncryptionPassword)?'<span class="secret-hint">Senha configurada no agente</span>':''}</label>
          </div>
        </div>
        <div class="sub-panel">
          <h3>Backup de Pastas Extras</h3>
          <label class="check-row"><input type="checkbox" class="check-inline" name="fbEnabled" ${fb.enabled?'checked':''}> Incluir pastas extras no backup</label>
          <label>Pastas (uma por linha)<textarea name="fbFolders" placeholder="C:\\Dados\\Anexos">${esc((fb.folders||[]).join('\n'))}</textarea></label>
          <div class="form-grid">
            <label>Máscaras incluídas<input name="fbInclude" value="${esc((fb.includeMasks||[]).join(', '))}" placeholder="*.pdf, *.xml"></label>
            <label>Máscaras excluídas<input name="fbExclude" value="${esc((fb.excludeMasks||[]).join(', '))}" placeholder="*.tmp"></label>
          </div>
        </div>
        <div class="sub-panel">
          <h3>Scripts Pré e Pós-Backup</h3>
          <div class="form-grid">
            <label>Antes (Linha de Comando)<textarea name="beforeCmd">${esc(sBeforeCmd.text||'')}</textarea></label>
            <label>Antes (SQL)<textarea name="beforeSql">${esc(sBeforeSql.text||'')}</textarea></label>
            <label>Depois (Linha de Comando)<textarea name="afterCmd">${esc(sAfterCmd.text||'')}</textarea></label>
            <label>Depois (SQL)<textarea name="afterSql">${esc(sAfterSql.text||'')}</textarea></label>
          </div>
        </div>
      </div>

      <div id="jobEditorStatus" class="muted"></div>
      <div class="inline-actions">
        <button type="submit" id="saveJobBtn" class="primary">${isEdit?'Salvar alterações':'Criar job'}</button>
        <button type="button" id="cancelJobBtn" class="ghost">Cancelar</button>
      </div>
    </form>`;

  function renderConnTestStatus(){
    const el=$('#connTestStatus');
    if(!el)return;
    if(!lastConnTest){el.innerHTML='';return;}
    if(lastConnTest.ok){
      const ver=lastConnTest.productVersion?`SQL Server ${lastConnTest.productVersion}`:'SQL Server';
      const note=lastConnTest.note?` — ${lastConnTest.note}`:'';
      el.innerHTML=`<div class="info-banner ok">Conectado em <strong>${esc(lastConnTest.serverName||lastConnTest.server)}</strong> (${esc(ver)}, ${lastConnTest.latencyMs} ms) — ${number.format((lastConnTest.databases||[]).length)} banco(s) listado(s)${esc(note)}.</div>`;
    }else if(lastConnTest.error){
      el.innerHTML=`<div class="info-banner err">${esc(lastConnTest.error)}</div>`;
    }else{
      el.innerHTML='';
    }
  }

  function syncDatabasesTextarea(){
    const ta=$('#databasesTextarea');
    if(ta)ta.value=[...selectedDbSet].join(', ');
  }

  function renderDbPicker(){
    const host=$('#dbPickerHost');
    if(!host)return;
    if(!discoveredDbs.length){
      host.innerHTML='<div class="empty">Use "Testar conexão e listar bancos" na aba Conexão ou informe os nomes manualmente abaixo.</div>';
      return;
    }
    const q=searchText(dbFilter);
    const filtered=discoveredDbs.filter(db=>!q||searchText(db.name).includes(q));
    host.innerHTML=`<div class="db-picker">
      <div class="db-toolbar">
        <input type="search" id="dbFilterInput" value="${esc(dbFilter)}" placeholder="Filtrar bancos encontrados (${discoveredDbs.length})...">
        <div class="inline-actions">
          <button type="button" id="dbSelectNonSystem" class="ghost small">Marcar não-sistema</button>
          <button type="button" id="dbClearSelected" class="ghost small">Limpar seleção</button>
        </div>
      </div>
      <div class="db-list">
        ${filtered.map(db=>{
          const checked=selectedDbSet.has(db.name);
          const tag=db.isSystem?'Sistema':(db.state&&db.state!=='ONLINE'?db.state:'');
          return `<label class="db-item"><span class="db-item-main"><input type="checkbox" class="check-inline" data-db-name="${esc(db.name)}" ${checked?'checked':''}><span class="db-item-name" title="${esc(db.name)}">${esc(db.name)}</span></span>${tag?`<span class="db-tag">${esc(tag)}</span>`:''}</label>`;
        }).join('')}
      </div>
    </div>`;
    const filterInput=$('#dbFilterInput');
    if(filterInput){
      filterInput.oninput=()=>{
        const pos=filterInput.selectionStart;
        dbFilter=filterInput.value;
        renderDbPicker();
        const nextInput=$('#dbFilterInput');
        if(nextInput){nextInput.focus();if(pos!==null)nextInput.setSelectionRange(pos,pos);}
      };
    }
    $('#dbSelectNonSystem')?.addEventListener('click',()=>{
      discoveredDbs.filter(d=>!d.isSystem).forEach(d=>selectedDbSet.add(d.name));
      const allCb=$('#jobEditorForm [name="allNonSystemDatabases"]');
      if(allCb)allCb.checked=false;
      syncDatabasesTextarea();
      renderDbPicker();
    });
    $('#dbClearSelected')?.addEventListener('click',()=>{
      selectedDbSet.clear();
      syncDatabasesTextarea();
      renderDbPicker();
    });
    host.querySelectorAll('[data-db-name]').forEach(cb=>{
      cb.onchange=()=>{
        const name=cb.dataset.dbName;
        if(cb.checked){
          selectedDbSet.add(name);
          const allCb=$('#jobEditorForm [name="allNonSystemDatabases"]');
          if(allCb)allCb.checked=false;
        }else{
          selectedDbSet.delete(name);
        }
        syncDatabasesTextarea();
      };
    });
  }

  function syncInstanceControls(val){
    const input=$('#connServerInput');
    if(input&&input.value!==val)input.value=val;
    const sel=$('#sqlInstanceSelect');
    if(sel)sel.value=[...sel.options].some(o=>o.value===val)?val:'';
    $$('[data-pick-instance]').forEach(btn=>btn.classList.toggle('active',btn.dataset.pickInstance===val));
  }

  $('#sqlInstanceSelect')?.addEventListener('change',(e)=>{if(e.target.value)syncInstanceControls(e.target.value);});
  $$('[data-pick-instance]').forEach(btn=>{btn.onclick=()=>syncInstanceControls(btn.dataset.pickInstance);});
  $('#connServerInput')?.addEventListener('input',(e)=>syncInstanceControls(e.target.value));
  $('#jobEditorForm [name="allNonSystemDatabases"]')?.addEventListener('change',(e)=>{
    if(e.target.checked){
      selectedDbSet.clear();
      syncDatabasesTextarea();
      renderDbPicker();
    }
  });
  $('#databasesTextarea')?.addEventListener('input',(e)=>{
    selectedDbSet.clear();
    const list=normalizeDbArray(e.target.value);
    list.forEach(name=>selectedDbSet.add(name));
    if(list.length){
      const allCb=$('#jobEditorForm [name="allNonSystemDatabases"]');
      if(allCb)allCb.checked=false;
    }
    renderDbPicker();
  });

  $('#testConnBtn')?.addEventListener('click',async()=>{
    const btn=$('#testConnBtn');
    const form=$('#jobEditorForm');
    if(!btn||!form||btn.disabled)return;
    const fd=new FormData(form);
    const connTypeVal=String(fd.get('connType')||'local-sql');
    const normSrv=normalizeSqlServerInput(connTypeVal,fd.get('connServer'));
    if(normSrv)syncInstanceControls(normSrv);
    const connPayload={
      $t:connTypeVal,
      server:normSrv,
      integratedSecurity:Boolean(fd.get('integratedSecurity')),
      encrypt:Boolean(fd.get('connEncrypt')),
      trustServerCertificate:Boolean(fd.get('connTrustCert')),
      userName:String(fd.get('connUserName')||'').trim(),
    };
    const portNum=Number(fd.get('connPort'));
    if(portNum>0)connPayload.port=portNum;
    const pwd=String(fd.get('connPassword')||'');
    if(pwd){connPayload.password=pwd;}
    else if(conn.inheritSecretsFromJobId){connPayload.inheritSecretsFromJobId=Number(conn.inheritSecretsFromJobId);}

    btn.disabled=true;
    $('#connTestStatus').innerHTML='<div class="info-banner">Testando conexão no agente e consultando bancos...</div>';
    try{
      const queued=await command(`/api/v1/machines/${encodeURIComponent(machine.id)}/jobs/test-connection`,{connection:connPayload});
      const completed=await waitForCommand(queued.commandId,{signal,timeoutMs:45000});
      if(signal.aborted)return;
      lastConnTest=completed.result||null;
      if(lastConnTest?.ok&&Array.isArray(lastConnTest.databases)){
        discoveredDbs=lastConnTest.databases;
        renderDbPicker();
      }
      renderConnTestStatus();
    }catch(error){
      if(!signal.aborted){
        lastConnTest={ok:false,error:error.message,databases:[]};
        renderConnTestStatus();
      }
    }finally{
      if(!signal.aborted&&btn.isConnected)btn.disabled=false;
    }
  });

  renderConnTestStatus();
  renderDbPicker();
  renderDestList();
  $('#addDestBtn').onclick=()=>{
    const preferredType=destinationPresets.folder?'folder':(Object.keys(destinationPresets)[0]||'folder');
    dests.push(applyDestinationPreset(preferredType,dests.length));
    renderDestList();
  };
  $('#cancelJobBtn').onclick=()=>openMachine(machineId);
  $$('#jobEditorHost [data-tab]').forEach(btn=>{
    btn.onclick=()=>{
      activeTab=btn.dataset.tab;
      $$('#jobEditorHost [data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===activeTab));
      $$('#jobEditorHost [data-panel]').forEach(p=>p.classList.toggle('hidden',p.dataset.panel!==activeTab));
    };
  });

  $('#jobEditorForm').onsubmit=async(event)=>{
    event.preventDefault();
    const form=event.currentTarget;
    const fd=new FormData(form);
    const saveBtn=$('#saveJobBtn');
    const cancelBtn=$('#cancelJobBtn');
    saveBtn.disabled=true;cancelBtn.disabled=true;
    const normList=(v)=>String(v||'').split(/[\r\n,]+/).map(x=>x.trim()).filter(Boolean);
    const connType=String(fd.get('connType')||'local-sql');
    const normServer=normalizeSqlServerInput(connType,fd.get('connServer'));
    const backupDisc=connType==='mysql'?'mysql':connType.includes('postgresql')?'postgresql':'mssql';
    const nextConn={
      $t:connType,
      server:normServer,
      name:normServer,
      timeout:Number(fd.get('connTimeout'))||30,
      encrypt:Boolean(fd.get('connEncrypt')),
      trustServerCertificate:Boolean(fd.get('connTrustCert')),
      integratedSecurity:Boolean(fd.get('integratedSecurity')),
      userName:String(fd.get('connUserName')||'').trim(),
    };
    const connPort=Number(fd.get('connPort'));
    if(connPort>0&&(connType==='mysql'||connType.includes('postgresql')))nextConn.port=connPort;
    const newConnPwd=String(fd.get('connPassword')||'');
    if(newConnPwd){nextConn.password=newConnPwd;}
    else if(conn.inheritSecretsFromJobId){nextConn.inheritSecretsFromJobId=Number(conn.inheritSecretsFromJobId);}

    const parsedDbs=normList(fd.get('databases'));
    const nextBackup={
      ...(cfg.backup||{}),
      $t:backupDisc,
      allNonSystemDatabases:parsedDbs.length>0?false:Boolean(fd.get('allNonSystemDatabases')),
      databases:parsedDbs,
      excludeDatabases:normList(fd.get('excludeDatabases')),
      enableCheckSum:Boolean(fd.get('enableCheckSum')),
      verifyAfterBackup:Boolean(fd.get('verifyAfterBackup')),
      copyOnly:Boolean(fd.get('copyOnly')),
      brokenChainBehavior:String(fd.get('brokenChainBehavior')||'Warning'),
      nativeBackupCompression:String(fd.get('nativeBackupCompression')||'Default'),
      ignoreOfflineDatabases:Boolean(fd.get('ignoreOfflineDatabases')),
      dbTimeout:Math.max(0,Number(fd.get('dbTimeout'))||0),
    };
    delete nextBackup.hasArchivePassword;
    const newArchPwd=String(fd.get('archivePassword')||'');
    if(newArchPwd){
      nextBackup.archivePassword=newArchPwd;
      delete nextBackup.inheritSecretsFromJobId;
    }

    const cleanDests=dests.map((d,i)=>{
      const out={...d,ord:i};
      for(const k of ['hasPassword','hasAccessKey','hasSecretKey','hasAccountKey','hasApplicationKey','hasSshPrivateKey','sourceJobName']){delete out[k];}
      for(const sk of ['password','accessKey','secretKey','accountKey','applicationKey','sshPrivateKey']){
        if(!out[sk])delete out[sk];
      }
      return out;
    });

    const nextComp={
      compressionEnabled:Boolean(fd.get('compEnabled')),
      method:String(fd.get('compMethod')||'MZip'),
      level:String(fd.get('compLevel')||'Normal'),
      engine:comp.engine||'EInternal',
      priority:comp.priority||'Normal',
      encryptionEnabled:Boolean(fd.get('encEnabled')),
      encryptionMethod:String(fd.get('encMethod')||'Compatible'),
    };
    if(!newArchPwd&&comp.inheritSecretsFromJobId){
      nextComp.inheritSecretsFromJobId=Number(comp.inheritSecretsFromJobId);
    }

    const spec={
      version:1,
      jobType:'backup',
      name:String(fd.get('name')||'').trim(),
      localStorageMethod:String(fd.get('localStorageMethod')||'BackupAllAndSend'),
      outputFileNameFormat:String(fd.get('outputFileNameFormat')||'DateAndTime'),
      backupToSubFolders:Boolean(fd.get('backupToSubFolders')),
      publishWebLog:Boolean(fd.get('publishWebLog')),
      connection:nextConn,
      backup:nextBackup,
      destinations:cleanDests,
      schedule:{
        enabled:Boolean(fd.get('schedEnabled')),
        startAt:localInputToUtcIso(fd.get('schedStartAt')),
        runMissedBackup:Boolean(fd.get('runMissedBackup')),
        weekdays:fd.getAll('weekday'),
        full:{enabled:Boolean(fd.get('fullEnabled')),scheduleType:'Direct',intervalMinutes:Number(fd.get('fullInterval'))||0},
        differential:{enabled:Boolean(fd.get('diffEnabled')),scheduleType:'Direct',intervalMinutes:Number(fd.get('diffInterval'))||0},
        transactionLog:{enabled:Boolean(fd.get('logEnabled')),scheduleType:'Direct',intervalMinutes:Number(fd.get('logInterval'))||0},
        incremental:sched.incremental||{enabled:false,scheduleType:'Direct',intervalMinutes:0},
      },
      compression:nextComp,
      folderBackup:{
        enabled:Boolean(fd.get('fbEnabled')),
        folders:String(fd.get('fbFolders')||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean),
        includeMasks:normList(fd.get('fbInclude')),
        excludeMasks:normList(fd.get('fbExclude')),
        backupTypes:fb.backupTypes||[1,2,3,5],
      },
      scripts:[
        {phase:'before',scriptType:'CommandLine',text:String(fd.get('beforeCmd')||''),stopOnFailed:true,timeout:sBeforeCmd.timeout||'00:15:00'},
        {phase:'before',scriptType:'Sql',text:String(fd.get('beforeSql')||''),stopOnFailed:true,timeout:sBeforeSql.timeout||'00:15:00'},
        {phase:'after',scriptType:'CommandLine',text:String(fd.get('afterCmd')||''),stopOnFailed:true,timeout:sAfterCmd.timeout||'00:15:00'},
        {phase:'after',scriptType:'Sql',text:String(fd.get('afterSql')||''),stopOnFailed:true,timeout:sAfterSql.timeout||'00:15:00'},
      ],
    };

    $('#jobEditorStatus').textContent=isEdit?'Aplicando alterações no agente via --import-job...':'Criando job no agente via --import-job...';
    try{
      const queued=isEdit
        ?await command(`/api/v1/jobs/${encodeURIComponent(jobId)}`,{spec},null,'PATCH')
        :await command('/api/v1/jobs',{machineId:machine.id,spec},null,'POST');
      await waitForCommand(queued.commandId,{signal});
      toast(isEdit?'Job atualizado com sucesso.':'Job criado com sucesso.');
      await load();
      openMachine(machineId);
    }catch(error){
      if(!signal.aborted && !isAbortError(error)){
        $('#jobEditorStatus').innerHTML=`<span class="error">${esc(error.message)}</span>`;
        saveBtn.disabled=false;cancelBtn.disabled=false;
      }
    }
  };
}

function executionMachine(execution) { return state.machines.find((machine) => machine.id === execution.machineId); }
function executionClientId(execution) { return execution.clientId || executionMachine(execution)?.clientId || ''; }
function executionOrgId(execution) {
  const m = executionMachine(execution);
  if (execution.organizationId) return execution.organizationId;
  if (m?.organizationId) return m.organizationId;
  const cId = executionClientId(execution);
  return state.clients.find((c) => c.id === cId)?.organizationId || '';
}
function executionOrgName(execution) {
  const oid = executionOrgId(execution);
  return oid ? orgName(oid) : '—';
}
function executionClientName(execution) {
  const cid = executionClientId(execution);
  return cid ? clientName(cid) : '—';
}
function executionJobName(execution) { return executionMachine(execution)?.jobs.find((job) => job.id === execution.jobId)?.name || execution.jobId; }

function formatDuration(seconds, startedAt, completedAt) {
  let secs = seconds;
  if ((secs === null || secs === undefined || Number.isNaN(Number(secs))) && startedAt && completedAt) {
    const ms = Date.parse(completedAt) - Date.parse(startedAt);
    if (Number.isFinite(ms) && ms >= 0) secs = ms / 1000;
  }
  if (secs === null || secs === undefined || Number.isNaN(Number(secs))) return '—';
  const total = Math.max(0, Math.round(Number(secs)));
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

function shortExecutionSummary(execution, jobNameHint = '') {
  const raw = String(execution?.summary || '').replace(/\s+/g, ' ').trim();
  const knownJob = executionJobName(execution);
  const lookedUpName = knownJob && knownJob !== execution?.jobId ? knownJob : '';
  const nameFromSummary = raw.match(/(?:Iniciando(?:\s+o)?\s+job(?:\s+por\s+CLI)?|Job)\s+"([^"]+)"/i)?.[1] || '';
  const jobName = String(jobNameHint || lookedUpName || nameFromSummary || '').trim();

  if (execution?.status === 'failed') {
    const failedLine = raw.match(/Job\s+"[^"]+"\s+(?:foi\s+finalizado\s+com\s+erro(?:\(s\)|s)?|finalizou\s+com\s+erro(?:\(s\)|s)?|falhou[^.\n]*|finished\s+with\s+"?\d+"?\s+errors?|finished\s+with\s+errors?)\.?/i);
    if (failedLine) return failedLine[0].trim();
    return jobName ? `Job "${jobName}" foi finalizado com erro(s)` : 'Execução finalizada com erro(s)';
  }

  if (execution?.status === 'succeeded') {
    const okLine = raw.match(/Job\s+"[^"]+"\s+(?:foi\s+finalizado\s+com\s+sucesso|conclu[íi]do\s+com\s+sucesso|finished\s+successfully)\.?/i);
    if (okLine) return okLine[0].trim();
    return jobName ? `Job "${jobName}" concluído com sucesso` : 'Job concluído com sucesso';
  }

  if (execution?.status === 'cancelled') {
    return jobName ? `Job "${jobName}" cancelado` : 'Execução cancelada';
  }
  if (execution?.status === 'running') {
    return jobName ? `Executando job "${jobName}"…` : 'Executando…';
  }
  if (execution?.status === 'queued') {
    return jobName ? `Job "${jobName}" na fila` : 'Na fila';
  }

  if (!raw) return '—';
  if (raw.length <= 120) return raw;
  return `${raw.slice(0, 117)}...`;
}

function parseExecutionLogLines(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\s+(?=\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}:\d{2}\b)/g, '\n');
  return normalized.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const tsMatch = /^(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}:\d{2})\s+(.*)$/.exec(line);
    const time = tsMatch ? tsMatch[1] : '';
    const msg = tsMatch ? tsMatch[2] : line;
    let severity = 'info';
    if (/(\berror\b|\bfailed\b|\berro\b|#[A-Z]+-\d+|falha\b|exception)/i.test(msg)) {
      severity = 'error';
    } else if (/(\bretry\b|tentando novamente|\bwarning\b|\baviso\b|trying again)/i.test(msg)) {
      severity = 'warning';
    }
    return { time, msg, severity };
  });
}

async function openExecutionLog(executionId, opts = {}) {
  const execution = opts.execution || state.executions.find((item) => item.id === executionId);
  if (!execution) return;
  const signal = resetModalAbort();
  $('#modalCard').classList.add('wide');
  const mName = executionMachine(execution)?.displayName || execution.machineId;
  const jName = executionJobName(execution) || '—';
  const orgLabel = executionOrgName(execution);
  const clientLabel = executionClientName(execution);
  const backBar = typeof opts.returnTo === 'function'
    ? `<div class="modal-nav"><button type="button" id="execLogBackBtn" class="ghost small">${esc(opts.returnLabel || '← Voltar')}</button></div>`
    : '';
  $('#modalBody').innerHTML = `${backBar}<h2 id="modalTitle" tabindex="-1">Log da execução: ${esc(jName)}</h2>
    <div id="execLogHeader" class="exec-log-card">
      <div class="exec-log-grid">
        <div class="exec-log-item"><small>Organização</small><span>${esc(orgLabel)}</span></div>
        <div class="exec-log-item"><small>Cliente</small><span>${esc(clientLabel)}</span></div>
        <div class="exec-log-item"><small>Máquina</small><span>${esc(mName)}</span></div>
        <div class="exec-log-item"><small>Job</small><span>${esc(jName)}</span></div>
        <div class="exec-log-item"><small>Início</small><span>${esc(formatDate(execution.startedAt))}</span></div>
        <div class="exec-log-item"><small>Duração</small><span id="execLogDuration">${esc(formatDuration(execution.durationSeconds, execution.startedAt, execution.completedAt))}</span></div>
        <div class="exec-log-item"><small>Código de saída</small><span id="execLogExit">${esc(execution.exitCode ?? '—')}</span></div>
        <div class="exec-log-item"><small>Status</small><span>${status(execution.status)}</span></div>
      </div>
    </div>
    <div id="execLogContent" class="spaced-top"><div class="loading-box">Carregando log da execução…</div></div>`;
  if (typeof opts.returnTo === 'function') {
    const backBtn = $('#execLogBackBtn');
    if (backBtn) backBtn.onclick = opts.returnTo;
  }
  openModal();

  let lines = [];
  let sevFilter = 'all';

  function renderLogLines() {
    const host = $('#execLogContent');
    if (!host) return;
    const filtered = lines.filter((line) => sevFilter === 'all' || line.severity === sevFilter);
    const icons = { info: ['✓', 'ok'], warning: ['⚠', 'warn'], error: ['✖', 'err'] };
    const rows = filtered.map((line) => {
      const [sym, cls] = icons[line.severity] || icons.info;
      return `<div class="exec-log-line"><span class="log-icon ${cls}" aria-hidden="true">${sym}</span><span class="log-line-time">${esc(line.time || '—')}</span><div class="log-line-msg">${esc(line.msg)}</div></div>`;
    }).join('');
    host.innerHTML = `<div class="log-toolbar">
        <label>Severidade<select id="execLogSevFilter"><option value="all" ${sevFilter === 'all' ? 'selected' : ''}>Todas (${lines.length})</option><option value="error" ${sevFilter === 'error' ? 'selected' : ''}>Erros</option><option value="warning" ${sevFilter === 'warning' ? 'selected' : ''}>Avisos</option><option value="info" ${sevFilter === 'info' ? 'selected' : ''}>Info / Sucesso</option></select></label>
        <span class="muted">${number.format(filtered.length)} linha(s) exibida(s)</span>
      </div>
      <div class="exec-log-lines">${rows || '<div class="empty">Nenhuma linha de log registrada para este filtro.</div>'}</div>`;
    const sel = $('#execLogSevFilter');
    if (sel) sel.onchange = () => { sevFilter = sel.value; renderLogLines(); };
  }

  try {
    const detail = await json(`/api/v1/executions/${encodeURIComponent(executionId)}/log`, { method: 'GET', signal });
    if (signal.aborted) return;
    const durEl = $('#execLogDuration');
    if (durEl) durEl.textContent = formatDuration(detail.durationSeconds, detail.startedAt, detail.completedAt);
    const exitEl = $('#execLogExit');
    if (exitEl) exitEl.textContent = detail.exitCode ?? '—';
    lines = parseExecutionLogLines(detail.cliOutput || detail.summary || execution.summary || '');
    renderLogLines();
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return;
    const host = $('#execLogContent');
    if (host) {
      lines = parseExecutionLogLines(execution.summary || '');
      if (lines.length) {
        renderLogLines();
      } else {
        host.innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    }
  }
}

const executionColumns = [
  { key: 'organizationId', label: 'Organização', value: executionOrgName },
  { key: 'clientId', label: 'Cliente', value: executionClientName },
  { key: 'machineId', label: 'Máquina', value: (e) => executionMachine(e)?.displayName || e.machineId },
  { key: 'jobId', label: 'Job', value: executionJobName },
  { key: 'backupType', label: 'Tipo' },
  { key: 'status', label: 'Status', value: (e) => statusNames[e.status] || e.status },
  { key: 'startedAt', label: 'Início' },
  { key: 'durationSeconds', label: 'Duração', value: (e) => Number(e.durationSeconds ?? -1) },
  { key: 'summary', label: 'Resumo', value: shortExecutionSummary },
];

function renderExecutions() {
  const container = $('#commandsTable');
  const f = state.executionFilter;
  const hasFilter = Boolean(f.organizationId || f.clientId || f.status);
  const filtered = state.executions.filter((e) => {
    if (f.organizationId && executionOrgId(e) !== f.organizationId) return false;
    if (f.clientId && executionClientId(e) !== f.clientId) return false;
    if (f.status && e.status !== f.status) return false;
    return true;
  });
  const executions = filterAndSort(filtered, '', () => [''], executionColumns, state.executionOrder);
  $('#executionCount').textContent = `${number.format(executions.length)} de ${number.format(state.executions.length)} execuções`;

  const canDelete = can('executions:delete');
  const deleteControls = $('#executionDeleteControls');
  if (deleteControls) {
    if (!canDelete) {
      deleteControls.replaceChildren();
    } else if (!state.executionDeleteMode) {
      deleteControls.innerHTML = `<button type="button" id="toggleExecutionDeleteMode" class="ghost small danger-text" ${state.executions.length ? '' : 'disabled'}>Excluir execuções</button>`;
      const toggleBtn = $('#toggleExecutionDeleteMode');
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          state.executionDeleteMode = true;
          state.selectedExecutionIds.clear();
          renderExecutions();
        };
      }
    } else {
      const selectedCount = state.selectedExecutionIds.size;
      deleteControls.innerHTML = `<span id="executionSelectedCount" class="muted">${number.format(selectedCount)} selecionada(s)</span>
        <button type="button" id="confirmExecutionDelete" class="danger small" ${selectedCount ? '' : 'disabled'}>Confirmar exclusão</button>
        <button type="button" id="cancelExecutionDelete" class="ghost small">Cancelar</button>`;
      const cancelBtn = $('#cancelExecutionDelete');
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          state.executionDeleteMode = false;
          state.selectedExecutionIds.clear();
          renderExecutions();
        };
      }
      const confirmBtn = $('#confirmExecutionDelete');
      if (confirmBtn) {
        confirmBtn.onclick = () => {
          const ids = [...state.selectedExecutionIds];
          if (!ids.length) return;
          confirmAction(
            'Excluir logs de execuções remotas',
            `Deseja excluir ${ids.length} execução(ões) remota(s) selecionada(s)? Os registros serão removidos da tela de Execuções, da Visão geral e da lista de execuções remotas em Máquinas. O histórico nativo local do SQLBackupAndFTP não é alterado.`,
            'Excluir selecionadas',
            async () => {
              const res = await json('/api/v1/executions/delete', {
                method: 'POST',
                body: JSON.stringify({ executionIds: ids }),
              });
              state.executionDeleteMode = false;
              state.selectedExecutionIds.clear();
              toast(`${number.format(res.deletedCount ?? ids.length)} execução(ões) remota(s) excluída(s).`);
            },
            async () => {
              await Promise.all([load(), loadCommands()]);
            },
          );
        };
      }
    }
  }

  const selectionMode = canDelete && state.executionDeleteMode;
  const rows = executions.map((e) => {
    const shortSum = shortExecutionSummary(e);
    const checked = state.selectedExecutionIds.has(e.id) ? 'checked' : '';
    const checkCol = selectionMode
      ? `<td class="checkbox-cell"><input type="checkbox" class="exec-select-cb" data-select-execution="${esc(e.id)}" aria-label="Selecionar execução ${esc(executionJobName(e) || e.id)}" ${checked}></td>`
      : '';
    return `<tr data-row-key="${esc(e.id)}" data-row-sig="${esc([e.status, e.exitCode, e.summary].join('|'))}">
      ${checkCol}
      <td>${esc(executionOrgName(e))}</td>
      <td>${esc(executionClientName(e))}</td>
      <td>${esc(executionMachine(e)?.displayName || e.machineId)}</td>
      <td>${esc(executionJobName(e) || '—')}</td>
      <td>${esc(e.backupType || '—')}</td>
      <td>${status(e.status)}</td>
      <td>${esc(formatDate(e.startedAt))}</td>
      <td>${esc(formatDuration(e.durationSeconds, e.startedAt, e.completedAt))}</td>
      <td class="summary-ellipsis" title="${esc(shortSum)}">${esc(shortSum)}</td>
      <td><button type="button" class="small ghost" data-view-execution-log="${esc(e.id)}">Ver log</button></td>
    </tr>`;
  });
  const headers = selectionMode
    ? [{ selectAllId: 'selectAllExecutions', label: 'Selecionar todas as execuções visíveis' }, ...executionColumns, 'Ações']
    : [...executionColumns, 'Ações'];
  const loadMore = state.executionsPageInfo?.hasNextPage
    ? '<div class="table-actions"><button type="button" id="loadMoreExecutions" class="ghost small">Carregar mais</button></div>'
    : '';
  container.innerHTML = table(headers, rows, { sort: state.executionOrder, empty: hasFilter ? 'Nenhuma execução corresponde aos filtros.' : 'Nenhuma execução registrada.' }) + loadMore;
  bindSort(container, state.executionOrder, renderExecutions);
  flashChangedRows(container, 'executions');
  bindRowAction(container, 'view-execution-log', executions, (e) => { void openExecutionLog(e.id); });

  if (selectionMode) {
    const syncSelectionUi = () => {
      const countEl = $('#executionSelectedCount');
      const confirmBtn = $('#confirmExecutionDelete');
      const selectAll = $('#selectAllExecutions');
      if (countEl) countEl.textContent = `${number.format(state.selectedExecutionIds.size)} selecionada(s)`;
      if (confirmBtn) confirmBtn.disabled = state.selectedExecutionIds.size === 0;
      if (selectAll) {
        selectAll.checked = executions.length > 0 && executions.every((e) => state.selectedExecutionIds.has(e.id));
      }
    };
    const selectAll = $('#selectAllExecutions');
    if (selectAll) {
      syncSelectionUi();
      selectAll.onchange = () => {
        for (const e of executions) {
          if (selectAll.checked) state.selectedExecutionIds.add(e.id);
          else state.selectedExecutionIds.delete(e.id);
        }
        container.querySelectorAll('.exec-select-cb').forEach((cb) => {
          cb.checked = selectAll.checked;
        });
        syncSelectionUi();
      };
    }
    container.querySelectorAll('.exec-select-cb').forEach((cb) => {
      cb.onchange = () => {
        const execId = cb.getAttribute('data-select-execution');
        if (!execId) return;
        if (cb.checked) state.selectedExecutionIds.add(execId);
        else state.selectedExecutionIds.delete(execId);
        syncSelectionUi();
      };
    });
  }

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
    const query = `query ExecutionHistory($organizationId:ID,$clientId:ID,$status:String,$after:String){
      executions(organizationId:$organizationId,clientId:$clientId,status:$status,first:100,after:$after){
        edges{node{id jobId machineId clientId organizationId commandId backupType status startedAt completedAt durationSeconds exitCode errorCategory summary}}
        pageInfo{hasNextPage endCursor}
      }
    }`;
    const after = append ? (state.executionsPageInfo?.endCursor || null) : null;
    const variables = {
      organizationId: state.executionFilter.organizationId || null,
      clientId: state.executionFilter.clientId || null,
      status: state.executionFilter.status || null,
      after,
    };
    const data = await gql(query, variables, { signal: req.signal });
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
    if (isAbortError(error, req.signal) || !req.isCurrent()) return true;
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

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let modalCloseTimer;

function isModalClosing() {
  return modalCloseTimer !== undefined;
}

function finishModalClose() {
  clearTimeout(modalCloseTimer);
  modalCloseTimer = undefined;
  const modal = $('#modal');
  modal.classList.remove('closing');
  modal.classList.add('hidden');
  $('#modalCard').classList.remove('wide');
  $('#modalBody').replaceChildren();
}

let modalPointerDownOnBackdrop = false;
let lastModalBackdropClickAt = 0;

function openModal(focusTarget = null) {
  modalPointerDownOnBackdrop = false;
  lastModalBackdropClickAt = 0;
  const modal = $('#modal');
  if (isModalClosing()) {
    // Reopened during the exit animation: keep the new content and cancel the deferred cleanup.
    clearTimeout(modalCloseTimer);
    modalCloseTimer = undefined;
    modal.classList.remove('closing');
  }
  if (modal.classList.contains('hidden')) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalFreshOpen = true;
  }
  modal.classList.remove('hidden');
  $('#app').inert = true;
  $('#modalClose').disabled = false;
  const target = focusTarget || $('#modalTitle') || $('#modalClose');
  target?.focus();
}

function closeModal() {
  modalPointerDownOnBackdrop = false;
  lastModalBackdropClickAt = 0;
  if (modalAbort) { try { modalAbort.abort(); } catch {} modalAbort = null; }
  const modal = $('#modal');
  if (modal.classList.contains('hidden') || isModalClosing()) return;
  if (reducedMotion.matches) {
    finishModalClose();
  } else {
    modal.classList.add('closing');
    modalCloseTimer = setTimeout(finishModalClose, 140);
  }
  $('#modalClose').disabled = false;
  $('#app').inert = false;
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
    setBusy(submit, true);
    const cancel = $('#dynamicCancel');
    cancel.disabled = true;
    $('#modalClose').disabled = true;
    try {
      const close = await onSubmit(new FormData(form));
      if (close !== false) closeModal();
      if (typeof refresh === 'function') await refresh();
    } catch (error) {
      if (!isAbortError(error)) toast(error.message, 6000, { error: true });
    } finally {
      if (submit.isConnected) { submit.disabled = false; setBusy(submit, false); }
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
    if (isAbortError(error, req.signal) || !req.isCurrent()) return true;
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
    if (isAbortError(error, req.signal) || !req.isCurrent()) return true;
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
      if (!isAbortError(error)) console.warn('Falha ao atualizar o painel em tempo real', error.message);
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
          if (message.payload.event_type.startsWith('command.')) window.dispatchEvent(new CustomEvent('ar:command-event', { detail: message.payload?.payload || {} }));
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
    delete document.documentElement.dataset.session;
    $('#login').classList.remove('hidden');
    $('#app').classList.add('hidden');
    $('#loginError').textContent = error.message || 'Não foi possível verificar a sessão.';
    return;
  }
  if (!s) {
    rememberSession(false);
    $('#login').classList.remove('hidden');
    $('#app').classList.add('hidden');
    return;
  }

  state.me = s;
  $('#loginError').textContent = '';
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  rememberSession(true);
  renderAccountBadge();
  void loadAccount().catch(() => {});

  const initialHash = location.hash.slice(1) || readStorage(VIEW_KEY) || '';
  const initialView = VALID_VIEWS.has(initialHash) ? initialHash : 'dashboard';
  const mainEl = $('#main');
  mainEl.setAttribute('aria-busy', 'true');
  const snapshot = readSnapshot(s.user?.id);
  if (snapshot) {
    // Paint the last known panel at once; /me and load() below replace it with fresh data.
    Object.assign(state, {
      principal: snapshot.principal,
      summary: snapshot.summary,
      organizations: snapshot.organizations || [],
      clients: snapshot.clients || [],
      machines: snapshot.machines || [],
    });
    try {
      applyPermissions();
      render();
      populateSelectors();
      void view(initialView, { updateHash: false });
    } catch {}
  } else {
    $('#summary').innerHTML = '<div class="empty">Carregando painel…</div>';
  }

  try {
    const meData = await json('/api/v1/me', { method: 'GET' });
    state.principal = meData?.principal || null;
  } catch (error) {
    if (error.status === 403 && error.body?.code === 'FORBIDDEN_SCOPE') {
      // Signed in but not linked to a company: only the Account Center works.
      writeStorage(SNAPSHOT_KEY, null);
      Object.assign(state, { principal: null, summary: null, organizations: [], clients: [], machines: [] });
      ['#organizationsTable', '#clientsTable', '#machinesTable', '#commandsTable'].forEach((id) => $(id).replaceChildren());
      applyPermissions();
      showNoAccessState();
      mainEl.removeAttribute('aria-busy');
      return;
    }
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

  try {
    await load();
    await view(initialView, { updateHash: false });
  } catch (error) {
    if (!isAbortError(error)) toast(error.message, 6000, { error: true });
  } finally {
    mainEl.removeAttribute('aria-busy');
  }
}

$('#loginForm').addEventListener('submit', login);
$('#signupForm').addEventListener('submit', signup);
$$('[data-auth-mode]').forEach((button) => { button.onclick = () => setAuthMode(button.dataset.authMode); });
$$('#signupForm input[name="signupType"]').forEach((radio) => { radio.onchange = syncSignupType; });
$('#accountButton').onclick = () => { void openAccountCenter(); };
$('#newCompany').onclick = () => openCompanyForm(null);
$('#companyFilter').addEventListener('input', debounce(renderCompanies, 180));
$('#companyState').onchange = renderCompanies;
$('#newUser').onclick = () => openUserForm(null);
$('#userFilter').addEventListener('input', debounce(renderUsers, 180));
$('#userCompanyFilter').onchange = renderUsers;
$('#logout').onclick = logout;

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const button = $('#themeToggle');
  const label = dark ? 'Mudar para modo claro' : 'Mudar para modo escuro';
  button.setAttribute('aria-pressed', String(dark));
  button.setAttribute('aria-label', label);
  button.title = label;
}

// Light is the default; the last choice made in this browser is kept.
setTheme(readStorage(THEME_KEY) === 'dark');

$('#themeToggle').onclick = () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  writeStorage(THEME_KEY, dark ? 'dark' : 'light');
  document.documentElement.classList.add('theme-animate');
  if (document.startViewTransition && !reducedMotion.matches) document.startViewTransition(() => setTheme(dark));
  else setTheme(dark);
};

$('#refresh').onclick = async () => {
  const button = $('#refresh');
  if (button.disabled) return;
  button.disabled = true;
  setBusy(button, true);
  try {
    const loaded = await load();
    if (!loaded) return;
    const viewOk = await view(state.view);
    if (viewOk !== false) toast('Painel atualizado.');
  } catch (error) {
    if (!isAbortError(error)) toast(error.message, 6000, { error: true });
  } finally {
    button.disabled = false;
    setBusy(button, false);
  }
};

$('#modalClose').onclick = closeModal;
let modalFreshOpen = false;
new MutationObserver(() => {
  const body = $('#modalBody');
  if (modalFreshOpen) { modalFreshOpen = false; return; }
  if ($('#modal').classList.contains('hidden') || isModalClosing() || !body.childElementCount || reducedMotion.matches) return;
  body.classList.remove('swap');
  void body.offsetWidth;
  body.classList.add('swap');
}).observe($('#modalBody'), { childList: true });
const modalBackdrop = $('#modal');
modalBackdrop.addEventListener('pointerdown', (event) => {
  modalPointerDownOnBackdrop = (event.target === modalBackdrop);
  if (!modalPointerDownOnBackdrop) lastModalBackdropClickAt = 0;
});
modalBackdrop.onclick = (event) => {
  const startedOnBackdrop = modalPointerDownOnBackdrop;
  modalPointerDownOnBackdrop = false;
  if (!startedOnBackdrop || event.target !== modalBackdrop || $('#modalClose').disabled) return;
  const now = Date.now();
  if (now - lastModalBackdropClickAt <= 450) {
    lastModalBackdropClickAt = 0;
    $('#modalClose').click();
  } else {
    lastModalBackdropClickAt = now;
  }
};

document.addEventListener('keydown', (event) => {
  const modal = $('#modal');
  if (modal.classList.contains('hidden') || isModalClosing()) return;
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
$('#executionOrgFilter').onchange = () => {
  state.executionFilter.organizationId = $('#executionOrgFilter').value;
  updateExecutionClients();
  state.executionFilter.clientId = $('#executionClientFilter').value;
  renderExecutions();
  void loadCommands();
};
$('#executionClientFilter').onchange = () => {
  state.executionFilter.clientId = $('#executionClientFilter').value;
  renderExecutions();
  void loadCommands();
};
$('#executionStatusFilter').onchange = () => {
  state.executionFilter.status = $('#executionStatusFilter').value;
  renderExecutions();
  void loadCommands();
};
$$('[data-new-organization]').forEach((button) => { button.onclick = openNewOrganization; });
$('#newClient').onclick = openNewClient;
$('#newWebhook').onclick = openNewWebhook;
$('#newApiKey').onclick = openNewApiKey;
$$('.nav,[data-open-view]').forEach((button) => { button.onclick = () => view(button.dataset.view || button.dataset.openView); });

void loadVersion();
void loadAuthOptions();
boot().catch((error) => toast(error.message, 6000, { error: true }));

// The service worker precaches the shell so repeat visits start instantly (HTTPS or localhost only).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('/sw.js?v=central-web-18').catch(() => {});
  // After a deploy the new worker takes over; reload once, unless a dialog is open, to show the new version.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && $('#modal').classList.contains('hidden')) location.reload();
  });
}
