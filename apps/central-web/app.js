const $=(q)=>document.querySelector(q);
const $$=(q)=>[...document.querySelectorAll(q)];
const state={me:null,summary:null,organizations:[],clients:[],machines:[],socket:null,view:'dashboard',enrollmentToken:''};
const statusNames={online:'Online',offline:'Offline',active:'Ativo',succeeded:'Concluído',failed:'Falhou',running:'Executando',queued:'Em fila',dispatched:'Enviado',accepted:'Aceito',cancelled:'Cancelado',expired:'Expirado',revoked:'Revogado',dead_letter:'Falha definitiva'};
const number=new Intl.NumberFormat('pt-BR');
const esc=(v)=>String(v??'').replace(/[&<>'"]/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const toast=(message,ms=3500)=>{const el=$('#toast');el.textContent=message;el.classList.remove('hidden');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.add('hidden'),ms);};

async function json(url,options={}){
  const headers={accept:'application/json',...(options.headers||{})};
  if(options.body!==undefined&&!headers['content-type'])headers['content-type']='application/json';
  const response=await fetch(url,{...options,headers,credentials:'same-origin'});
  const text=await response.text();let body=null;
  try{body=text?JSON.parse(text):null;}catch{body=text;}
  if(!response.ok){const detail=body?.detail||body?.message||body?.title||text||`HTTP ${response.status}`;const error=new Error(detail);error.status=response.status;error.body=body;throw error;}
  return body;
}
async function gql(query,variables={}){
  const result=await json('/graphql',{method:'POST',body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(20000)});
  if(result.errors?.length){
    console.error('Falha no GraphQL da Central',result.errors.map(({message,path})=>({message,path})));
    const message=result.errors[0].message;
    throw new Error(message==='Unexpected error.'?'Não foi possível consultar os dados da Central.':message);
  }
  return result.data;
}
async function session(){try{const x=await json('/api/auth/get-session',{method:'GET'});return x?.user?x:null}catch{return null;}}
function status(v){return `<span class="status ${esc(v)}">${esc(statusNames[v]||v||'Indisponível')}</span>`;}
function table(headers,rows,{empty='Nenhum registro.',compact=false}={}){
  if(!rows.length)return `<div class="empty">${esc(empty)}</div>`;
  const columns=headers.map((header)=>`<th scope="col">${esc(header)}</th>`).join('');
  return `<div class="table-wrap"><table class="${compact?'compact':''}"><thead><tr>${columns}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function formatDate(value){if(!value)return '-';try{return new Date(value).toLocaleString('pt-BR');}catch{return String(value);}}

async function login(event){event.preventDefault();$('#loginError').textContent='';try{await json('/api/auth/sign-in/email',{method:'POST',body:JSON.stringify({email:$('#email').value,password:$('#password').value})});await boot();}catch(error){$('#loginError').textContent=error.message;}}
async function logout(){try{await json('/api/auth/sign-out',{method:'POST',body:'{}'});}catch{}location.reload();}
async function view(name){
  state.view=name;
  $$('.view').forEach((section)=>section.classList.toggle('hidden',section.id!==name+'View'));
  $$('.nav').forEach((button)=>{
    const current=button.dataset.view===name;
    button.classList.toggle('active',current);
    if(current)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
  const map={dashboard:['Visão geral','Estado da frota e falhas de backup.'],clients:['Clientes','Organizações atendidas e máquinas vinculadas.'],machines:['Máquinas','Consulte o inventário e os jobs de cada agente.'],commands:['Execuções','Acompanhe resultados de backup e comandos remotos.'],enrollment:['Matrículas','Vincule um AutoRunner ao cliente correto.'],webhooks:['Integrações','Gerencie webhooks e chaves de API.']};
  $('#title').textContent=map[name]?.[0]||name;$('#subtitle').textContent=map[name]?.[1]||'';
  if(name==='commands')await loadCommands();
  if(name==='webhooks')await loadIntegrations();
}

async function load(){
  const clientFields=`{
    edges{node{id organizationId code name status machinesTotal jobsTotal agentsOnline}}
    pageInfo{hasNextPage endCursor}
  }`;
  const query=`query Dashboard{
    fleetSummary{organizations clients machines agentsOnline agentsOffline jobs failures24h pendingCommands}
    organizations{id name slug status createdAt}
    clients(first:100)${clientFields}
    machines(first:150){edges{node{id clientId displayName hostname osName osVersion architecture agent{id status version channel capabilities lastSeenAt} sqlBackup{present appVersion cliVersion installPath serviceStatus} jobs{id name isScheduled scheduleState lastNativeRunAt source confidence} lastExecution{id status startedAt summary exitCode}}}}
  }`;
  const data=await gql(query);
  const clients=data.clients.edges.map(({node})=>node);
  let pageInfo=data.clients.pageInfo;
  while(pageInfo.hasNextPage){
    const next=await gql(`query DashboardClients($after:String!){clients(first:100,after:$after)${clientFields}}`,{after:pageInfo.endCursor});
    clients.push(...next.clients.edges.map(({node})=>node));
    pageInfo=next.clients.pageInfo;
  }
  state.summary=data.fleetSummary;
  state.organizations=data.organizations||[];
  state.clients=clients;
  state.machines=data.machines.edges.map(({node})=>node);
  render();
  populateSelectors();
}
function render(){
  const s=state.summary||{};
  $('#summary').innerHTML=[
    ['Agentes online',s.agentsOnline,(s.agentsOnline??0)>0?'online':''],
    ['Falhas nas últimas 24 h',s.failures24h,(s.failures24h??0)>0?'alert':''],
    ['Máquinas',s.machines,''],
    ['Comandos pendentes',s.pendingCommands,''],
    ['Agentes offline',s.agentsOffline,''],
    ['Jobs',s.jobs,''],
    ['Clientes',s.clients,''],
    ['Organizações',s.organizations,''],
  ].map(([name,value,tone])=>`<div class="panel metric ${tone}"><small>${esc(name)}</small><b>${number.format(value??0)}</b></div>`).join('');
  renderClients();renderMachines();
  const rows=state.machines.slice(0,10).map((m)=>`<tr class="clickable" data-machine="${m.id}"><td>${esc(m.displayName)}</td><td>${esc(m.hostname)}</td><td>${status(m.agent?.status||'offline')}</td><td>${m.sqlBackup?.present?'Sim':'Não'}</td><td>${m.jobs.length}</td></tr>`);
  $('#dashboardMachines').innerHTML=table(['Máquina','Host','Agente','SQLBackup','Jobs'],rows,{compact:true,empty:'Nenhuma máquina cadastrada. Use Matricular máquina para começar.'});
  const failures=state.machines.filter((m)=>m.lastExecution?.status==='failed').map((m)=>`<tr class="clickable" data-machine="${m.id}"><td>${esc(m.displayName)}</td><td>${status('failed')}</td><td>${esc(m.lastExecution?.summary||'Sem resumo')}</td></tr>`);
  $('#failures').innerHTML=table(['Máquina','Status','Resumo'],failures.slice(0,20),{compact:true,empty:'Nenhuma falha na última execução das máquinas listadas.'});bindMachineRows();
}
function orgName(id){return state.organizations.find((x)=>x.id===id)?.name||id;}
function clientName(id){return state.clients.find((x)=>x.id===id)?.name||id;}
function renderClients(){const rows=state.clients.map((c)=>`<tr><td>${esc(orgName(c.organizationId))}</td><td>${esc(c.code||'')}</td><td>${esc(c.name)}</td><td>${status(c.status)}</td><td>${c.machinesTotal}</td><td>${c.agentsOnline}</td><td>${c.jobsTotal}</td><td><button class="small ghost copy" data-copy="${c.id}">ID</button></td></tr>`);$('#clientsTable').innerHTML=table(['Organização','Código','Cliente','Status','Máquinas','Online','Jobs',''],rows);$$('.copy').forEach((b)=>b.onclick=()=>navigator.clipboard.writeText(b.dataset.copy).then(()=>toast('ID copiado.')));}
function renderMachines(){
  const filter=$('#machineFilter').value.trim().toLocaleLowerCase('pt-BR');
  const machines=state.machines.filter((machine)=>[machine.displayName,machine.hostname,clientName(machine.clientId)]
    .some((value)=>String(value??'').toLocaleLowerCase('pt-BR').includes(filter)));
  const rows=machines.map((m)=>`<tr class="clickable" data-machine="${esc(m.id)}"><td>${esc(clientName(m.clientId))}</td><td>${esc(m.displayName)}</td><td>${esc(m.hostname||'')}</td><td>${status(m.agent?.status||'offline')}</td><td>${esc(m.agent?.version||'')}</td><td>${m.sqlBackup?.present?esc(m.sqlBackup.appVersion||'Detectado'):'Não detectado'}</td><td>${m.jobs.length}</td><td>${m.lastExecution?status(m.lastExecution.status):'-'}</td></tr>`);
  $('#machinesTable').innerHTML=table(['Cliente','Máquina','Host','Agente','Versão','SQLBackup','Jobs','Último backup'],rows,{empty:filter?'Nenhuma máquina corresponde ao filtro.':'Nenhuma máquina cadastrada.'});
  bindMachineRows($('#machinesTable'));
}
function bindMachineRows(container=document){
  container.querySelectorAll('[data-machine]').forEach((row)=>{
    row.tabIndex=0;
    row.onclick=()=>openMachine(row.dataset.machine);
    row.onkeydown=(event)=>{if(event.key==='Enter'){event.preventDefault();row.click();}};
  });
}
function populateSelectors(){
  const orgOptions=state.organizations.map((o)=>`<option value="${o.id}">${esc(o.name)}</option>`).join('');
  $('#enrollOrg').innerHTML=orgOptions;$('#integrationOrg').innerHTML=orgOptions;
  updateEnrollmentClients();
}
function updateEnrollmentClients(){const org=$('#enrollOrg').value;$('#enrollClient').innerHTML=state.clients.filter((c)=>!org||c.organizationId===org).map((c)=>`<option value="${c.id}">${esc(c.name)}${c.code?` (${esc(c.code)})`:''}</option>`).join('');}

async function openMachine(id){
  const m=state.machines.find((x)=>x.id===id);if(!m)return;
  $('#modalBody').innerHTML=`<h2>${esc(m.displayName)}</h2><p class="muted">${esc(m.hostname||'')} · Agent ${esc(m.agent?.version||'não conectado')} · ${esc(m.osName||'Windows')} ${esc(m.osVersion||'')}</p><div class="cards"><div class="panel metric"><small>Agente</small><b class="metric-small">${status(m.agent?.status||'offline')}</b></div><div class="panel metric"><small>SQLBackupAndFTP</small><b class="metric-small">${m.sqlBackup?.present?esc(m.sqlBackup.appVersion||'Detectado'):'Ausente'}</b></div></div><div class="panel-title"><h3>Jobs</h3><button id="refreshMachine" class="ghost small" ${m.agent?'':'disabled'}>Atualizar inventário</button></div><div class="job-list">${m.jobs.map((j)=>`<div class="job"><div><strong>${esc(j.name)}</strong><div class="muted">${j.isScheduled?'Agendado':'Manual/indeterminado'} · ${esc(j.source||'')}</div></div><div><select id="type-${j.id}"><option>Default</option><option>Full</option><option>FullCopy</option><option>Diff</option><option>TranLog</option><option>TranLogCopy</option></select><button class="primary small run-job" data-job="${j.id}" ${m.agent?.status==='online'?'':'disabled'}>Executar</button></div></div>`).join('')||'<div class="empty">Nenhum job inventariado.</div>'}</div>`;
  $('#modal').classList.remove('hidden');$$('.run-job').forEach((b)=>b.onclick=()=>runJob(b.dataset.job,$(`#type-${b.dataset.job}`).value));if($('#refreshMachine'))$('#refreshMachine').onclick=()=>command(`/api/v1/agents/${m.agent.id}/inventory-refresh`,{}).then(()=>toast('Atualização de inventário enfileirada.')).catch((e)=>toast(e.message,6000));
}
async function command(url,payload){return json(url,{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(payload)});}
async function runJob(id,backupType){try{const r=await command(`/api/v1/jobs/${id}/executions`,{backupType});toast(`Comando ${r.commandId} enfileirado.`);$('#modal').classList.add('hidden');}catch(e){toast(e.message,6000);}}
async function loadCommands(){try{const data=await gql(`query{executions(first:100){edges{node{id jobId machineId commandId source backupType status startedAt completedAt exitCode summary}}}}`);const rows=data.executions.edges.map(({node:e})=>`<tr><td>${esc(e.commandId||'-')}</td><td>${esc(e.backupType||'')}</td><td>${status(e.status)}</td><td>${esc(formatDate(e.startedAt))}</td><td>${esc(e.exitCode??'')}</td><td>${esc(e.summary||'')}</td></tr>`);$('#commandsTable').innerHTML=table(['Command','Tipo','Status','Início','Exit','Resumo'],rows);}catch(e){$('#commandsTable').innerHTML=`<div class="error">${esc(e.message)}</div>`;}}

async function enrollment(event){
  event.preventDefault();
  const button=event.currentTarget.querySelector('button');
  button.disabled=true;
  $('#copyEnrollment').classList.add('hidden');
  state.enrollmentToken='';
  try{
    const result=await json('/api/v1/agents/enrollments',{method:'POST',body:JSON.stringify({organizationId:$('#enrollOrg').value,clientId:$('#enrollClient').value,label:$('#enrollLabel').value,ttlSeconds:1800})});
    state.enrollmentToken=result.token;
    $('#enrollResult').textContent=`${result.token}\n\nExpira em ${formatDate(result.expires_at||result.expiresAt)}`;
    $('#copyEnrollment').classList.remove('hidden');
    toast('Token de matrícula criado.');
  }catch(error){
    $('#enrollResult').textContent='Nenhum token disponível.';
    toast(error.message,6000);
  }finally{button.disabled=false;}
}

function formModal(title,html,onSubmit){
  $('#modalBody').innerHTML=`<h2>${esc(title)}</h2><form id="dynamicForm">${html}<div class="inline-actions"><button type="submit" class="primary">Salvar</button><button type="button" id="dynamicCancel" class="ghost">Cancelar</button></div></form>`;$('#modal').classList.remove('hidden');$('#dynamicCancel').onclick=()=>$('#modal').classList.add('hidden');
  $('#dynamicForm').onsubmit=async(event)=>{
    event.preventDefault();
    const form=event.currentTarget;
    const submit=form.querySelector('[type="submit"]');
    if(submit.disabled)return;
    submit.disabled=true;
    try{
      const close=await onSubmit(new FormData(form));
      if(close!==false)$('#modal').classList.add('hidden');
      await load();
    }catch(error){toast(error.message,6000);}
    finally{submit.disabled=false;}
  };
}
function openNewOrganization(){formModal('Nova organização',`<label>Nome<input name="name" minlength="2" maxlength="200" required></label>`,async(fd)=>{await json('/api/v1/organizations',{method:'POST',body:JSON.stringify({name:fd.get('name')})});toast('Organização criada.');});}
function openNewClient(){if(!state.organizations.length){toast('Crie uma organização primeiro.');return;}const options=state.organizations.map((o)=>`<option value="${o.id}">${esc(o.name)}</option>`).join('');formModal('Novo cliente',`<label>Organização<select name="organizationId" required>${options}</select></label><label>Código<input name="code" maxlength="100"></label><label>Nome<input name="name" minlength="2" maxlength="200" required></label>`,async(fd)=>{await json('/api/v1/clients',{method:'POST',body:JSON.stringify({organizationId:fd.get('organizationId'),code:fd.get('code')||null,name:fd.get('name')})});toast('Cliente criado.');});}
function openNewWebhook(){if(!state.organizations.length)return;const options=state.organizations.map((o)=>`<option value="${o.id}">${esc(o.name)}</option>`).join('');formModal('Novo webhook',`<label>Organização<select name="organizationId" required>${options}</select></label><label>Nome<input name="name" maxlength="100" required></label><label>URL HTTPS<input name="url" type="url" placeholder="https://sistema.exemplo/webhooks/autorunner" required></label><label>Eventos (separados por vírgula)<input name="events" placeholder="execution.completed,agent.offline"></label>`,async(fd)=>{const eventTypes=String(fd.get('events')||'').split(',').map((x)=>x.trim()).filter(Boolean);const result=await json('/api/v1/webhooks',{method:'POST',body:JSON.stringify({organizationId:fd.get('organizationId'),name:fd.get('name'),url:fd.get('url'),eventTypes})});$('#modalBody').innerHTML=`<h2>Webhook criado</h2><p class="danger-text"><strong>Guarde o segredo HMAC agora.</strong> Ele não será exibido novamente.</p><div class="secret-box">${esc(result.secret)}</div><div class="inline-actions spaced-top"><button id="copySecret" class="primary">Copiar</button><button id="closeSecret" class="ghost">Fechar</button></div>`;$('#copySecret').onclick=()=>navigator.clipboard.writeText(result.secret).then(()=>toast('Segredo copiado.'));$('#closeSecret').onclick=()=>$('#modal').classList.add('hidden');toast('Webhook criado.');await loadIntegrations();return false;});}
function openNewApiKey(){if(!state.organizations.length)return;const org=$('#integrationOrg').value||state.organizations[0].id;formModal('Nova API Key',`<input type="hidden" name="organizationId" value="${esc(org)}"><label>Nome<input name="name" value="AlphaExpress" maxlength="100" required></label><label>Finalidade<input name="purpose" value="integracao" maxlength="100"></label><label><span><input name="execute" type="checkbox" checked class="check-inline"> Permitir executar jobs remotamente</span></label>`,async(fd)=>{const permissions={clients:['read'],machines:['read'],jobs:['read'],executions:['read']};if(fd.get('execute'))permissions.jobs.push('execute');const result=await json('/api/v1/integrations/api-keys',{method:'POST',body:JSON.stringify({organizationId:fd.get('organizationId'),name:fd.get('name'),purpose:fd.get('purpose'),permissions})});$('#modalBody').innerHTML=`<h2>API Key criada</h2><p class="danger-text"><strong>Copie agora.</strong> O segredo não será exibido novamente.</p><div class="secret-box">${esc(result.key)}</div><div class="inline-actions spaced-top"><button id="copySecret" class="primary">Copiar</button><button id="closeSecret" class="ghost">Fechar</button></div>`;$('#copySecret').onclick=()=>navigator.clipboard.writeText(result.key).then(()=>toast('API Key copiada.'));$('#closeSecret').onclick=()=>$('#modal').classList.add('hidden');await loadIntegrations();return false;});}

async function loadIntegrations(){
  try{
    const wh=await json('/api/v1/webhooks');
    $('#webhooksTable').innerHTML=table(['Nome','URL','Eventos','Status',''],(wh.items||[]).map((w)=>`<tr><td>${esc(w.name)}</td><td>${esc(w.url)}</td><td>${esc((w.event_types||[]).join(', ')||'todos')}</td><td>${status(w.enabled?'online':'offline')}</td><td><button class="small ghost delete-webhook" data-id="${w.id}">Remover</button></td></tr>`));
    $$('.delete-webhook').forEach((b)=>b.onclick=async()=>{if(!confirm('Remover este webhook?'))return;try{await json(`/api/v1/webhooks/${b.dataset.id}`,{method:'DELETE'});await loadIntegrations();}catch(e){toast(e.message,6000);}});
    const org=$('#integrationOrg').value||state.organizations[0]?.id;if(!org){$('#apiKeysTable').innerHTML='<div class="empty">Nenhuma organização.</div>';return;}
    const keys=await json(`/api/v1/integrations/api-keys?organizationId=${encodeURIComponent(org)}`);
    $('#apiKeysTable').innerHTML=table(['Nome','Prefixo','Criada','Último uso',''],(keys.items||[]).map((k)=>`<tr><td>${esc(k.name||'Integração')}</td><td>${esc(k.prefix||k.start||'ar_')}</td><td>${esc(formatDate(k.createdAt))}</td><td>${esc(formatDate(k.lastRequest))}</td><td><button class="small ghost delete-key" data-id="${k.id}">Revogar</button></td></tr>`));
    $$('.delete-key').forEach((b)=>b.onclick=async()=>{if(!confirm('Revogar permanentemente esta API Key?'))return;try{await json(`/api/v1/integrations/api-keys/${b.dataset.id}?organizationId=${encodeURIComponent(org)}`,{method:'DELETE'});await loadIntegrations();}catch(e){toast(e.message,6000);}});
  }catch(error){$('#webhooksTable').innerHTML=`<div class="error">${esc(error.message)}</div>`;$('#apiKeysTable').innerHTML=`<div class="error">${esc(error.message)}</div>`;}
}

let reconnectDelay=3000;
let hasConnected=false;
let realtimeRefreshTimer;
let realtimeRefreshPending=false;
function refreshAfterRealtimeEvent(){
  realtimeRefreshPending=true;
  if(realtimeRefreshTimer!==undefined)return;
  realtimeRefreshTimer=setTimeout(async()=>{
    realtimeRefreshPending=false;
    try{
      await load();
      if(state.view==='commands')await loadCommands();
    }catch(error){console.warn('Falha ao atualizar o painel em tempo real',error.message);}
    finally{
      realtimeRefreshTimer=undefined;
      if(realtimeRefreshPending)refreshAfterRealtimeEvent();
    }
  },500);
}
function setConnection(label,online=false){
  $('#connectionDot').classList.toggle('online',online);
  $('#connectionText').textContent=label;
}
function retryRealtime(){
  setConnection('Reconectando');
  setTimeout(realtime,reconnectDelay);
  reconnectDelay=Math.min(reconnectDelay*2,30000);
}
async function realtime(){
  try{
    const r=await json('/api/v1/realtime/token',{method:'POST',body:'{}',signal:AbortSignal.timeout(15000)});
    const url=new URL(r.url,location.href);
    if(url.protocol==='ws:'&&location.protocol==='https:')url.protocol='wss:';
    url.searchParams.delete('token');
    const ws=new WebSocket(url,['autorunner-ui',`token.${r.token}`]);
    state.socket=ws;
    const welcomeTimeout=setTimeout(()=>ws.close(),15000);
    ws.onclose=()=>{
      clearTimeout(welcomeTimeout);
      if(state.socket!==ws)return;
      state.socket=null;
      retryRealtime();
    };
    ws.onmessage=(event)=>{
      try{
        const message=JSON.parse(event.data);
        if(message.type==='welcome'){
          clearTimeout(welcomeTimeout);
          setConnection('Ao vivo',true);
          reconnectDelay=3000;
          const reconnected=hasConnected;
          hasConnected=true;
          if(reconnected)refreshAfterRealtimeEvent();
        }else if(message.type==='event'&&/^(organization\.|client\.|agent\.|inventory\.|execution\.|command\.)/.test(message.payload?.event_type||'')){
          refreshAfterRealtimeEvent();
        }
      }catch(error){console.warn('Falha ao processar atualização em tempo real',error.message);}
    };
  }catch(error){
    if(error.status===401||error.status===403)setConnection('Sessão indisponível');
    else retryRealtime();
  }
}
async function boot(){
  const s=await session();
  if(!s){$('#login').classList.remove('hidden');$('#app').classList.add('hidden');return;}
  state.me=s;
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#userBadge').textContent=s.user.email||s.user.name;
  void realtime();
  try{await load();}catch(error){toast(error.message,6000);}
}

$('#loginForm').addEventListener('submit',login);
$('#logout').onclick=logout;
$('#refresh').onclick=async()=>{
  const button=$('#refresh');
  button.disabled=true;
  try{await load();await view(state.view);toast('Painel atualizado.');}catch(error){toast(error.message,6000);}finally{button.disabled=false;}
};
$('#modalClose').onclick=()=>$('#modal').classList.add('hidden');
$('#modal').onclick=(event)=>{if(event.target===$('#modal'))$('#modalClose').click();};
document.addEventListener('keydown',(event)=>{if(event.key==='Escape'&&!$('#modal').classList.contains('hidden'))$('#modalClose').click();});
$('#enrollForm').addEventListener('submit',enrollment);
$('#enrollOrg').onchange=updateEnrollmentClients;
$('#copyEnrollment').onclick=()=>navigator.clipboard.writeText(state.enrollmentToken).then(()=>toast('Token copiado.')).catch(()=>toast('Selecione e copie o token manualmente.'));
$('#integrationOrg').onchange=loadIntegrations;
$('#machineFilter').oninput=renderMachines;
$('#newOrganization').onclick=openNewOrganization;
$('#newClient').onclick=openNewClient;
$('#newWebhook').onclick=openNewWebhook;
$('#newApiKey').onclick=openNewApiKey;
$$('.nav,[data-open-view]').forEach((button)=>button.onclick=()=>view(button.dataset.view||button.dataset.openView));
boot().catch((error)=>toast(error.message,6000));
