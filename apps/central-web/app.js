const $=(q)=>document.querySelector(q);
const $$=(q)=>[...document.querySelectorAll(q)];
const state={me:null,summary:null,organizations:[],clients:[],machines:[],executions:[],socket:null,view:'dashboard',enrollmentToken:'',
  clientOrder:{key:'name',ascending:true},machineOrder:{key:'displayName',ascending:true},executionOrder:{key:'startedAt',ascending:false}};
const statusNames={online:'Online',offline:'Offline',unlinked:'Sem agente',blocked:'Bloqueado',active:'Ativo',inactive:'Inativo',suspended:'Suspenso',archived:'Arquivado',succeeded:'Concluído',failed:'Falhou',running:'Executando',queued:'Em fila',dispatched:'Enviado',accepted:'Aceito',cancelled:'Cancelado',expired:'Expirado',revoked:'Revogado',dead_letter:'Falha definitiva'};
const number=new Intl.NumberFormat('pt-BR');
const compare=new Intl.Collator('pt-BR',{numeric:true,sensitivity:'base'});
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
function table(headers,rows,{empty='Nenhum registro.',compact=false,sort=null}={}){
  if(!rows.length)return `<div class="empty">${esc(empty)}</div>`;
  const columns=headers.map((header)=>{
    if(typeof header==='string')return `<th scope="col">${esc(header)}</th>`;
    const current=sort.key===header.key;
    const direction=sort.ascending?'ascending':'descending';
    return `<th scope="col"${current?` aria-sort="${direction}"`:''}><button type="button" class="sort-button" data-sort="${header.key}">${esc(header.label)}<span aria-hidden="true">${current?(sort.ascending?'↑':'↓'):'↕'}</span></button></th>`;
  }).join('');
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
  const map={dashboard:['Visão geral','Estado da frota e falhas de backup.'],organizations:['Organizações','Gerencie as organizações e os clientes vinculados.'],clients:['Clientes','Organizações atendidas e máquinas vinculadas.'],machines:['Máquinas','Consulte o inventário e os jobs de cada agente.'],commands:['Execuções','Acompanhe resultados de backup e comandos remotos.'],enrollment:['Matrículas','Vincule um AutoRunner ao cliente correto.'],webhooks:['Integrações','Gerencie webhooks e chaves de API.']};
  $('#title').textContent=map[name]?.[0]||name;$('#subtitle').textContent=map[name]?.[1]||'';
  if(name==='commands')await loadCommands();
  if(name==='webhooks')await loadIntegrations();
}

async function load(){
  const clientFields=`{
    edges{node{id organizationId code name status machinesTotal jobsTotal agentsOnline}}
    pageInfo{hasNextPage endCursor}
  }`;
  const machineFields=`{
    edges{node{id clientId organizationId displayName hostname osName osVersion architecture agent{id status version channel capabilities lastSeenAt} sqlBackup{present appVersion cliVersion installPath serviceStatus} jobs{id name isScheduled scheduleState lastNativeRunAt source confidence} lastExecution{id status startedAt summary exitCode}}}
    pageInfo{hasNextPage endCursor}
  }`;
  const query=`query Dashboard{
    fleetSummary{organizations clients machines agentsOnline agentsOffline jobs failures24h pendingCommands}
    organizations{id name slug status createdAt}
    clients(first:100)${clientFields}
    machines(first:100)${machineFields}
  }`;
  const data=await gql(query);
  const readAll=async(key,fields)=>{
    let page=data[key];
    const records=page.edges.map(({node})=>node);
    while(page.pageInfo.hasNextPage){
      const next=await gql(`query DashboardPage($after:String!){${key}(first:100,after:$after)${fields}}`,{after:page.pageInfo.endCursor});
      page=next[key];
      records.push(...page.edges.map(({node})=>node));
    }
    return records;
  };
  const [clients,machines]=await Promise.all([readAll('clients',clientFields),readAll('machines',machineFields)]);
  state.summary=data.fleetSummary;
  state.organizations=data.organizations||[];
  state.clients=clients;
  state.machines=machines;
  render();
  populateSelectors();
  refreshOpenMachinePresence();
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
  renderOrganizations();renderClients();renderMachines();
  const rows=state.machines.slice(0,10).map((m)=>`<tr class="clickable" data-machine="${m.id}"><td>${esc(m.displayName)}</td><td>${esc(m.hostname)}</td><td>${status(machineStatus(m))}</td><td>${m.sqlBackup?.present?'Sim':'Não'}</td><td>${m.jobs.length}</td></tr>`);
  $('#dashboardMachines').innerHTML=table(['Máquina','Host','Agente','SQLBackup','Jobs'],rows,{compact:true,empty:'Nenhuma máquina cadastrada. Use Matricular máquina para começar.'});
  const failures=state.machines.filter((m)=>m.lastExecution?.status==='failed').map((m)=>`<tr class="clickable" data-machine="${m.id}"><td>${esc(m.displayName)}</td><td>${status('failed')}</td><td>${esc(m.lastExecution?.summary||'Sem resumo')}</td></tr>`);
  $('#failures').innerHTML=table(['Máquina','Status','Resumo'],failures.slice(0,20),{compact:true,empty:'Nenhuma falha na última execução das máquinas listadas.'});bindMachineRows();
}
function orgName(id){return state.organizations.find((x)=>x.id===id)?.name||id;}
function clientName(id){return state.clients.find((x)=>x.id===id)?.name||id;}
const clientColumns=[
  {key:'organizationId',label:'Organização',value:client=>orgName(client.organizationId)},
  {key:'code',label:'Código'},
  {key:'name',label:'Cliente'},
  {key:'status',label:'Status',value:client=>statusNames[client.status]||client.status},
  {key:'machinesTotal',label:'Máquinas'},
  {key:'agentsOnline',label:'Online'},
  {key:'jobsTotal',label:'Jobs'},
];
function searchText(value){return String(value??'').normalize('NFD').replace(/\p{Diacritic}/gu,'').replace(/_/g,' ').toLocaleLowerCase('pt-BR').trim();}
function filterAndSort(records,query,searchFields,columns,sort){
  const filter=searchText(query);
  const column=columns.find(item=>item.key===sort.key);
  const value=column.value??(record=>record[column.key]);
  return records.filter(record=>searchFields(record).some(field=>searchText(field).includes(filter))).sort((left,right)=>{
    const a=value(left),b=value(right);
    if(a==null||a==='')return b==null||b===''?0:1;
    if(b==null||b==='')return -1;
    const order=typeof a==='number'&&typeof b==='number'?a-b:compare.compare(String(a),String(b));
    return order*(sort.ascending?1:-1);
  });
}
function bindSort(container,sort,renderRows){
  container.querySelectorAll('[data-sort]').forEach(button=>{
    button.onclick=()=>{
      const key=button.dataset.sort;
      sort.ascending=sort.key!==key||!sort.ascending;
      sort.key=key;
      renderRows();
      container.querySelector(`[data-sort="${key}"]`).focus();
    };
  });
}
function bindRowAction(container,action,records,handler){
  container.querySelectorAll(`[data-${action}]`).forEach(button=>{
    button.onclick=()=>{const record=records.find(item=>item.id===button.getAttribute(`data-${action}`));if(record)handler(record);};
  });
}
function rowActions(type,id){
  return `<div class="inline-actions"><button type="button" class="small ghost" data-edit-${type}="${esc(id)}">Editar</button><button type="button" class="small ghost danger-text" data-delete-${type}="${esc(id)}">Excluir</button></div>`;
}
function renderOrganizations(){
  const container=$('#organizationsTable');
  const rows=state.organizations.map(org=>`<tr><td>${esc(org.name)}</td><td>${status(org.status)}</td><td>${state.clients.filter(client=>client.organizationId===org.id).length}</td><td>${rowActions('organization',org.id)}</td></tr>`);
  container.innerHTML=table(['Organização','Status','Clientes','Ações'],rows);
  bindRowAction(container,'edit-organization',state.organizations,editOrganization);
  bindRowAction(container,'delete-organization',state.organizations,removeOrganization);
}
function renderClients(){
  const container=$('#clientsTable');
  const filter=searchText($('#clientFilter').value);
  const clients=filterAndSort(state.clients,filter,client=>[client.code,client.name],clientColumns,state.clientOrder);
  $('#clientCount').textContent=`${number.format(clients.length)} de ${number.format(state.clients.length)} clientes`;
  const rows=clients.map(c=>`<tr><td>${esc(orgName(c.organizationId))}</td><td class="code-cell">${esc(c.code||'—')}</td><td>${esc(c.name)}</td><td>${status(c.status)}</td><td>${c.machinesTotal}</td><td>${c.agentsOnline}</td><td>${c.jobsTotal}</td><td>${rowActions('client',c.id)}<button class="small text-button" data-copy-client="${esc(c.id)}">Copiar ID</button></td></tr>`);
  container.innerHTML=table([...clientColumns,'Ações'],rows,{sort:state.clientOrder,empty:filter?'Nenhum cliente corresponde à busca.':'Nenhum cliente cadastrado.'});
  bindSort(container,state.clientOrder,renderClients);
  bindRowAction(container,'edit-client',clients,editClient);
  bindRowAction(container,'delete-client',clients,removeClient);
  bindRowAction(container,'copy-client',clients,c=>navigator.clipboard.writeText(c.id).then(()=>toast('ID copiado.')).catch(()=>toast('Não foi possível copiar o ID.')));
}
const machineStatus=machine=>machine.agent?.status||'unlinked';
const machineOrg=machine=>orgName(machine.organizationId||state.clients.find(client=>client.id===machine.clientId)?.organizationId);
const canRunMachineJob=machine=>machine.agent?.status==='online'&&machine.agent.capabilities?.jobRun===true;
const machineColumns=[
  {key:'organizationId',label:'Organização',value:machineOrg},
  {key:'clientId',label:'Cliente',value:machine=>clientName(machine.clientId)},
  {key:'displayName',label:'Máquina'}, {key:'hostname',label:'Host'},
  {key:'agent',label:'Agente',value:machine=>statusNames[machineStatus(machine)]||machineStatus(machine)},
  {key:'lastSeen',label:'Último contato',value:machine=>machine.agent?.lastSeenAt},
  {key:'version',label:'Versão',value:machine=>machine.agent?.version},
  {key:'sql',label:'SQLBackup',value:machine=>machine.sqlBackup?.present?(machine.sqlBackup.appVersion||'Detectado'):'Não detectado'},
  {key:'jobs',label:'Jobs',value:machine=>machine.jobs.length},
  {key:'execution',label:'Último backup',value:machine=>machine.lastExecution?.startedAt},
];
function renderMachines(){
  const filter=$('#machineFilter').value.trim();
  const machines=filterAndSort(state.machines,filter,machine=>[machine.displayName,machine.hostname,
    machineOrg(machine),clientName(machine.clientId),machine.agent?.version,statusNames[machineStatus(machine)]],machineColumns,state.machineOrder);
  $('#machineCount').textContent=`${number.format(machines.length)} de ${number.format(state.machines.length)} máquinas`;
  const container=$('#machinesTable');
  const rows=machines.map(m=>`<tr class="clickable" data-machine="${esc(m.id)}"><td>${esc(machineOrg(m))}</td><td>${esc(clientName(m.clientId))}</td><td>${esc(m.displayName)}</td><td>${esc(m.hostname||'')}</td><td>${status(machineStatus(m))}</td><td>${esc(formatDate(m.agent?.lastSeenAt))}</td><td>${esc(m.agent?.version||'')}</td><td>${m.sqlBackup?.present?esc(m.sqlBackup.appVersion||'Detectado'):'Não detectado'}</td><td>${m.jobs.length}</td><td>${m.lastExecution?status(m.lastExecution.status):'-'}</td><td>${rowActions('machine',m.id)}</td></tr>`);
  container.innerHTML=table([...machineColumns,'Ações'],rows,{sort:state.machineOrder,empty:filter?'Nenhuma máquina corresponde à busca.':'Nenhuma máquina cadastrada.'});
  bindSort(container,state.machineOrder,renderMachines);
  bindMachineRows(container);
  bindRowAction(container,'edit-machine',machines,editMachine);
  bindRowAction(container,'delete-machine',machines,removeMachine);
}
function bindMachineRows(container=document){
  container.querySelectorAll('[data-machine]').forEach((row)=>{
    row.tabIndex=0;
    row.onclick=(event)=>{if(!event.target.closest('button'))openMachine(row.dataset.machine);};
    row.onkeydown=(event)=>{if(event.target===row&&event.key==='Enter'){event.preventDefault();row.click();}};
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
  const context=[machineOrg(m),clientName(m.clientId)].filter(Boolean).map(esc).join(' · ');
  const environment=[m.hostname,m.agent?.version&&`Agente ${m.agent.version}`,[m.osName,m.osVersion].filter(Boolean).join(' ')].filter(Boolean).map(esc).join(' · ');
  const jobs=m.jobs.map(j=>`<div class="job"><div><strong>${esc(j.name)}</strong><div class="muted">${j.isScheduled?'Agendado':'Manual/indeterminado'} · ${esc(j.source||'')}</div></div>
    <div><select id="type-${j.id}" aria-label="Tipo de backup para ${esc(j.name)}"><option>Default</option><option>Full</option><option>FullCopy</option><option>Diff</option><option>TranLog</option><option>TranLogCopy</option></select>
    <button class="primary small run-job" data-job="${j.id}" ${canRunMachineJob(m)?'':'disabled'}>Executar</button></div></div>`).join('');
  $('#modalBody').innerHTML=`<h2>${esc(m.displayName)}</h2><p class="muted">${context}</p><p class="muted">${environment}</p>
    <div class="cards" data-machine-details="${esc(m.id)}"><div class="panel metric"><small>Agente</small><b id="machineAgentStatus" class="metric-small">${status(machineStatus(m))}</b></div>
    <div class="panel metric"><small>Último contato</small><b id="machineLastSeen" class="metric-small">${esc(formatDate(m.agent?.lastSeenAt))}</b></div>
    <div class="panel metric"><small>SQLBackupAndFTP</small><b class="metric-small">${m.sqlBackup?.present?esc(m.sqlBackup.appVersion||'Detectado'):'Ausente'}</b></div></div>
    <div class="panel-title"><h3>Jobs</h3><button id="refreshMachine" class="ghost small" ${m.agent?.capabilities?.inventoryRefresh?'':'disabled'}>Atualizar inventário</button></div>
    <div class="job-list">${jobs||'<div class="empty">Nenhum job inventariado.</div>'}</div>`;
  $('#modal').classList.remove('hidden');
  $$('.run-job').forEach(b=>b.onclick=()=>runJob(b.dataset.job,$(`#type-${b.dataset.job}`).value));
  $('#refreshMachine').onclick=()=>{
    const agent=state.machines.find(machine=>machine.id===id)?.agent;
    if(agent?.capabilities?.inventoryRefresh)command(`/api/v1/agents/${agent.id}/inventory-refresh`,{})
      .then(()=>toast('Atualização de inventário enfileirada.')).catch(error=>toast(error.message,6000));
  };
}
function refreshOpenMachinePresence(){
  const details=$('#modal:not(.hidden) [data-machine-details]');
  if(!details)return;
  const machine=state.machines.find(item=>item.id===details.dataset.machineDetails);
  if(!machine){$('#modal').classList.add('hidden');return;}
  $('#machineAgentStatus').innerHTML=status(machineStatus(machine));
  $('#machineLastSeen').textContent=formatDate(machine.agent?.lastSeenAt);
  $('#refreshMachine').disabled=!machine.agent?.capabilities?.inventoryRefresh;
  $$('.run-job').forEach(button=>{button.disabled=!canRunMachineJob(machine)||!machine.jobs.some(job=>job.id===button.dataset.job);});
}
async function command(url,payload){return json(url,{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(payload)});}
async function runJob(id,backupType){try{const r=await command(`/api/v1/jobs/${id}/executions`,{backupType});toast(`Comando ${r.commandId} enfileirado.`);$('#modal').classList.add('hidden');}catch(e){toast(e.message,6000);}}
function executionMachine(execution){return state.machines.find(machine=>machine.id===execution.machineId);}
function executionJobName(execution){return executionMachine(execution)?.jobs.find(job=>job.id===execution.jobId)?.name||execution.jobId;}
const executionColumns=[
  {key:'commandId',label:'Comando'},
  {key:'machineId',label:'Máquina',value:e=>executionMachine(e)?.displayName||e.machineId},
  {key:'jobId',label:'Job',value:executionJobName},
  {key:'backupType',label:'Tipo'}, {key:'status',label:'Status',value:e=>statusNames[e.status]||e.status},
  {key:'startedAt',label:'Início'}, {key:'exitCode',label:'Código de saída'}, {key:'summary',label:'Resumo'},
];
function renderExecutions(){
  const container=$('#commandsTable');
  const filter=$('#executionFilter').value.trim();
  const executions=filterAndSort(state.executions,filter,e=>[e.id,e.commandId,e.machineId,e.jobId,e.exitCode,
    executionMachine(e)?.displayName,executionJobName(e),e.backupType,statusNames[e.status],e.summary],executionColumns,state.executionOrder);
  $('#executionCount').textContent=`${number.format(executions.length)} de ${number.format(state.executions.length)} execuções`;
  const rows=executions.map(e=>`<tr><td>${esc(e.commandId||'—')}</td><td>${esc(executionMachine(e)?.displayName||e.machineId)}</td><td>${esc(executionJobName(e)||'—')}</td><td>${esc(e.backupType||'—')}</td><td>${status(e.status)}</td><td>${esc(formatDate(e.startedAt))}</td><td>${esc(e.exitCode??'—')}</td><td>${esc(e.summary||'')}</td></tr>`);
  container.innerHTML=table(executionColumns,rows,{sort:state.executionOrder,empty:filter?'Nenhuma execução corresponde à busca.':'Nenhuma execução registrada.'});
  bindSort(container,state.executionOrder,renderExecutions);
}
async function loadCommands(){
  try{
    const query=`query ExecutionHistory($after:String){executions(first:100,after:$after){
      edges{node{id jobId machineId commandId backupType status startedAt exitCode summary}}
      pageInfo{hasNextPage endCursor}
    }}`;
    const executions=[];
    let after=null;
    do{
      const data=await gql(query,{after});
      executions.push(...data.executions.edges.map(({node})=>node));
      after=data.executions.pageInfo.hasNextPage?data.executions.pageInfo.endCursor:null;
    }while(after);
    state.executions=executions;
    renderExecutions();
  }catch(error){$('#commandsTable').innerHTML=`<div class="error">${esc(error.message)}</div>`;}
}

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

function closeModal(){
  $('#modal').classList.add('hidden');
  $('#modalBody').replaceChildren();
}
function formModal(title,html,onSubmit,{submitLabel='Salvar',danger=false,refresh=load}={}){
  $('#modalBody').innerHTML=`<h2>${esc(title)}</h2><form id="dynamicForm">${html}<div class="inline-actions"><button type="submit" class="${danger?'danger':'primary'}">${esc(submitLabel)}</button><button type="button" id="dynamicCancel" class="ghost">Cancelar</button></div></form>`;
  $('#modal').classList.remove('hidden');
  $('#dynamicCancel').onclick=closeModal;
  $('#dynamicForm').onsubmit=async(event)=>{
    event.preventDefault();
    const form=event.currentTarget;
    const submit=form.querySelector('[type="submit"]');
    if(submit.disabled)return;
    submit.disabled=true;
    const cancel=$('#dynamicCancel');
    cancel.disabled=true;
    $('#modalClose').disabled=true;
    try{
      const close=await onSubmit(new FormData(form));
      if(close!==false)closeModal();
      await refresh();
    }catch(error){toast(error.message,6000);}
    finally{submit.disabled=false;cancel.disabled=false;$('#modalClose').disabled=false;}
  };
  (danger?$('#dynamicCancel'):$('#dynamicForm').querySelector('input, select, button')).focus();
}
function submitChanges(url,method,fields){
  return json(url,{method,body:fields===undefined?undefined:JSON.stringify(fields)});
}
function textInput(label,name,value='',{min=1,max=200,required=true}={}){
  return `<label>${esc(label)}<input name="${name}" value="${esc(value)}" minlength="${min}" maxlength="${max}" ${required?'required':''}></label>`;
}
function statusInput(current,values){
  return `<label>Status<select name="status">${values.map(value=>`<option value="${value}" ${value===current?'selected':''}>${esc(statusNames[value])}</option>`).join('')}</select></label>`;
}
function confirmAction(title,detail,label,onConfirm,refresh=load){
  formModal(title,`<p>${esc(detail)}</p>`,onConfirm,{submitLabel:label,danger:true,refresh});
}
function editOrganization(org){
  formModal('Editar organização',textInput('Nome','name',org.name,{min:2})+statusInput(org.status,['active','suspended','archived']),async fields=>{
    await submitChanges(`/api/v1/organizations/${org.id}`,'PATCH',Object.fromEntries(fields));
    toast('Organização atualizada.');
  });
}
function removeOrganization(org){
  if(state.clients.some(client=>client.organizationId===org.id)){toast('Exclua primeiro os clientes desta organização.',6000);return;}
  confirmAction('Excluir organização',`Excluir ${org.name}? Webhooks e chaves vinculados também serão removidos.`,'Excluir organização',async()=>{
    await submitChanges(`/api/v1/organizations/${org.id}`,'DELETE');
    toast('Organização excluída.');
  });
}
function editClient(client){
  const form=textInput('Nome','name',client.name,{min:2})+textInput('Código','code',client.code,{max:100,required:false})+statusInput(client.status,['active','inactive','archived']);
  formModal('Editar cliente',form,async fields=>{
    await submitChanges(`/api/v1/clients/${client.id}`,'PATCH',Object.fromEntries(fields));
    toast('Cliente atualizado.');
  });
}
function removeClient(client){
  if(client.machinesTotal>0){toast('Exclua primeiro as máquinas deste cliente.',6000);return;}
  confirmAction('Excluir cliente',`Deseja excluir ${client.name}?`,'Excluir cliente',async()=>{
    await submitChanges(`/api/v1/clients/${client.id}`,'DELETE');
    toast('Cliente excluído.');
  });
}
function editMachine(machine){
  const form=textInput('Nome','displayName',machine.displayName,{min:2})+textInput('Host','hostname',machine.hostname,{max:253,required:false});
  formModal('Editar máquina',form,async fields=>{
    await submitChanges(`/api/v1/machines/${machine.id}`,'PATCH',Object.fromEntries(fields));
    toast('Máquina atualizada.');
  });
}
function removeMachine(machine){
  confirmAction('Excluir máquina',`Excluir ${machine.displayName}? O agente será desconectado e o inventário e o histórico desta máquina serão removidos da Central.`,'Excluir máquina',async()=>{
    await submitChanges(`/api/v1/machines/${machine.id}`,'DELETE');
    toast('Máquina excluída.');
  });
}
function showSecret(title,secret,detail='O novo segredo será exibido somente agora.'){
  $('#modalBody').innerHTML=`<h2>${esc(title)}</h2><p class="danger-text">${esc(detail)}</p><div class="secret-box">${esc(secret)}</div><div class="inline-actions spaced-top"><button id="copySecret" class="primary">Copiar</button><button id="closeSecret" class="ghost">Fechar</button></div>`;
  $('#copySecret').onclick=()=>navigator.clipboard.writeText(secret).then(()=>toast('Copiado.')).catch(()=>toast('Selecione e copie o valor manualmente.'));
  $('#closeSecret').onclick=closeModal;
  $('#copySecret').focus();
}
function openNewOrganization(){formModal('Nova organização',`<label>Nome<input name="name" minlength="2" maxlength="200" required></label>`,async(fd)=>{await json('/api/v1/organizations',{method:'POST',body:JSON.stringify({name:fd.get('name')})});toast('Organização criada.');});}
function openNewClient(){if(!state.organizations.length){toast('Crie uma organização primeiro.');return;}const options=state.organizations.map((o)=>`<option value="${o.id}">${esc(o.name)}</option>`).join('');formModal('Novo cliente',`<label>Organização<select name="organizationId" required>${options}</select></label><label>Código<input name="code" maxlength="100"></label><label>Nome<input name="name" minlength="2" maxlength="200" required></label>`,async(fd)=>{await json('/api/v1/clients',{method:'POST',body:JSON.stringify({organizationId:fd.get('organizationId'),code:fd.get('code')||null,name:fd.get('name')})});toast('Cliente criado.');});}
function openNewWebhook(){if(!state.organizations.length)return;const options=state.organizations.map((o)=>`<option value="${o.id}">${esc(o.name)}</option>`).join('');formModal('Novo webhook',`<label>Organização<select name="organizationId" required>${options}</select></label><label>Nome<input name="name" maxlength="100" required></label><label>URL HTTPS<input name="url" type="url" placeholder="https://sistema.exemplo/webhooks/autorunner" required></label><label>Eventos (separados por vírgula)<input name="events" placeholder="execution.completed,agent.offline"></label>`,async(fd)=>{const eventTypes=String(fd.get('events')||'').split(',').map((x)=>x.trim()).filter(Boolean);const result=await json('/api/v1/webhooks',{method:'POST',body:JSON.stringify({organizationId:fd.get('organizationId'),name:fd.get('name'),url:fd.get('url'),eventTypes})});$('#modalBody').innerHTML=`<h2>Webhook criado</h2><p class="danger-text"><strong>Guarde o segredo HMAC agora.</strong> Ele não será exibido novamente.</p><div class="secret-box">${esc(result.secret)}</div><div class="inline-actions spaced-top"><button id="copySecret" class="primary">Copiar</button><button id="closeSecret" class="ghost">Fechar</button></div>`;$('#copySecret').onclick=()=>navigator.clipboard.writeText(result.secret).then(()=>toast('Segredo copiado.'));$('#closeSecret').onclick=()=>$('#modal').classList.add('hidden');toast('Webhook criado.');await loadIntegrations();return false;});}
function openNewApiKey(){if(!state.organizations.length)return;const org=$('#integrationOrg').value||state.organizations[0].id;formModal('Nova API Key',`<input type="hidden" name="organizationId" value="${esc(org)}"><label>Nome<input name="name" value="AlphaExpress" maxlength="100" required></label><label>Finalidade<input name="purpose" value="integracao" maxlength="100"></label><label><span><input name="execute" type="checkbox" checked class="check-inline"> Permitir executar jobs remotamente</span></label>`,async(fd)=>{const permissions={clients:['read'],machines:['read'],jobs:['read'],executions:['read']};if(fd.get('execute'))permissions.jobs.push('execute');const result=await json('/api/v1/integrations/api-keys',{method:'POST',body:JSON.stringify({organizationId:fd.get('organizationId'),name:fd.get('name'),purpose:fd.get('purpose'),permissions})});$('#modalBody').innerHTML=`<h2>API Key criada</h2><p class="danger-text"><strong>Copie agora.</strong> O segredo não será exibido novamente.</p><div class="secret-box">${esc(result.key)}</div><div class="inline-actions spaced-top"><button id="copySecret" class="primary">Copiar</button><button id="closeSecret" class="ghost">Fechar</button></div>`;$('#copySecret').onclick=()=>navigator.clipboard.writeText(result.key).then(()=>toast('API Key copiada.'));$('#closeSecret').onclick=()=>$('#modal').classList.add('hidden');await loadIntegrations();return false;});}

async function loadIntegrations(){
  try{
    const wh=await json('/api/v1/webhooks');
    const webhooks=$('#webhooksTable');
    webhooks.innerHTML=table(['Nome','URL','Eventos','Status','Ações'],(wh.items||[]).map(w=>`<tr><td>${esc(w.name)}</td><td>${esc(w.url)}</td><td>${esc((w.event_types||[]).join(', ')||'todos')}</td><td>${status(w.enabled?'active':'inactive')}</td><td><div class="inline-actions"><button class="small ghost" data-edit-webhook="${esc(w.id)}">Renomear</button><button class="small ghost" data-renew-webhook="${esc(w.id)}">Renovar</button><button class="small ghost danger-text" data-remove-webhook="${esc(w.id)}">Remover</button></div></td></tr>`));
    bindRowAction(webhooks,'edit-webhook',wh.items,w=>renameIntegration('webhook',w.name,`/api/v1/webhooks/${w.id}`));
    bindRowAction(webhooks,'renew-webhook',wh.items,w=>{
      confirmAction('Renovar segredo HMAC',`Renovar o segredo de ${w.name}? Atualize a configuração do serviço que recebe este webhook.`,'Renovar segredo',async()=>{
        const result=await submitChanges(`/api/v1/webhooks/${w.id}/renew`,'POST');
        showSecret('Novo segredo HMAC',result.secret);
        return false;
      },loadIntegrations);
    });
    bindRowAction(webhooks,'remove-webhook',wh.items,w=>confirmAction('Remover webhook',`Deseja remover ${w.name}?`,'Remover webhook',async()=>{
      await submitChanges(`/api/v1/webhooks/${w.id}`,'DELETE');toast('Webhook removido.');
    },loadIntegrations));
    const org=$('#integrationOrg').value||state.organizations[0]?.id;if(!org){$('#apiKeysTable').innerHTML='<div class="empty">Nenhuma organização.</div>';return;}
    const keys=await json(`/api/v1/integrations/api-keys?organizationId=${encodeURIComponent(org)}`);
    const apiKeys=$('#apiKeysTable');
    const url=(key,action='')=>`/api/v1/integrations/api-keys/${encodeURIComponent(key.id)}${action}?organizationId=${encodeURIComponent(org)}`;
    apiKeys.innerHTML=table(['Nome','Prefixo','Status','Último uso','Ações'],(keys.items||[]).map(k=>{
      const keyStatus=!k.enabled?'revoked':k.expiresAt&&new Date(k.expiresAt)<=new Date()?'expired':'active';
      return `<tr><td>${esc(k.name||'Integração')}</td><td>${esc(k.start||k.prefix||'ar_')}</td><td>${status(keyStatus)}</td><td>${esc(formatDate(k.lastRequest))}</td><td><div class="inline-actions"><button class="small ghost" data-edit-key="${esc(k.id)}">Renomear</button><button class="small ghost" data-renew-key="${esc(k.id)}" ${keyStatus==='active'?'':'disabled'}>Renovar</button><button class="small ghost danger-text" data-revoke-key="${esc(k.id)}" ${keyStatus==='active'?'':'disabled'}>Revogar</button><button class="small ghost danger-text" data-remove-key="${esc(k.id)}">Remover</button></div></td></tr>`;
    }));
    bindRowAction(apiKeys,'edit-key',keys.items,k=>renameIntegration('chave de API',k.name,url(k)));
    bindRowAction(apiKeys,'renew-key',keys.items,k=>confirmAction('Renovar chave de API','A chave atual deixará de funcionar imediatamente. Atualize suas integrações com a nova chave.','Renovar chave',async()=>{
      const result=await submitChanges(url(k,'/renew'),'POST');
      showSecret('Nova chave de API',result.key);
      return false;
    },loadIntegrations));
    bindRowAction(apiKeys,'revoke-key',keys.items,k=>confirmAction('Revogar chave de API',`Revogar ${k.name||'esta chave'}? A chave deixará de autenticar chamadas.`,'Revogar chave',async()=>{
      await submitChanges(url(k,'/revoke'),'POST');toast('Chave revogada.');
    },loadIntegrations));
    bindRowAction(apiKeys,'remove-key',keys.items,k=>confirmAction('Remover chave de API',`Remover ${k.name||'esta chave'} do cadastro? Ela deixará de autenticar chamadas.`,'Remover chave',async()=>{
      await submitChanges(url(k),'DELETE');toast('Chave removida.');
    },loadIntegrations));
  }catch(error){$('#webhooksTable').innerHTML=`<div class="error">${esc(error.message)}</div>`;$('#apiKeysTable').innerHTML=`<div class="error">${esc(error.message)}</div>`;}
}
function renameIntegration(type,current,url){
  formModal(`Renomear ${type}`,textInput('Nome','name',current,{max:100}),async fields=>{
    await submitChanges(url,'PATCH',{name:fields.get('name')});
    toast('Nome atualizado.');
  },{refresh:loadIntegrations});
}

let reconnectDelay=3000;
let hasConnected=false;
let realtimeRefreshTimer;
let realtimeRefreshPending=false;
let presenceRefreshTimer;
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
        }else if(message.type==='event'&&/^(organization\.|client\.|machine\.|agent\.|inventory\.|execution\.|command\.)/.test(message.payload?.event_type||'')){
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
  if(presenceRefreshTimer===undefined)presenceRefreshTimer=setInterval(()=>{
    if(!document.hidden&&['dashboard','clients','machines'].includes(state.view))refreshAfterRealtimeEvent();
  },60000);
  try{await load();}catch(error){toast(error.message,6000);}
}

$('#loginForm').addEventListener('submit',login);
$('#logout').onclick=logout;
function setTheme(dark){
  document.documentElement.dataset.theme=dark?'dark':'light';
  $('#themeToggle').setAttribute('aria-pressed',String(dark));
  $('#themeToggle').textContent=dark?'Modo claro':'Modo escuro';
}
let savedTheme;
try{savedTheme=localStorage.getItem('autorunner-theme');}catch{}
setTheme(savedTheme?savedTheme==='dark':matchMedia('(prefers-color-scheme: dark)').matches);
$('#themeToggle').onclick=()=>{
  const dark=document.documentElement.dataset.theme!=='dark';
  setTheme(dark);
  try{localStorage.setItem('autorunner-theme',dark?'dark':'light');}catch{}
};
$('#refresh').onclick=async()=>{
  const button=$('#refresh');
  button.disabled=true;
  try{await load();await view(state.view);toast('Painel atualizado.');}catch(error){toast(error.message,6000);}finally{button.disabled=false;}
};
$('#modalClose').onclick=closeModal;
$('#modal').onclick=(event)=>{if(event.target===$('#modal'))$('#modalClose').click();};
document.addEventListener('keydown',(event)=>{if(event.key==='Escape'&&!$('#modal').classList.contains('hidden'))$('#modalClose').click();});
$('#enrollForm').addEventListener('submit',enrollment);
$('#enrollOrg').onchange=updateEnrollmentClients;
$('#copyEnrollment').onclick=()=>navigator.clipboard.writeText(state.enrollmentToken).then(()=>toast('Token copiado.')).catch(()=>toast('Selecione e copie o token manualmente.'));
$('#integrationOrg').onchange=loadIntegrations;
$('#machineFilter').oninput=renderMachines;
$('#clientFilter').oninput=renderClients;
$('#executionFilter').oninput=renderExecutions;
$$('[data-new-organization]').forEach(button=>button.onclick=openNewOrganization);
$('#newClient').onclick=openNewClient;
$('#newWebhook').onclick=openNewWebhook;
$('#newApiKey').onclick=openNewApiKey;
$$('.nav,[data-open-view]').forEach((button)=>button.onclick=()=>view(button.dataset.view||button.dataset.openView));
boot().catch((error)=>toast(error.message,6000));
