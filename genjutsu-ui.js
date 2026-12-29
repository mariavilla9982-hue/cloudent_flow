(()=>{
  if(window.CloudentGenjutsu)return;
  const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const queueStyle=document.createElement('style');
  queueStyle.textContent=`
    body .gv3-job.genjutsu-card .gv3-job-title{white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;max-width:100%;min-width:0}
    body .gv3-job.genjutsu-card .gv3-job-identity{min-width:0;flex:1}
    body .gv3-job.genjutsu-card .gv3-primary-actions:has(.vyssea-output){display:grid!important;grid-template-columns:repeat(auto-fit,minmax(min(100%,212px),1fr))!important;gap:8px!important}
    .vyssea-output{display:grid;grid-template-columns:auto 1fr 1fr;gap:6px;align-items:center;padding:6px;border:1px solid #ffffff1a;background:#ffffff04;border-radius:12px}
    .vyssea-output b{font-size:12px;padding:0 5px;white-space:nowrap}
    body .genjutsu-card .vyssea-output button.btn{min-width:0!important;padding:6px!important;height:34px!important;min-height:34px!important;font-size:12px!important}
    body .genjutsu-card .gv3-primary-actions:has(.vyssea-output)>button[data-calendar]{grid-column:1/-1;width:100%!important}
    body .genjutsu-card.is-complete .production-status.ready{color:#82dec1!important}
  `;
  queueStyle.textContent+=`
    html:has(#vysseaViewer[open]){overflow:hidden!important}
    #modalHost dialog#vysseaViewer[open]{position:fixed!important;inset:0!important;margin:auto!important;transform:none!important;display:grid!important;place-items:center!important;width:100vw!important;height:100dvh!important;max-height:none!important;max-width:none!important;background:transparent!important;border:0!important;padding:0!important;overflow:hidden!important;color:#fafafa!important}
    #vysseaViewer::backdrop{background:rgba(0,0,0,.88)}
    #vysseaViewer .viewer-panel{box-sizing:border-box;display:grid;grid-template-rows:auto minmax(0,1fr);width:min(640px,95vw);height:min(92dvh,960px);background:#08090a;color:#fff;border:1px solid #343638;border-radius:16px;overflow:hidden}
    #vysseaViewer .viewer-bar{background:#17191b;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;color:white;font-size:14px}
    #vysseaViewer [data-gen-canvas]{display:grid!important;place-items:center;overflow:auto;min-height:0;min-width:0;grid-template:100% / 100%}
    #modalHost #vysseaViewer [data-gen-canvas] :is(video,img){display:block!important;position:static!important;width:100%!important;height:100%!important;max-height:100%!important;max-width:100%!important;object-fit:contain!important;transform:none!important}
    #vysseaViewer pre{align-self:start;white-space:pre-wrap;overflow-wrap:anywhere;padding:16px;max-width:100%;box-sizing:border-box}
  `;
  document.head.appendChild(queueStyle);
  let queueFilter='all';
  let draft={},owner='',entries=[],jobs=[],busy=false,loading=false,timer=null,characters=[],fixedModels=[],readiness=null,lastCheck=0,revision=0;
  const previewCache=new Map(),verifiedMenus=new WeakSet(),pendingActions=new Set(),pendingRetries=new Set();
  let previewObserver=null,jobsMarkup='',mediaRevision=0,jobsRevision=0,retryingAll=false,refreshAgain=false,readingFailed=false,nextRefresh=0;
  const active=()=>currentPage==='production'&&window.CloudentMotionControl?.mode==='genjutsu';
  const canSend=entry=>entry?.frame&&entry.manualPrompt?.trim()?(readiness?.runninghub?.available??readiness?.ready)===true:readiness?.ready===true;
  const root=()=>document.querySelector('#production [data-genjutsu-root]');
  const request=(action,body,method='POST')=>cloudFetch('?action='+action,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  function reset(){
    const uid=cloudSession?.user?.id||'';if(uid===owner)return;
    if(document.querySelector('#modalHost [data-gen-modal]'))closeModal();
    owner=uid;importedWorkflow=null;importReadVersion++;readingFailed=false;nextRefresh=0;revision++;mediaRevision++;pendingActions.clear();pendingRetries.clear();retryingAll=false;refreshAgain=false;previewCache.clear();previewObserver?.disconnect();jobsMarkup='';for(const entry of entries)URL.revokeObjectURL(entry.url);
    for(const key of ['url','frameUrl'])if(draft[key])URL.revokeObjectURL(draft[key]);draft={};
    entries=[];jobs=[];characters=[];fixedModels=[];readiness=null;lastCheck=0;loading=false;
  }
  function message(text,error=false){const box=root()?.querySelector(error?'[data-gen-error]':'[data-gen-status]');if(box)box.textContent=text;}
  function drawDraft(){
    const section=root();if(!section)return;
    for(const kind of ['video','frame']){
      const file=kind==='video'?draft.file:draft.frame,url=kind==='video'?draft.url:draft.frameUrl;
      const box=section.querySelector('[data-gen-drop="'+kind+'"]');if(!box)continue;
      box.classList.toggle('has-preview',!!file);
      const preview=box.querySelector('.production-upload-preview');
      const previewKey=file?url:'';
      if(preview.dataset.source!==previewKey){preview.dataset.source=previewKey;preview.innerHTML=file?(kind==='video'?'<video controls playsinline preload="metadata" src="'+e(url)+'"></video>':'<img alt="Frame da personagem" src="'+e(url)+'">'):'<span class="production-drop-icon">'+(kind==='video'?'▶':'▧')+'</span>';}
      box.querySelector('input').disabled=busy||!!draft.locked;
      box.querySelector('[data-clear]').disabled=busy;
      box.querySelector('.production-upload-meta').textContent=file?file.name:kind==='video'?'Escolher vídeo':'Opcional · escolher foto';
    }
    const prompt=section.querySelector('[data-manual-prompt]');
    if(prompt){prompt.disabled=busy||!!draft.locked||!draft.frame;if(prompt.value!==(draft.manualPrompt||''))prompt.value=draft.manualPrompt||'';}
    const promptOptions=section.querySelector('[data-draft-prompt-options]');
    if(promptOptions)promptOptions.hidden=!draft.frame;
    const character=section.querySelector('[data-draft-character]');
    if(character){
      character.closest('label').hidden=!!draft.frame;
      character.disabled=busy||!!draft.locked||!characters.length;
      const options='<option value="">Escolha a modelo</option>'+characters.map(c=>'<option value="'+e(c.id)+'">'+e(c.name)+'</option>').join('');
      if(character.dataset.options!==options){character.innerHTML=options;character.dataset.options=options;}
      character.value=draft.character||'';
    }
    const route=section.querySelector('[data-draft-route]');
    if(route)route.textContent=draft.frame
      ? (draft.manualPrompt?.trim()?'O VYSSEA vai usar o prompt que você escreveu.':'O Gemini analisa o vídeo e a foto para criar o prompt. O VYSSEA gera o vídeo em seguida.')
      : 'Envie a foto pronta da modelo ou escolha uma modelo salva para o Face Swap preparar o frame.';
    const button=section.querySelector('[data-send-manual]');if(button){button.disabled=busy||!draft.file||!(draft.frame||draft.character)||!canSend(draft);button.textContent=busy?'Enviando…':draft.frame?(draft.manualPrompt?.trim()?'Gerar com prompt manual':'Analisar e gerar'):'Enviar pelo Face Swap';button.setAttribute('aria-busy',String(busy));}
    const error=section.querySelector('[data-draft-error]');if(error)error.textContent=draft.error||'';
    const models=section.querySelector('[data-gen-fixed-models]');
    if(models)models.innerHTML=fixedModels.map(model=>'<button type="button" class="genjutsu-model-card '+(draft.fixedModel?.key===model.key?'selected':'')+'" data-fixed-model="'+e(model.key)+'" aria-pressed="'+(draft.fixedModel?.key===model.key)+'" '+(busy||draft.locked||!model.photo_id?'disabled':'')+'>'+(model.photo_url?'<img loading="lazy" alt="Folha de '+e(model.name)+'" src="'+e(model.photo_url)+'">':'<span>▧</span>')+'<span><b>'+e(model.name)+'</b><small>'+(model.photo_id?'Usar foto fixa':'Foto não cadastrada')+'</small></span></button>').join('');
  }
  async function sendDraft(){
    if(busy||!draft.file||!(draft.frame||draft.character)||!canSend(draft))return;
    draft.id=draft.id||crypto.randomUUID();
    draft.inputMode=draft.frame?'manual_frame':undefined;
    const entry=draft;
    await send(entry);
  }
  function drawEntries(){
    const list=root()?.querySelector('[data-gen-entries]');if(!list)return;
    list.innerHTML=entries.filter(item=>item.inputMode!=='manual_frame').map((item,i)=>'<article class="card" data-entry="'+item.id+'"><div class="toolbar"><strong>Vídeo '+(i+1)+' · '+e(item.file.name)+'</strong><button type="button" class="btn" data-remove="'+item.id+'" '+(busy?'disabled':'')+'>Remover</button></div><video controls playsinline preload="metadata" src="'+e(item.url)+'" style="max-width:100%;max-height:230px;margin:12px 0"></video><label>Modelo<select data-model="'+item.id+'" '+(busy||item.locked?'disabled':'')+'><option value="">Escolha a modelo</option>'+characters.map(c=>'<option value="'+e(c.id)+'" '+(item.character===c.id?'selected':'')+'>'+e(c.name)+'</option>').join('')+'</select></label>'+(item.error?'<p role="alert">'+e(item.error)+'</p>':'')+'</article>').join('');
    const button=root()?.querySelector('[data-send]');if(button){button.disabled=busy||!entries.some(x=>x.inputMode!=='manual_frame')||readiness?.ready!==true;button.textContent=busy?'Enviando…':'Adicionar à fila';button.setAttribute('aria-busy',String(busy));}
    const input=root()?.querySelector('[data-auto-videos]');if(input)input.disabled=busy;
    drawDraft();
  }
  function phase(job){
    const display=job.production?.genjutsu?.display;
    if(display?.key==='recovering')return 'Prompt · aguardando nova tentativa automática';
    if(display?.label)return display.label;
    const child=job.production,m=job.meta||{},state=child?.genjutsu;
    if(child?.result_video_id)return child.status==='ready'?'Vídeo pronto':'Vídeo salvo · processamento em andamento';
    if(child?.status==='failed'||job.status==='failed')return 'Precisa de atenção';
    if(child||m.stage==='control_motion'||m.stage==='motion'){
      if(state?.phase==='provider_waiting')return 'Prompt · aguardando nova tentativa automática';
      if(state?.phase==='quota_waiting')return 'Aguardando cota do Gemini';
      if(state?.phase==='generating')return 'Gemini · criando o prompt';
      if(state?.phase==='processing'||state?.phase==='preparing')return 'Gemini · analisando as mídias';
      if(state?.providerStatus==='SUCCESS')return 'RunningHub concluiu · aguardando vídeo de saída';
      if(state?.providerPending)return 'Aguardando vaga no RunningHub';
      if(child?.status==='uploading')return 'Enviando ao RunningHub';
      if(child?.status==='running')return 'VYSSEA · gerando vídeo';
      if(child?.status==='queued')return 'Na fila da RunningHub';
      return state?.phase==='complete'?'Prompt pronto · aguardando vaga':'Aguardando análise do Gemini';
    }
    if(m.stage==='upscale')return job.status==='waiting'?'Na fila do Upscale':'Preparando foto · Upscale';
    if(m.stage==='face_swap')return job.status==='waiting'?'Na fila do Face Swap':'Preparando foto · Face Swap';
    if(m.stage==='frame_ready')return 'Frame pronto · aguardando a fila';
    return 'Preparando envio';
  }
  function workflowStep(job){
    const child=job.production, state=child?.genjutsu, display=state?.display;
    if(child?.result_video_id||display?.key==='complete'||child?.status==='ready')return 4;
    if(display?.key==='capturing'||state?.providerStatus==='SUCCESS')return 4;
    if(display?.key==='running'||child?.status==='running'||state?.providerStatus==='RUNNING'||child?.execution_confirmed)return 3;
    if(['video_waiting','uploading','provider_queued'].includes(display?.key)||
      state?.phase==='complete'||['uploading','queued'].includes(child?.status))return 2;
    return child||['motion','control_motion','frame_ready'].includes(job.meta?.stage)?1:0;
  }
  function workflowMarkup(step,complete,active,halted){
    const labels=['Envio','Prompt','Fila','Geração','Vídeo'];
    return '<ol class="genjutsu-workflow" aria-label="Etapas do VYSSEA">'+labels.map((label,index)=>{
      const current=!complete&&index===step;
      const state=complete||index<step?'done':current?(halted?'halted':'current'):'pending';
      return '<li data-step-state="'+state+'"'+(current?' aria-current="step"':'')+'><span class="genjutsu-segment'+(current&&active?' moving':'')+'" aria-hidden="true"></span><span>'+label+'</span></li>';
    }).join('')+'</ol>';
  }
  function retryMarkup(job){
    const p=job.production,d=p?.genjutsu?.display;
    const waiting=d?d.key==='recovering':p?.status==='motion_waiting'&&['provider_waiting','quota_waiting'].includes(p?.genjutsu?.phase);
    const at=Date.parse(d?.retryAt||p?.genjutsu?.retryAt||'');
    return waiting&&Number.isFinite(at)?'<small class="genjutsu-retry" data-gen-retry="'+at+'"></small>':'';
  }
  function elapsedMarkup(job,terminal){
    const p=job.production,d=p?.genjutsu?.display;
    const start=Date.parse(d?.executionStartedAt||p?.started_at),end=Date.parse(d?.completedAt||p?.completed_at);
    const execution=(d?.executionConfirmed??p?.execution_confirmed)&&Number.isFinite(start);
    const clock=execution?'<span class="genjutsu-elapsed" data-gen-start="'+start+'" data-gen-end="'+(Number.isFinite(end)?end:0)+'" data-gen-done="'+(terminal?'1':'0')+'"></span>':
      '';
    const wait=Date.parse(d?.waitingStartedAt||p?.created_at||job.created_at),waitEnd=Date.parse(d?.waitingEndedAt||(execution?p?.started_at:null)||(terminal?(p?.completed_at||job.completed_at||p?.updated_at||job.updated_at):null));
    return clock+(Number.isFinite(wait)?'<span class="genjutsu-wait" data-gen-wait="'+wait+'" data-gen-wait-end="'+(Number.isFinite(waitEnd)?waitEnd:0)+'">Espera · 00:00</span>':'');
  }
  function tickElapsed(){
    if(!active()||document.hidden)return;
    const format=seconds=>{const h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60;return (h?String(h).padStart(2,'0')+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');};
    for(const el of root()?.querySelectorAll?.('[data-gen-retry]')||[]){
      const seconds=Math.max(0,Math.ceil((Number(el.dataset.genRetry)-Date.now())/1000));
      el.textContent=seconds?'Próxima tentativa do prompt em '+format(seconds):'Retomada do prompt pendente · aguardando o servidor';
    }
    for(const el of root()?.querySelectorAll?.('[data-gen-node-start]')||[])el.textContent='Tempo observado no nó · '+format(Math.max(0,Math.floor(((Number(el.dataset.genNodeEnd)||Date.now())-Number(el.dataset.genNodeStart))/1000)));
    for(const el of root()?.querySelectorAll?.('[data-gen-wait]')||[])el.textContent='Espera · '+format(Math.max(0,Math.floor(((Number(el.dataset.genWaitEnd)||Date.now())-Number(el.dataset.genWait))/1000)));
    for(const el of root()?.querySelectorAll?.('[data-gen-start]')||[]){
      const seconds=Math.max(0,Math.floor(((Number(el.dataset.genEnd)||Date.now())-Number(el.dataset.genStart))/1000));
      const h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60;
      el.textContent=(el.dataset.genDone==='1'?'Tempo total · ':'Decorrido · ')+(h?String(h).padStart(2,'0')+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');
    }
  }
  function canRetry(job){
    const child=job.production;
    return !job.meta?.dispatch_uncertain&&(job.meta?.stage==='control_motion'
      ?child?.status==='failed'&&child.genjutsu?.canRetry
      :job.status==='failed'&&job.meta?.provider_failed);
  }
  function pipelineProgressMarkup(job,live){
    const child=job.production,raw=child?child.progress:job.progress;
    if(!live||raw==null||raw===''||typeof raw==='boolean')return '';
    const percent=Number(raw);
    if(!Number.isFinite(percent)||percent<0||percent>100)return '';
    const rounded=Math.round(percent);
    return '<div class="genjutsu-pipeline-progress" style="display:grid!important;gap:5px!important;width:100%;min-width:0;box-sizing:border-box;margin:7px 0">'+
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:5px;flex-wrap:wrap"><span style="font-size:11px!important;color:#bdc4cf!important">Etapas internas do Cloudent</span><strong style="font-size:18px!important;line-height:1.2;color:#eceff5!important;font-variant-numeric:tabular-nums">'+rounded+'%</strong></div>'+
      '<div class="production-progress genjutsu-track" style="height:8px!important;width:100%!important;min-width:0;margin:0!important;background:#323840!important" role="progressbar" aria-label="Progresso por etapas do CloudentFlow (não é o percentual real do nó)" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+rounded+'"><i style="width:'+rounded+'%;background:#79d7b4!important"></i></div></div>';
  }
  function providerMonitorModel(job, now=Date.now()){
    const child=job?.production, state=child?.genjutsu, taskId=String(child?.runninghub_task_id||'');
    if(!taskId)return null;
    const raw=String(state?.providerStatus||'').toUpperCase();
    const status=({QUEUED:'Na fila',RUNNING:'Em execução',SUCCESS:'Concluído',FAILED:'Falhou',CANCELED:'Cancelado',CANCELLED:'Cancelado'})[raw]||'Sem confirmação';
    const terminal=['SUCCESS','FAILED','CANCELED','CANCELLED'].includes(raw);
    const t=state?.telemetry?.taskId===taskId?state.telemetry:null;
    const observed=Date.parse(t?.observedAt||'');
    const fresh=Number.isFinite(observed)&&observed<=now+5000&&now-observed<90000;
    const active=raw==='RUNNING'&&child.status==='running';
    const validId=v=>/^[A-Za-z0-9_.:-]{1,64}$/.test(String(v??''));
    const current=t?.current&&validId(t.current.id)?t.current:null;
    const progress=current&&Number.isFinite(current.value)&&Number.isFinite(current.max)&&current.max>0&&current.value>=0&&current.value<=current.max;
    const history=(Array.isArray(t?.history)?t.history:[]).filter(n=>n&&validId(n.id)).slice(-40).reverse();
    const started=Date.parse(current?.startedAt||'');
    return {status,terminal,active,fresh,current,progress:!!progress&&active&&fresh,observed:Number.isFinite(observed)?observed:null,
      started:Number.isFinite(started)&&started<=now?started:null,history,
      availability:!t||!Number.isFinite(observed)?'Sem eventos oficiais de nós':active&&fresh&&current?'Recebendo eventos do provedor':terminal?'Histórico da execução':'Última observação (sem atualização recente)'};
  }
  function telemetryMarkup(job){
    const monitor=providerMonitorModel(job);
    if(!monitor)return '';
    const {status,terminal,active,fresh,current,progress,observed,started,history,availability}=monitor;
    const label=current?(active&&fresh?'Nó em execução: ':'Último nó observado: ')+'#'+current.id+(current.name?' · '+current.name:''):'';
    const historyLabel={executed:'Concluído',cached:'Cache',advanced:'Avançou',failed:'Falhou',interrupted:'Interrompido'};
    const detail=history.map(n=>{
      const start=Date.parse(n.startedAt||''),end=Date.parse(n.endedAt||'');
      const elapsed=Number.isFinite(start)&&Number.isFinite(end)&&end>=start?' · '+Math.round((end-start)/1000)+'s':'';
      return '<div style="overflow-wrap:anywhere;margin:4px 0">#'+e(n.id)+(n.name?' · '+e(n.name):'')+' · '+e(historyLabel[n.state]||'Observado')+elapsed+'</div>';
    }).join('');
    const eventTime=observed!==null?new Date(observed).toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';
    return '<section class="genjutsu-node-telemetry" aria-label="Monitor RunningHub" style="display:grid!important;gap:8px!important;font-size:14px!important;line-height:1.4!important;min-width:0;width:100%;box-sizing:border-box;padding:10px 12px;margin:8px 0;border:1px solid #383b41;border-radius:9px;background:#17191d">'+
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><strong style="font-size:13px!important;color:#f1f3f5!important">Monitor RunningHub</strong><small style="font-size:12px!important;color:#d7dce3!important">'+e(status)+'</small></div>'+
      '<small style="font-size:12px!important;color:#c5cbd3!important">'+e(availability)+(eventTime?' · '+e(eventTime):'')+'</small>'+
      (label?'<div style="font-size:15px!important;font-weight:650!important;line-height:1.35!important;color:#f1f3f5!important;overflow-wrap:anywhere">'+e(label)+'</div>':'')+
      (progress?'<div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap"><span style="font-size:23px!important;font-weight:700!important;line-height:1.1!important;color:#eaf5ff!important;font-variant-numeric:tabular-nums">'+Math.round(100*current.value/current.max)+'%</span><span style="font-size:13px!important;color:#cad1d9!important">'+e(current.value)+'/'+e(current.max)+' etapas do nó</span></div><div class="production-progress genjutsu-track" style="height:9px!important;width:100%!important;min-width:0;margin:0!important;background:#323840!important" role="progressbar" aria-label="Progresso real do nó" aria-valuemin="0" aria-valuemax="'+e(current.max)+'" aria-valuenow="'+e(current.value)+'"><i style="width:'+Math.round(100*current.value/current.max)+'%"></i></div>':'')+
      (started!==null&&observed!==null&&observed>=started?'<div style="font-size:13px!important;color:#d7dce3!important;font-variant-numeric:tabular-nums;line-height:1.4!important" data-gen-node-start="'+started+'" data-gen-node-end="'+observed+'">Tempo observado no nó</div>':'')+
      (!current&&active?'<small style="font-size:12px!important;color:#c5cbd3!important">Nó atual e percentual real indisponíveis. O progresso por etapas acima é interno.</small>':'')+
      (history.length?'<details data-gen-node-history style="font-size:13px!important;color:#d7dce3!important"><summary style="font-size:13px!important;cursor:pointer">Histórico de nós ('+history.length+')</summary>'+detail+'</details>':'')+
      '</section>';
  }
  function drawJobs(){
    const section=root(),node=section?.querySelector('[data-gen-jobs]');if(!node)return;
    const visibleJobs=jobs.filter(job=>job.production?.scheduled!==true);
    const count=section.querySelector('[data-gen-count]');if(count)count.textContent=visibleJobs.length+' vídeo(s)';
    const retryAll=section.querySelector('[data-retry-all]');
    if(retryAll){
      const failedCount=visibleJobs.filter(canRetry).length;
      retryAll.hidden=!failedCount&&!retryingAll;retryAll.disabled=retryingAll||!!pendingRetries.size;
      retryAll.textContent=retryingAll?'Retomando…':'Tentar todos novamente ('+failedCount+')';
      retryAll.setAttribute('aria-busy',String(retryingAll));
    }
    const pending=job=>!['ready','failed','cancelled'].includes(job.production?.status||job.status);
    const queueRank=job=>['uploading','queued','running'].includes(job.production?.status||job.status)?0:pending(job)?1:2;
    visibleJobs.sort((a,b)=>queueRank(a)-queueRank(b)||(queueRank(a)===1?String(b.queue_priority_at||b.production?.queue_priority_at||'').localeCompare(String(a.queue_priority_at||a.production?.queue_priority_at||''))||String(a.created_at).localeCompare(String(b.created_at)):0));
    const markup=visibleJobs.map((job,i)=>{
      const child=job.production,hasResult=!!child?.result_video_id,failed=child?.status==='failed'||job.status==='failed';
      const retry=canRetry(job),retrying=pendingRetries.has(job.id);
      const cancelled=job.status==='cancelled'||child?.status==='cancelled';
      const finished=(child?.status||job.status)==='ready'||cancelled;
      const old503=(child?.last_error||job.last_error)==='Gemini recusou a operação (HTTP 503).';
      const uncertain=job.meta?.dispatch_uncertain===true||child?.genjutsu?.dispatchUncertain===true;
      const error=uncertain?'A RunningHub não devolveu o ID da tarefa. Confira o histórico de tarefas antes de reenviar.':old503?'Gemini temporariamente indisponível (503). Seus arquivos foram preservados.':child?.last_error||job.last_error;
      const state=cancelled?'cancelled':failed?'failed':finished?'ready':child?.status==='running'?'running':child?.status==='queued'?'queued':'waiting';
      const label=retrying?'Retomando…':cancelled?'Cancelado':uncertain?'Envio sem confirmação':phase(job);
      const live=!finished&&!failed,d=child?.genjutsu?.display;
      const activity=live&&(d?d.activity:['generating','processing','preparing'].includes(child?.genjutsu?.phase)||['uploading','running'].includes(child?.status||job.status));
      const value=d?.progress,validProgress=live&&value&&Number.isFinite(value.value)&&Number.isFinite(value.max)&&value.max>0&&value.value>=0&&value.value<=value.max;
      const progress=validProgress?Math.round(value.value/value.max*100):null;
      const bar=validProgress?'<div class="production-progress genjutsu-track" role="progressbar" aria-label="Progresso do nó atual" aria-valuemin="0" aria-valuemax="'+value.max+'" aria-valuenow="'+value.value+'"><i style="width:'+progress+'%"></i></div>':'';
      const step=workflowStep(job);
      const detail=validProgress?'<small class="genjutsu-node-progress">'+(value.node!=null?'Nó '+e(value.node)+' · ':'')+value.value+'/'+value.max+'</small>':'';
      const variants=child?.genjutsu?.variants||[];
      const id=e(job.id),n=jobs.length-i,model=job.meta?.character_name||(job.meta?.input_mode==='manual_frame'?'Frame enviado':'Modelo');
      const media=job.media,hasFrame=media?.frame!==false,hasOriginal=media?.original!==false;
      const prioritized=!!(job.queue_priority_at||child?.queue_priority_at);
      const canPrioritize=!finished&&!failed&&!['uploading','queued','running'].includes(child?.status)&&(!child||child.status==='motion_waiting');
      const actions=(canPrioritize?'<button type="button" class="btn" data-priority="'+id+'">'+(prioritized?'Remover prioridade':'Priorizar')+'</button>':'')+
        (hasFrame?'<button type="button" class="btn studio-frame-action" data-frame="'+id+'">Ver frame</button><button type="button" class="btn" hidden data-verified-frame data-download-frame="'+id+'">Baixar frame</button><small data-missing-frame hidden>Frame indisponível</small>':'<small>Frame indisponível</small>')+
        (hasOriginal?'<button type="button" class="btn" data-original="'+id+'">Vídeo original</button><button type="button" class="btn" hidden data-verified-original data-download-original="'+id+'">Baixar vídeo original</button>':'')+
        (failed&&media?.reuseOriginal?'<button type="button" class="btn" hidden data-verified-original data-use-video="'+id+'">Usar vídeo</button>':'')+
        (failed&&media?.reuseFrame?'<button type="button" class="btn" hidden data-verified-frame data-use-frame="'+id+'">Usar frame</button>':'')+
        '<button type="button" class="btn" data-prompt="'+id+'">Visualizar prompt</button>'+
        (child?.status==='ready'?'<button type="button" class="btn" data-trial="'+id+'">Reels Teste</button><button type="button" class="btn" data-bulk="'+id+'">Mandar para lote</button>':'');
      const hidden=queueFilter==='ready'?!hasResult:queueFilter==='running'?(finished||failed):false;
      const generated=child?.completed_at||job.completed_at||job.created_at;
      const filename=job.meta?.source_file_name||job.original_file_name||'Vídeo '+n;
      const compact=hasResult&&state==='ready'&&!uncertain;
      const stem=filename.replace(/\.[a-z0-9]{2,5}$/i,'').replace(/[_]+/g,' ').trim();
      const title=stem&&stem.length<=25&&!/^saveclip|[a-z0-9]{16}/i.test(stem)?stem:'Vídeo #'+String(job.id).slice(0,5).toUpperCase();
      return '<article class="gv3-job genjutsu-card '+(finished?'is-complete':'')+'" '+(hidden?'hidden':'')+' data-studio-state="'+(activity?'active':state==='cancelled'?'failed':state)+'" data-gen-state="'+e(d?.key||state)+'" data-gen-job="'+id+'">'+
        '<header class="gv3-job-header"><div class="gv3-job-identity"><strong class="gv3-job-title" title="'+e(filename)+'"> '+e(title)+'</strong>'+(job.meta?.character_name?'<span class="gv3-mode-tag studio-identity studio-model-tag" data-character="'+e(job.meta?.character_id||'')+'">'+e(model)+'</span>':'')+(prioritized?'<small class="gv3-mode-tag">Prioridade</small>':'')+(child?.scheduled?'<small class="gv3-mode-tag">Agendado</small>':'')+'</div>'+(generated?'<time class="gv3-job-time">'+e(new Date(generated).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}))+'</time>':'')+
        '<details class="genjutsu-more"><summary aria-label="Mais ações de '+e(filename)+'" title="Mais ações">⋯</summary><div class="genjutsu-menu">'+actions+'<button type="button" class="btn danger" data-delete="'+id+'">Excluir</button></div></details></header>'+
        '<div class="gv3-showcase"><div class="gv3-feature"><button type="button" class="production-media-cell" '+(hasResult?'data-preview':'data-original')+'="'+id+'" aria-label="'+(hasResult?'Ver resultado':'Ver vídeo original')+' · Vídeo '+n+'" title="'+e(job.meta?.source_file_name||job.original_file_name)+'"><span class="production-media-preview-shell" '+(hasFrame||hasResult?'data-job-media="'+id+'"':'data-thumb-unavailable')+'><span class="genjutsu-preview-placeholder">'+(hasFrame||hasResult?'▶':'Sem prévia')+'</span></span></button></div>'+
        '<div class="gv3-showcase-controls"><div class="production-job-state">'+
        '<span class="production-status '+state+'" role="status">'+(activity?'<i class="genjutsu-activity" aria-hidden="true"></i>':'')+e(label)+'</span>'+
        (compact?'':workflowMarkup(step,finished&&!cancelled,activity&&!validProgress,failed||cancelled||uncertain)+pipelineProgressMarkup(job,live&&!uncertain)+bar+detail+telemetryMarkup(job))+retryMarkup(job)+
        '<div class="genjutsu-times">'+elapsedMarkup(job,finished||failed)+'</div>'+
        (error?'<em role="alert" title="'+e(error)+'">'+e(error)+'</em>':'')+'</div>'+
        '<div class="production-job-actions gv3-primary-actions"'+(hasResult||retry||variants.length?'':' hidden')+'>'+
        (variants.length?variants.map(fps=>'<div class="vyssea-output"><b>'+fps+' fps</b><button type="button" class="btn primary" data-preview="'+id+'" data-fps="'+fps+'" aria-label="Ver '+fps+' fps">Ver</button><button type="button" class="btn" data-download="'+id+'" data-fps="'+fps+'" aria-label="Baixar '+fps+' fps">Baixar</button></div>').join(''):hasResult?'<button type="button" class="btn primary" data-preview="'+id+'">Ver vídeo</button><button type="button" class="btn" data-download="'+id+'">Baixar</button>':'')+
        (hasResult?'<button type="button" class="btn" data-calendar="'+id+'"'+(child.status==='ready'?'':' disabled aria-describedby="gen-calendar-wait-'+id+'"')+'>'+(variants.length?'Agendar 30 fps':'Agendar')+'</button>'+(child.status==='ready'?'':'<small id="gen-calendar-wait-'+id+'" role="status">O agendamento será liberado quando a finalização da task terminar.</small>'):'')+
        (retry?'<button type="button" class="btn" data-retry="'+id+'"'+(retrying?' disabled aria-busy="true"':'')+'>'+(retrying?'Retomando…':'Tentar novamente')+'</button>':'')+
        '</div></div></div></article>';
    }).join('')||'<div class="production-empty"><b>Nenhum vídeo na fila</b><small>Adicione um vídeo e uma foto em Nova geração.</small></div>';
    if(markup===jobsMarkup&&node.innerHTML)return;
    const expandedHistory=new Set([...node.querySelectorAll?.('[data-gen-node-history][open]')||[]].map(el=>el.closest?.('[data-gen-job]')?.dataset.genJob));
    const openMenu=node.querySelector?.('.genjutsu-more[open]')?.closest?.('[data-gen-job]')?.dataset.genJob;
    jobsMarkup=markup;previewObserver?.disconnect();node.innerHTML=markup;
    for(const row of node.querySelectorAll?.('[data-gen-job]')||[])if(expandedHistory.has(row.dataset.genJob)){const h=row.querySelector('[data-gen-node-history]');if(h)h.open=true;}
    tickElapsed();
    if(openMenu){const details=node.querySelector?.('[data-gen-job="'+openMenu+'"] .genjutsu-more');if(details)details.open=true;}
    for(const row of node.querySelectorAll?.('[data-gen-job]')||[])if(pendingActions.has(row.dataset.genJob))for(const button of row.querySelectorAll('button')){button.disabled=true;button.setAttribute('aria-busy','true');}
    const targets=node.querySelectorAll?.('[data-job-media]')||[];
    if(typeof IntersectionObserver!=='undefined'){
      previewObserver=new IntersectionObserver(items=>{for(const item of items)if(item.isIntersecting){previewObserver.unobserve(item.target);loadPreviews(item.target);}},{rootMargin:'100px'});
      targets.forEach(target=>previewObserver.observe(target));
    }else [...targets].slice(0,6).forEach(loadPreviews);
  }

  const verifiedMedia=(id,kind)=>cloudFetch('?resource=image-pipeline-preview&id='+encodeURIComponent(id)+'&verified=1'+(kind==='original'?'&kind=original':''));
  async function verifyMenu(menu){
    const id=menu.closest('[data-gen-job]')?.dataset.genJob,rev=revision;
    if(!menu.open||!id||verifiedMenus.has(menu))return;
    verifiedMenus.add(menu);
    for(const kind of ['frame','original']){
      const buttons=menu.querySelectorAll('[data-verified-'+kind+']');
      if(!buttons.length)continue;
      try{
        const result=await verifiedMedia(id,kind);
        if(rev!==revision||!menu.isConnected)return;
        for(const button of buttons)button.hidden=!(button.dataset.downloadFrame||button.dataset.downloadOriginal||result.reusable);
      }catch(error){
        if(rev!==revision||!menu.isConnected)return;
        const missing=menu.querySelector('[data-missing-frame]');
        if(kind==='frame'&&missing&&error.message==='Frame indisponível.')missing.hidden=false;
        else if(error.message!=='Vídeo original indisponível.')verifiedMenus.delete(menu);
      }
    }
  }

  function previewURL(id,kind='frame',fps=''){
    const job=jobs.find(j=>j.id===id),stamp=job?.meta?.upscale_result?.path||job?.meta?.face_swap_result?.path||job?.frame_storage_path||'';
    const key=id+':'+kind+fps+':'+(kind==='result'?job?.production?.result_video_id:stamp);let cached=previewCache.get(key);
    if(!cached||cached.expires<Date.now()){
      const path=kind==='result'?'?resource=image-pipeline-result&workflow=genjutsu&id='+encodeURIComponent(job?.production?.id||id)+(fps?'&fps='+fps:'')
        :'?resource=image-pipeline-preview&id='+encodeURIComponent(id)+(kind==='original'?'&kind=original':kind==='verified-frame'?'&verified=1':'');
      cached={expires:Date.now()+15*60*1000,promise:cloudFetch(path,{signal:AbortSignal.timeout(15000)})};
      previewCache.set(key,cached);const entry=cached;
      cached.promise.catch(()=>{if(previewCache.get(key)===entry)previewCache.delete(key);});
    }return cached.promise;
  }
  async function loadPreviews(target){
    const uid=owner,rev=revision,id=target.dataset.jobMedia;
    if(!id)return;
    const current=()=>uid===cloudSession?.user?.id&&rev===revision&&target.isConnected;
    const unavailable=()=>{
      if(!current())return;
      target.setAttribute('data-thumb-unavailable','');
      const fallback=document.createElement('span');
      fallback.className='genjutsu-preview-placeholder';
      fallback.textContent='Sem prévia';
      target.replaceChildren(fallback);
      target.title='Nenhum frame pôde ser carregado. Toque no vídeo para abrir a mídia disponível.';
    };
    async function render(kind){
      if(!current())return;
      try{
        const result=await previewURL(id,kind);
        if(!current())return;
        const img=document.createElement('img');
        img.alt='';img.loading='lazy';
        img.style.cssText='display:block;width:100%;height:100%;object-fit:contain';
        img.addEventListener('error',()=>{
          if(!current())return;
          img.hidden=true;
          if(kind==='verified-frame')unavailable();
          else void render('verified-frame');
        },{once:true});
        img.src=result.url;
        target.querySelector('.genjutsu-preview-placeholder, img')?.replaceWith(img);
      }catch{
        if(kind==='verified-frame')unavailable();
        else await render('verified-frame');
      }
    }
    const job=jobs.find(j=>j.id===id);
    if(job?.production?.result_video_id){
      try{
        const [output,poster]=await Promise.all([
          previewURL(id,'result'),
          job.media?.frame===false?null:previewURL(id,'frame').catch(()=>null)
        ]);
        if(!current())return;
        const video=document.createElement('video');video.playsInline=true;video.preload='metadata';video.className='gv3-featured-video';video.setAttribute('aria-hidden','true');
        if(poster?.url)video.poster=poster.url;
        video.addEventListener('error',unavailable,{once:true});
        video.src=output.url;target.replaceChildren(video);return;
      }catch{
        if(job.media?.frame===false){unavailable();return;}
      }
    }
    await render('frame');
  }

  async function showMedia(id,kind,fps=''){
    const uid=owner,rev=revision,seq=++mediaRevision,host=document.getElementById('modalHost');if(!host)return;
    closeModal();
    const title={result:'Resultado VYSSEA'+(fps?' · '+fps+' fps':''),original:'Vídeo original',frame:'Frame / personagem',prompt:'Prompt gerado · somente leitura'}[kind];
    host.innerHTML='<dialog id="vysseaViewer" class="modal" data-gen-modal role="dialog" aria-modal="true" aria-label="'+title+'"><div class="viewer-panel"><div class="viewer-bar"><b>'+title+'</b><button type="button" class="btn" data-gen-close>Fechar</button></div><div data-gen-canvas role="status" aria-live="polite">Carregando prévia…</div></div></dialog>';
    const modal=host.querySelector('[data-gen-modal]'),canvas=modal.querySelector('[data-gen-canvas]'),button=modal.querySelector('[data-gen-close]');
    modal.mediaController=new AbortController();
    const dismiss=()=>{if(modal.isConnected)closeModal();};
    modal.oncancel=event=>{event.preventDefault();dismiss();};
    modal.showModal();
    modal.onclick=event=>{if(event.target===modal||event.target.closest('[data-gen-close]'))dismiss();};
    modal.onkeydown=event=>{
      if(event.key==='Escape'){event.preventDefault();dismiss();}
      if(event.key==='Tab'){
        const focusable=[...modal.querySelectorAll('button,video[controls],a[href]')];
        if(event.shiftKey&&document.activeElement===focusable[0]){event.preventDefault();focusable.at(-1)?.focus();}
        else if(!event.shiftKey&&document.activeElement===focusable.at(-1)){event.preventDefault();focusable[0]?.focus();}
      }
    };
    button.focus();
    try{
      const result=kind==='prompt'?await cloudFetch('?resource=image-pipeline-prompt&id='+encodeURIComponent(id)):await previewURL(id,kind,fps);
      if(uid!==cloudSession?.user?.id||rev!==revision||seq!==mediaRevision||!modal.isConnected||modal.mediaController.signal.aborted||!active())return;
      if(kind==='prompt'){
        if(result.source==='manual')modal.querySelector('.viewer-bar b')?.replaceChildren('Prompt manual · somente leitura');
        const text=document.createElement('pre');text.className='genjutsu-prompt-text';text.textContent=result.prompt;canvas.removeAttribute('role');canvas.replaceChildren(text);return;
      }
      const media=document.createElement(kind==='frame'?'img':'video');
      if(kind==='frame')media.alt='Frame da personagem';else{media.controls=true;media.playsInline=true;media.preload='metadata';media.setAttribute('aria-label',title);}
      media.addEventListener('error',()=>{
        if(kind==='result')previewCache.delete(id+':result:'+jobs.find(j=>j.id===id)?.production?.result_video_id);
        if(modal.isConnected)canvas.textContent='Não foi possível abrir a prévia. Feche e tente novamente.';
      },{once:true});
      media.src=result.url;canvas.removeAttribute('role');canvas.replaceChildren(media);if(kind!=='frame')media.play()?.catch(()=>{});
    }catch(error){if(uid===cloudSession?.user?.id&&rev===revision&&seq===mediaRevision&&modal.isConnected)canvas.textContent=error.message||'Não foi possível abrir a prévia.';}
  }
  async function showStudioResult(id){
    const dock=root()?.querySelector('.studio-gen-result');
    if(!dock||!window.matchMedia?.('(min-width: 1100px)').matches)return showMedia(id,'result');
    const job=jobs.find(item=>item.id===id);
    if(!job?.production?.result_video_id)return;
    const seq=++mediaRevision,uid=owner,rev=revision;
    const current=()=>dock.isConnected&&seq===mediaRevision&&uid===cloudSession?.user?.id&&rev===revision&&active();
    dock.hidden=false;
    dock.innerHTML='<div class="studio-result-head"><h3>Vídeo '+(jobs.length-jobs.indexOf(job))+'</h3></div>'+
      '<div class="studio-result-canvas" data-gen-dock-media role="status">Carregando prévia…</div>'+
      '<div class="studio-result-actions"><button class="btn" data-download="'+e(id)+'">Baixar</button>'+
      '<button class="btn primary" data-calendar="'+e(id)+'"'+(job.production.status==='ready'?'':' disabled')+'>Adicionar ao calendário</button>'+(job.production.status==='ready'?'':'<small role="status">O agendamento será liberado quando a finalização da task terminar.</small>')+'</div>';
    const canvas=dock.querySelector('[data-gen-dock-media]');
    try{
      const result=await previewURL(id,'result');
      if(!current())return;
      const video=document.createElement('video');
      video.controls=true;video.playsInline=true;video.preload='metadata';
      video.setAttribute('aria-label','Vídeo final');
      video.addEventListener('error',()=>{if(current())canvas.textContent='Prévia indisponível. Tente abrir o resultado novamente.';},{once:true});
      canvas.removeAttribute('role');canvas.replaceChildren(video);video.src=result.url;
    }catch(error){if(current())canvas.textContent=error.message||'Não foi possível abrir a prévia.';}
  }
  async function refresh(afterMutation=false){
    reset();if(!owner||!active())return;
    if(loading){if(afterMutation)refreshAgain=true;return;}
    loading=true;const uid=owner,rev=revision,queueRev=jobsRevision;
    let queueLoaded=false;
    try{
      const result=await cloudFetch('?resource=image-pipeline&workflow=genjutsu');
      if(uid!==cloudSession?.user?.id||rev!==revision)return;
      queueLoaded=true;
      if(readingFailed){readingFailed=false;message('',true);nextRefresh=0;}
      if(queueRev===jobsRevision){jobs=(result.jobs||[]).filter(j=>j.meta?.video_workflow?.key==='genjutsu');drawJobs();}
      if(!characters.length){const r=await cloudFetch('?resource=image-pipeline-characters&metadata=1');if(uid!==cloudSession?.user?.id||rev!==revision)return;characters=(r.characters||[]).map(c=>({id:c.id,name:c.name}));drawEntries();}
      if(!fixedModels.length){const r=await cloudFetch('?resource=image-pipeline-genjutsu-models');if(uid!==cloudSession?.user?.id||rev!==revision)return;fixedModels=r.models||[];drawDraft();}
      if(Date.now()-lastCheck>60000){
        const status=await cloudFetch('?resource=genjutsu-readiness',{signal:AbortSignal.timeout(20000)});
        if(uid!==cloudSession?.user?.id||rev!==revision)return;
        const limit=root()?.querySelector('[data-gen-prompt-limit]');if(limit)limit.value=String(status.queue?.promptConcurrency||1);readiness=status.active?status.readiness:null;lastCheck=Date.now();
        const label=root()?.querySelector('[data-gen-config]');if(label)label.textContent=readiness?.ready?(status.queue?.promptConcurrency===1?'LLM conectada · fila serial · 1 vídeo por vez':'LLM conectada · Ultra 84 GB · até 2 vídeos · prompts independentes'):readiness?.runninghub?.available?'RunningHub disponível · use um prompt manual enquanto o Gemini estiver indisponível.':'Confira a chave e o acesso ao workflow em Configurações → Chaves de API → RunningHub.';drawEntries();
      }
    }catch(error){
      if(uid===cloudSession?.user?.id&&rev===revision){
        const reconnecting=!queueLoaded&&(error.status===503||error.status===502||error.status===504||error.name==='TypeError');
        if(reconnecting){readingFailed=true;nextRefresh=Date.now()+20000;}
        message(reconnecting?'Conexão instável. Mostrando a última fila carregada e tentando reconectar.':error.message,true);
      }
    }
    finally{if(rev===revision){loading=false;if(refreshAgain){refreshAgain=false;void refresh();}}}
  }
  async function duration(entry){
    if(entry.duration)return entry.duration;
    entry.duration=await new Promise((resolve,reject)=>{
      const video=document.createElement('video');let done=false;
      const finish=(error)=>{if(done)return;done=true;clearTimeout(timeout);video.removeAttribute('src');video.load();error?reject(error):resolve(value);};let value;
      const timeout=setTimeout(()=>finish(new Error('Não consegui ler a duração do vídeo.')),15000);
      video.onloadedmetadata=()=>{value=video.duration;finish(Number.isFinite(value)&&value>0?null:new Error('Vídeo com duração inválida.'));};
      video.onerror=()=>finish(new Error('Não consegui abrir o vídeo.'));video.preload='metadata';video.src=entry.url;
    });return entry.duration;
  }
  async function send(onlyEntry){
    reset();if(busy||!(onlyEntry||entries.length)||!canSend(onlyEntry))return;
    const pending=onlyEntry?[onlyEntry]:entries.filter(x=>x.inputMode!=='manual_frame');
    if(pending.some(x=>x.inputMode!=='manual_frame'&&!x.character)){message('Escolha a modelo de cada vídeo.',true);return;}
    busy=true;drawEntries();const uid=owner,rev=revision;message('',true);
    try{
      for(const entry of pending){
        try{
          if(uid!==cloudSession?.user?.id||rev!==revision)throw new Error('Sessão alterada.');
          entry.locked=true;drawEntries();message('Preparando '+entry.file.name+'…');
          const seconds=await duration(entry);
          if(seconds>15)throw new Error('O VYSSEA aceita vídeos de até 15 segundos.');
          if(entry.inputMode==='manual_frame'&&!entry.frame)throw new Error('Escolha o frame da personagem.');
          const frame=entry.frame||(entry.autoFrame??=new File([await extractFirstFrameBlob(entry.url,{skipBlank:true})],'primeiro-frame.jpg',{type:'image/jpeg'}));
          if(uid!==cloudSession?.user?.id||rev!==revision)throw new Error('Sessão alterada.');
          const describe=file=>({name:file.name,type:file.type,size:file.size});
          const ticket=await request('image-pipeline-ticket',{source:'face_swap_natural',job_id:entry.id,...(entry.inputMode==='manual_frame'?{input_mode:'manual_frame',manual_prompt:entry.manualPrompt||undefined,reuse:entry.reuse,...(entry.fixedModel?{model_key:entry.fixedModel.key,photo_id:entry.fixedModel.photo_id}:{})}:{character_id:entry.character}),workflow_key:'genjutsu',duration_seconds:seconds,original:describe(entry.file),reference:describe(frame)});
          if(!ticket.registered){if(!entry.reuse?.original)await uploadFaceSwapPart(ticket.original,entry.file,()=>{});if(ticket.reference&&!entry.reuse?.reference)await uploadFaceSwapPart(ticket.reference,frame,()=>{});if(uid!==cloudSession?.user?.id||rev!==revision)throw new Error('Sessão alterada.');await request('image-pipeline-complete',{job_id:entry.id});}
          if(uid!==cloudSession?.user?.id||rev!==revision)break;
          entries=entries.filter(x=>x!==entry);URL.revokeObjectURL(entry.url);
          if(draft===entry){if(draft.frameUrl)URL.revokeObjectURL(draft.frameUrl);draft={};}
          message(entry.inputMode==='manual_frame'?'Envio confirmado · VYSSEA.':'Envio confirmado · Face Swap → VYSSEA.');
        }catch(error){entry.error=error.message;message(error.message,true);if(uid!==cloudSession?.user?.id||rev!==revision)break;}
      }
    }finally{busy=false;drawEntries();await refresh(true);}
  }
  function setDraftMedia(kind,file,url,reused){
    const video=kind==='video',key=video?'url':'frameUrl',part=video?'original':'reference';
    if(draft[key]?.startsWith('blob:'))URL.revokeObjectURL(draft[key]);
    draft[video?'file':'frame']=file;draft[key]=url;
    if(draft.reuse)delete draft.reuse[part];
    if(reused)(draft.reuse||={})[part]=reused;
    if(video){delete draft.duration;delete draft.autoFrame;}
    delete draft.error;
    drawDraft();
  }
  async function downloadMedia(address,name,stillCurrent){
    const response=await fetch(address);
    if(!response.ok)throw new Error('Não foi possível baixar o arquivo.');
    const blob=await response.blob();if(!stillCurrent())return;
    const url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  async function retryJobs(ids,all=false){
    if(!ids.length||retryingAll||ids.some(id=>pendingRetries.has(id)||pendingActions.has(id)))return;
    const rev=revision;retryingAll=all;
    ids.forEach(id=>pendingRetries.add(id));drawJobs();message('',true);
    message(all?'Retomando '+ids.length+' vídeos…':'Retomando vídeo…');
    try{
      const result=all?await request('image-pipeline-retry-genjutsu',{ids},'PATCH')
        :await request('image-pipeline-retry',{id:ids[0]},'PATCH');
      if(rev!==revision||owner!==cloudSession?.user?.id)return;
      const results=all?result.results:[{id:ids[0],...result}];
      const confirmed=new Set(results.filter(r=>r.ok).map(r=>r.id));
      const failures=results.filter(r=>!r.ok);
      if(confirmed.size){
        jobsRevision++;
        jobs=jobs.map(j=>{
          if(!confirmed.has(j.id)||!canRetry(j))return j;
          const production=j.production;
          return {...j,status:'waiting',last_error:null,meta:{...j.meta,provider_failed:false},
            production:j.meta.stage==='control_motion'?{...production,status:'motion_waiting',last_error:null,
              genjutsu:{display:{key:'waiting',label:'Na fila para nova tentativa'}}}:production};
        });
      }
      message(confirmed.size?(all?confirmed.size+' de '+ids.length+' vídeos voltaram à fila.':'Vídeo voltou à fila.'):'');
      if(failures.length)message(failures.map(f=>f.user_message||f.error).filter(Boolean).filter((value,index,items)=>items.indexOf(value)===index).join(' ')||'Não foi possível retomar os vídeos.',true);
      void refresh(true);
    }catch(error){if(rev===revision){message('');message(error.message,true);}}
    finally{if(rev===revision){retryingAll=false;ids.forEach(id=>pendingRetries.delete(id));drawJobs();}}
  }
  function confirmDelete(button){
    const id=button.dataset.delete,job=jobs.find(job=>job.id===id),uid=owner,rev=revision;
    if(!job||pendingActions.has(id)||pendingRetries.has(id))return;
    const host=document.getElementById('modalHost');if(!host)return;
    const menu=button.closest?.('.genjutsu-more');if(menu)menu.open=false;
    closeModal();
    host.innerHTML='<div class="modal gen-delete-confirm" data-gen-modal role="dialog" aria-modal="true" aria-label="Excluir produção"><div class="modal-box"><div class="modal-head"><b>Excluir produção?</b></div><div class="gen-delete-copy"><p>O card sairá da fila. Os arquivos e agendamentos serão preservados. Tarefas remotas em andamento continuam sendo reconciliadas.</p><p data-gen-delete-message role="status" aria-live="polite"></p></div><div class="toolbar"><button type="button" class="btn" data-gen-close>Voltar</button><button type="button" class="btn danger" data-confirm-delete>Excluir produção</button></div></div></div>';
    const modal=host.querySelector('[data-gen-modal]'),status=modal.querySelector('[data-gen-delete-message]');
    const confirmButton=modal.querySelector('[data-confirm-delete]'),back=modal.querySelector('[data-gen-close]');
    let submitting=false;
    const current=()=>uid===cloudSession?.user?.id&&uid===owner&&rev===revision&&active();
    modal.onclick=async event=>{
      if(submitting)return;
      if(event.target===modal||event.target.closest('[data-gen-close]')){closeModal();return;}
      if(!event.target.closest('[data-confirm-delete]'))return;
      if(!current()||!jobs.some(job=>job.id===id)){closeModal();return;}
      submitting=true;pendingActions.add(id);confirmButton.disabled=true;back.disabled=true;
      confirmButton.textContent='Excluindo…';status.textContent='Aguardando confirmação do servidor…';message('',true);
      try{
        const result=await request('image-pipeline-job',{id},'DELETE');
        if(!current())return;
        if(!result?.ok)throw new Error(result?.user_message||result?.error||'Não foi possível confirmar a exclusão.');
        if(result.confirmation_pending)message('Exclusão pendente: aguardando confirmação do encerramento no RunningHub.');
        else {jobs=jobs.filter(job=>job.id!==id);jobsRevision++;drawJobs();message('Produção excluída.');}
        if(modal.isConnected)closeModal();
        void refresh(true);
      }catch(error){
        if(current()){status.textContent=error.message;message(error.message,true);}
      }finally{
        if(rev===revision){pendingActions.delete(id);submitting=false;confirmButton.disabled=false;back.disabled=false;confirmButton.textContent='Excluir produção';}
      }
    };
    modal.onkeydown=event=>{
      if(event.key==='Escape'){event.preventDefault();if(!submitting)closeModal();}
      if(event.key==='Tab'){
        const controls=[...modal.querySelectorAll('button')].filter(el=>!el.disabled);
        if(!controls.length){event.preventDefault();return;}
        if(event.shiftKey&&document.activeElement===controls[0]){event.preventDefault();controls.at(-1)?.focus();}
        else if(!event.shiftKey&&document.activeElement===controls.at(-1)){event.preventDefault();controls[0]?.focus();}
      }
    };
    back?.focus();
  }
  async function action(button){
    if(button.dataset.delete)return confirmDelete(button);
    const menu=button.closest?.('.genjutsu-more');if(menu)menu.open=false;
    const id=button.dataset.preview||button.dataset.original||button.dataset.frame||button.dataset.prompt||button.dataset.download||button.dataset.downloadFrame||button.dataset.downloadOriginal||button.dataset.useVideo||button.dataset.useFrame||button.dataset.calendar||button.dataset.trial||button.dataset.bulk||button.dataset.retry||button.dataset.stop||button.dataset.priority||button.dataset.delete;
    if(!id||pendingActions.has(id)||pendingRetries.has(id))return;
    if(button.dataset.retry)return retryJobs([id]);
    pendingActions.add(id);
    // Keep media and icon children intact: setting textContent even to the old
    // text destroys the thumbnail's img/video and preview shell.
    const label=button.textContent,busyLabel=button.dataset.download?'Baixando…':button.dataset.calendar?'Abrindo…':button.dataset.stop?'Parando…':null;
    button.disabled=true;button.setAttribute('aria-busy','true');const uid=owner,rev=revision;
    if(busyLabel!==null&&!button.classList.contains?.('production-media-cell'))button.textContent=busyLabel;
    try{
      if(button.dataset.downloadFrame||button.dataset.downloadOriginal||button.dataset.useVideo||button.dataset.useFrame){
        const reuse=!!(button.dataset.useVideo||button.dataset.useFrame),video=!!(button.dataset.downloadOriginal||button.dataset.useVideo);
        if(reuse&&(busy||draft.locked))throw new Error('Finalize ou limpe o envio atual para reutilizar outro arquivo.');
        const stillCurrent=()=>uid===cloudSession?.user?.id&&rev===revision&&active();
        const result=await verifiedMedia(id,video?'original':'frame');
        if(!stillCurrent())return;
        if(!reuse){await downloadMedia(result.url,result.name,stillCurrent);return;}
        if(busy||draft.locked)return;
        if(!result.reusable)throw new Error('Este arquivo está disponível para download.');
        setDraftMedia(video?'video':'frame',{name:result.name,type:result.mime,size:result.size},result.url,{id,asset:result.asset});
        if(video&&Number.isFinite(result.duration)&&result.duration>0)draft.duration=result.duration;
        const form=root()?.querySelector('.studio-v2-upload');if(form)form.open=true;
        root()?.querySelector('.genjutsu-upload-workspace')?.scrollIntoView?.({block:'nearest'});
        message(video?'Vídeo original preenchido no formulário.':'Frame preenchido no formulário.');
        return;
      }
      if(button.dataset.preview){
        if(button.dataset.fps)await showMedia(id,'result',button.dataset.fps);
        else await showStudioResult(id);
        return;
      }
      if(button.dataset.original||button.dataset.frame||button.dataset.prompt){await showMedia(id,button.dataset.prompt?'prompt':button.dataset.original?'original':'frame');return;}
      if(button.dataset.priority){
        const job=jobs.find(j=>j.id===id),prioritized=!!(job?.queue_priority_at||job?.production?.queue_priority_at);
        await request('image-pipeline-priority',{id,prioritized:!prioritized},'PATCH');
        message(prioritized?'Prioridade removida.':'Prioridade salva. A geração atual continuará normalmente.');
      }
      else if(button.dataset.calendar){
        const job=jobs.find(j=>j.id===id),production=job?.production;
        if(production)await openProductionScheduleModal(production.id||id,jobs.length-jobs.indexOf(job),production);
        return;
      }
      else if(button.dataset.trial||button.dataset.bulk){
        const job=jobs.find(j=>j.id===id),productionId=job?.production?.id||id;
        await loadProductionData();if(uid!==cloudSession?.user?.id||rev!==revision)return;
        if(button.dataset.trial)await openProductionTrialModal(productionId);
        else await sendProductionResultToBulk(productionId,button);
      }
      else{
        const result=await previewURL(id,'result',button.dataset.fps);if(uid!==cloudSession?.user?.id||rev!==revision)return;
        if(button.dataset.download){
          await downloadMedia(result.url,'vyssea-'+id+(button.dataset.fps?'-'+button.dataset.fps+'fps':'')+'.mp4',()=>uid===cloudSession?.user?.id&&rev===revision);
        }
      }
      await refresh();
    }catch(error){if(uid===cloudSession?.user?.id&&rev===revision)message(error.message,true);}
    finally{
      if(rev===revision){
        pendingActions.delete(id);button.disabled=false;if(busyLabel!==null&&!button.classList.contains?.('production-media-cell'))button.textContent=label;button.removeAttribute('aria-busy');
        for(const row of root()?.querySelectorAll?.('[data-gen-job]')||[])if(row.dataset.genJob===id){
          for(const control of row.querySelectorAll('button[aria-busy="true"]')){control.disabled=false;control.removeAttribute('aria-busy');}
        }
      }
    }
  }

  // Importação exclusivamente local: não chama o provedor, não altera a fila,
  // não executa conteúdo do JSON e não registra um workflow automaticamente.
  let importedWorkflow=null,importReadVersion=0;
  function inspectWorkflowJson(raw){
    if(typeof raw!=='string'||!raw.length||raw.length>8*1024*1024)throw new Error('Escolha um JSON de até 8 MiB.');
    const graph=JSON.parse(raw);
    if(!graph||typeof graph!=='object'||Array.isArray(graph))throw new Error('Formato de workflow inválido.');
    const idOk=id=>(typeof id==='string'||typeof id==='number')&&/^\d{1,20}$/.test(String(id));
    const typeOk=t=>typeof t==='string'&&t.trim().length>0&&t.length<=250;
    const ids=new Set();let rows=[],connections=0,format='';
    if(Array.isArray(graph.nodes)&&Array.isArray(graph.links)){
      format='ComfyUI · editor';
      if(!graph.nodes.length||graph.nodes.length>5000||graph.links.length>30000)throw new Error('Quantidade de nós ou conexões fora do limite.');
      for(const n of graph.nodes){
        if(!n||!idOk(n.id)||!typeOk(n.type)||ids.has(String(n.id)))throw new Error('Nós com ID duplicado, ausente ou tipo inválido.');
        ids.add(String(n.id));rows.push({id:String(n.id),type:n.type});
      }
      for(const l of graph.links){
        if(!Array.isArray(l)||l.length<5||!ids.has(String(l[1]))||!ids.has(String(l[3])))throw new Error('O workflow contém uma conexão inválida.');
      }
      connections=graph.links.length;
    }else{
      const prompt=graph.prompt??graph;
      if(!prompt||typeof prompt!=='object'||Array.isArray(prompt))throw new Error('Formato de workflow não reconhecido.');
      const entries=Object.entries(prompt);
      if(!entries.length||entries.length>5000)throw new Error('Quantidade de nós fora do limite.');
      for(const [id,n] of entries){
        if(!idOk(id)||!n||!typeOk(n.class_type)||!n.inputs||typeof n.inputs!=='object'||Array.isArray(n.inputs))throw new Error('Formato de workflow API inválido.');
        ids.add(id);rows.push({id,type:n.class_type});
      }
      for(const [,n] of entries)for(const v of Object.values(n.inputs)){
        if(Array.isArray(v)&&v.length===2&&idOk(v[0])&&Number.isInteger(v[1])){
          if(!ids.has(String(v[0])))throw new Error('O workflow contém uma conexão inválida.');
          connections++;
        }
      }
      format='ComfyUI · API';
    }
    const outputs=rows.filter(n=>/^(SaveVideo|VHS_VideoCombine)$/i.test(n.type)).map(n=>({id:n.id,type:n.type}));
    return {format,nodes:rows.length,connections,outputs};
  }
  function drawWorkflowImport(pane,error=''){
    const data=importedWorkflow,summary=pane.querySelector('[data-workflow-summary]');
    pane.querySelector('[data-workflow-import-error]').textContent=error;
    pane.querySelector('[data-workflow-download]').disabled=!data;
    pane.querySelector('[data-workflow-clear]').disabled=!data;
    summary.replaceChildren();
    if(!data)return;
    const title=document.createElement('h3');title.textContent=data.name;summary.append(title);
    const info=document.createElement('p');info.textContent=data.info.format+' · '+data.info.nodes+' nós · '+data.info.connections+' conexões';summary.append(info);
    const out=document.createElement('p');out.textContent=data.info.outputs.length?'Saídas de vídeo identificadas: '+data.info.outputs.map(n=>'#'+n.id+' '+n.type).join(', '):'Nenhuma saída de vídeo conhecida identificada.';summary.append(out);
    const caution=document.createElement('p');caution.className='muted';caution.textContent='Validação estrutural local. Os modelos, nodes personalizados, permissões e a cobrança devem ser verificados no RunningHub antes de executar.';summary.append(caution);
  }
  function bindWorkflowImport(container,tabs,section){
    const pane=document.createElement('section');pane.dataset.workflowImportPane='';pane.style.display='none';pane.className='gv3-panel production-upload-card';
    pane.innerHTML='<div class="ui3-panel-head"><h3>Importar workflow</h3></div><p class="muted">Selecione um JSON do ComfyUI ou RunningHub. O arquivo fica nesta sessão, sem alterar a produção ou iniciar tarefas.</p><label>Arquivo JSON<input type="file" data-workflow-file accept=".json,application/json"></label><p role="alert" data-workflow-import-error></p><div data-workflow-summary aria-live="polite"></div><div class="toolbar"><button type="button" class="btn" data-workflow-download disabled>Baixar JSON original</button><button type="button" class="btn" data-workflow-clear disabled>Remover desta sessão</button></div>';
    container.append(pane);
    const gen=tabs.querySelector('[data-genjutsu-tab]'),imp=tabs.querySelector('[data-workflow-import-tab]');
    function setImportView(open){
      section.style.display=open?'none':'';
      pane.style.display=open?'':'none';
      for(const [b,on] of [[gen,!open],[imp,open]]){b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));}
      if(open)drawWorkflowImport(pane);
    }
    imp.addEventListener('click',()=>setImportView(true));
    gen.addEventListener('click',()=>setImportView(false));
    pane.querySelector('[data-workflow-file]').addEventListener('change',async evt=>{
      const file=evt.target.files?.[0];evt.target.value='';if(!file)return;
      const rev=++importReadVersion,uid=owner;
      try{
        if(!/\.json$/i.test(file.name)||!file.size||file.size>8*1024*1024)throw new Error('Selecione um JSON de até 8 MiB.');
        const raw=await file.text(),info=inspectWorkflowJson(raw);
        if(rev!==importReadVersion||uid!==owner)return;
        importedWorkflow={name:file.name,raw,info};drawWorkflowImport(pane);
      }catch(error){if(rev===importReadVersion&&uid===owner)drawWorkflowImport(pane,'Não foi possível importar: '+(error instanceof SyntaxError?'JSON inválido.':error.message));}
    });
    pane.querySelector('[data-workflow-clear]').addEventListener('click',()=>{importReadVersion++;importedWorkflow=null;drawWorkflowImport(pane);});
    pane.querySelector('[data-workflow-download]').addEventListener('click',()=>{
      if(!importedWorkflow)return;
      const url=URL.createObjectURL(new Blob([importedWorkflow.raw],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download=importedWorkflow.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    drawWorkflowImport(pane);
  }

  function render(container){
    reset();const existing=root();if(existing&&existing.dataset.owner===owner){refresh();return;}
    container.classList.remove('motion-control-mode');container.classList.add('studio-page');mediaRevision++;
    const tabs=[['motion_control','Motion Control V7'],['genjutsu','VYSSEA']].map(([key,name])=>'<button class="production-workflow-tab '+(key==='genjutsu'?'active':'')+'" '+(key==='genjutsu'?'data-genjutsu-tab':'')+' type="button" role="tab" aria-selected="'+(key==='genjutsu')+'" onclick="CloudentMotionControl.setMode(\''+key+'\')">'+name+'</button>').join('')+'<button class="production-workflow-tab" type="button" role="tab" aria-selected="false" data-workflow-import-tab>Importar workflow</button>';
    const inputs=[['video','Vídeo de referência','video/mp4,video/webm,video/quicktime','▶'],['frame','Foto da personagem','image/jpeg,image/png,image/webp','▧']].map(([kind,label,accept,icon])=>'<div class="production-drop production-drop-live" data-gen-drop="'+kind+'" tabindex="0" role="button" aria-label="Escolher '+label+'"><input id="genjutsu-'+kind+'" type="file" data-gen-file="'+kind+'" accept="'+accept+'" hidden><div class="production-upload-preview"><span class="production-drop-icon">'+icon+'</span></div><button type="button" class="production-draft-clear" data-clear="'+kind+'" aria-label="Remover '+label+'">×</button><label class="production-upload-overlay" for="genjutsu-'+kind+'"><b class="production-upload-title">'+label+'</b><small class="production-upload-meta">Clique para escolher o arquivo</small></label></div>').join('');
    container.innerHTML='<div class="ui3-page-head production-head"><div><h2>VYSSEA</h2><small>Movimento facial · até 15 s · 24 e 30 fps</small></div></div><div class="production-workflow-tabs" role="tablist" aria-label="Fluxo da Produção IA">'+tabs+'</div>'+
      (window.CloudentPoints?.header()||'')+'<section data-genjutsu-root data-owner="'+e(owner)+'"><div class="genjutsu-input-column"><div class="genjutsu-upload-workspace"><div class="genjutsu-compose"><div class="gv3-panel production-upload-card"><div class="ui3-panel-head"><h3>Nova geração</h3></div><div class="production-input-grid">'+inputs+'</div><div class="genjutsu-fixed-models" data-gen-fixed-models></div><label class="genjutsu-draft-character">Modelo do Face Swap<select data-draft-character><option value="">Escolha a modelo</option></select></label><p class="production-note" data-draft-route role="status"></p><details class="studio-prompt" data-draft-prompt-options hidden><summary>Prompt manual (opcional)</summary><label class="genjutsu-manual-prompt"><textarea aria-label="Prompt manual" data-manual-prompt rows="4" maxlength="64000" placeholder="Deixe em branco para gerar o prompt automaticamente."></textarea></label></details><button type="button" class="btn primary production-add-btn" data-send-manual disabled>Adicionar à fila</button><p data-draft-error role="alert"></p></div></div></div>'+
      '<details class="studio-diagnostics"><summary>Controles da fila e informações de uso</summary><div><p class="muted" data-gen-config role="status">Conferindo configuração…</p><p class="muted">Vídeo até 30 MiB · frame JPG, PNG ou WebP até 10 MiB.</p><label class="genjutsu-limit">Prompts em preparação <select data-gen-prompt-limit aria-label="Limite de prompts simultâneos"><option value="1" selected>1 vídeo por vez</option></select></label><button type="button" class="btn" data-refresh>↻ Atualizar</button><details class="genjutsu-auto"><summary>Preparar com uma modelo salva</summary><label>Vídeos de referência<input data-auto-videos type="file" accept="video/mp4,video/webm,video/quicktime" multiple></label><div data-gen-entries></div><button type="button" class="btn primary" data-send disabled>Adicionar à fila</button></details></div></details>'+
      '<p data-gen-status role="status" aria-live="polite"></p><p data-gen-error role="alert"></p></div><div class="gv3-panel production-queue-card"><div class="ui3-panel-head genjutsu-queue-heading"><h3>Fila de produção</h3><span data-gen-count>0 vídeo(s)</span><button type="button" class="btn" data-retry-all hidden>Tentar todos novamente</button></div><nav class="gv3-filters" aria-label="Filtrar vídeos"><button type="button" class="active" data-gen-filter="all">Todos</button><button type="button" data-gen-filter="running">Em andamento</button><button type="button" data-gen-filter="ready">Prontos</button></nav><div class="gv3-jobs" data-gen-jobs></div></div></section>';
    void window.CloudentPoints?.load();
    const section=root();
    bindWorkflowImport(container,container.querySelector('.production-workflow-tabs'),section);
    section.addEventListener?.('toggle',event=>{if(event.target.matches?.('.genjutsu-more'))verifyMenu(event.target);},true);
    section.oninput=event=>{
      if(!event.target.hasAttribute?.('data-manual-prompt')||busy||draft.locked)return;
      draft.manualPrompt=event.target.value;drawDraft();
    };
    section.onchange=async event=>{
      if(busy)return;
      if(event.target.hasAttribute?.('data-draft-character')){if(!draft.locked){draft.character=event.target.value;drawDraft();}return;}
      if(event.target.hasAttribute?.('data-gen-prompt-limit')){
        const input=event.target;input.disabled=true;
        try{await request('genjutsu-config',{value:Number(input.value)});message('Limite de preparação atualizado.');
        }catch(error){message(error.message,true);lastCheck=0;await refresh();}finally{input.disabled=false;}return;
      }
      if(event.target.dataset.genFile){
        const kind=event.target.dataset.genFile,file=event.target.files[0];if(!file)return;
        if(draft.locked){message('Remova o par e escolha os arquivos novamente para iniciar outro envio.',true);return;}
        try{
          const video=kind==='video',allowed=video?['video/mp4','video/webm','video/quicktime']:['image/jpeg','image/png','image/webp'];
          if(!allowed.includes(file.type)||!file.size||file.size>(video?30:10)*1024*1024)throw new Error(video?'Envie um vídeo MP4, WebM ou MOV de até 30 MiB.':'Envie um frame JPG, PNG ou WebP de até 10 MiB.');
          if(draft.id){entries=entries.filter(x=>x!==draft);delete draft.id;}
          if(kind==='frame')delete draft.fixedModel;setDraftMedia(kind,file,URL.createObjectURL(file));message('',true);
        }catch(error){message(error.message,true);}finally{event.target.value='';}
      }else if(event.target.type==='file'){
        try{const files=[...event.target.files];for(const file of files)if(!['video/mp4','video/webm','video/quicktime'].includes(file.type)||!file.size||file.size>30*1024*1024)throw new Error('Selecione vídeos de até 30 MiB em MP4, WebM ou MOV.');
          for(const file of files)if(!entries.some(x=>x.file.name===file.name&&x.file.size===file.size&&x.file.lastModified===file.lastModified))entries.push({id:crypto.randomUUID(),file,url:URL.createObjectURL(file),character:''});
          event.target.value='';message('',true);drawEntries();
        }catch(error){message(error.message,true);}
      }else if(event.target.dataset.model){const entry=entries.find(x=>x.id===event.target.dataset.model);if(entry&&!entry.locked)entry.character=event.target.value;}
    };
    section.onkeydown=event=>{if((event.key==='Enter'||event.key===' ')&&event.target.dataset.genDrop){event.preventDefault();event.target.querySelector('input').click();}};
    section.onclick=event=>{
      const button=event.target.closest('button');if(!button){const box=event.target.closest('[data-gen-drop]');if(box&&!event.target.closest('video,label,input,a'))box.querySelector('input').click();return;}
      if(button.dataset.genFilter){queueFilter=button.dataset.genFilter;for(const item of section.querySelectorAll('[data-gen-filter]'))item.classList.toggle('active',item===button);jobsMarkup='';drawJobs();return;}
      if(button.dataset.fixedModel){
        if(busy||draft.locked)return;const model=fixedModels.find(m=>m.key===button.dataset.fixedModel);if(!model?.photo_id)return;
        draft.fixedModel=model;setDraftMedia('frame',{name:model.name,type:model.mime_type,size:model.size_bytes},model.photo_url);message('',true);return;
      }
      if(button.hasAttribute('data-send-manual'))return sendDraft();
      if(button.hasAttribute('data-refresh'))return refresh();
      if(button.hasAttribute('data-retry-all'))return retryJobs(jobs.filter(canRetry).map(job=>job.id),true);
      if(button.dataset.clear){
        if(busy)return;entries=entries.filter(x=>x!==draft);
        const video=button.dataset.clear==='video',key=video?'url':'frameUrl';if(!video)delete draft.fixedModel;if(draft[key])URL.revokeObjectURL(draft[key]);
        if(draft.reuse)delete draft.reuse[video?'original':'reference'];
        delete draft[video?'file':'frame'];delete draft[key];delete draft.duration;delete draft.autoFrame;delete draft.error;delete draft.id;delete draft.locked;drawDraft();return;
      }
      if(button.hasAttribute('data-send'))return send();
      if(button.dataset.remove){if(busy)return;const entry=entries.find(x=>x.id===button.dataset.remove);if(entry){URL.revokeObjectURL(entry.url);entries=entries.filter(x=>x!==entry);}drawEntries();return;}
      return action(button);
    };
    drawEntries();drawJobs();refresh();
    if(!timer){timer=setInterval(()=>{reset();if(active()&&cloudSession&&!document.hidden&&Date.now()>=nextRefresh)refresh();},10000);setInterval(tickElapsed,1000);}
  }
  document.addEventListener?.('visibilitychange',()=>{if(!document.hidden&&cloudSession&&active()){reset();refresh();tickElapsed();}});
  function scheduled(productionId){
    if(!jobs.some(job=>(job.production?.id||job.id)===productionId))return;
    jobsRevision++;
    for(const job of jobs)if((job.production?.id||job.id)===productionId&&job.production)job.production.scheduled=true;
    drawJobs();
    void refresh(true);
  }
  window.CloudentGenjutsu={render,refresh,scheduled,get busy(){return busy;}};
})();

