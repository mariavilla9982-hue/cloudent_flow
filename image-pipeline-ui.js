/* Shared controller for three image/video pipelines. */
(()=>{
  const style=document.createElement('style');style.textContent='[data-pipeline-mounted] form{display:grid;gap:18px}[data-pipeline-mounted] form label{display:grid;gap:10px;min-width:0}[data-pipeline-mounted] input[type=file]{max-width:100%;width:100%;font-size:12px}[data-pipeline-mounted] article{min-width:0;overflow-wrap:anywhere}[data-pipeline-mounted] .toolbar{flex-wrap:wrap}';document.head.appendChild(style);
  style.textContent+=`.pipeline-job{display:grid;grid-template-columns:92px minmax(0,1fr);gap:18px;padding:18px!important;background:#0d0d0d;border:1px solid #292929;border-radius:16px;overflow:hidden}
.pipeline-job-preview{position:relative;aspect-ratio:3/4;border-radius:11px;overflow:hidden;background:#171717;margin:0;align-self:start;border:1px solid #292929}
.pipeline-live-timer{font-size:11px;color:#e5e5e5;font-variant-numeric:tabular-nums;padding-bottom:7px}.pipeline-job-preview a{display:block;width:100%;height:100%;cursor:zoom-in}.pipeline-job-preview a:focus-visible{outline:2px solid #fff;outline-offset:-3px}
.pipeline-job-preview img,.pipeline-job-preview video{width:100%;height:100%;object-fit:cover;display:block}
.pipeline-job-placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;color:#777;font-size:10px;text-align:center;padding:8px}
.pipeline-job-placeholder svg{width:28px;height:28px;fill:none;stroke:currentColor;stroke-width:1.4}
.pipeline-preview-tag{position:absolute;bottom:0;left:0;right:0;background:linear-gradient(transparent,rgba(0,0,0,.85));padding:22px 8px 8px;font-size:9px;letter-spacing:.04em;color:#eee;pointer-events:none}
.pipeline-job-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.pipeline-job-name{font-size:13px;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;color:#f5f5f5}.pipeline-job-badge{white-space:nowrap;font-size:9px;font-weight:700;letter-spacing:.08em;padding:5px 8px;border:1px solid #383838;border-radius:6px;color:#bbb}.pipeline-job-badge.ready{background:#eee;color:#111;border-color:#eee}.pipeline-job-badge.failed{color:#f3a5a5;border-color:#543434}
.pipeline-job-current{display:flex;align-items:center;gap:9px;font-size:14px;font-weight:600;color:#eee;margin:0 0 5px}.pipeline-status-dot{width:7px;height:7px;flex:none;border-radius:50%;background:#eee;box-shadow:0 0 0 4px #ffffff0a}.pipeline-job-subtitle{font-size:11px;color:#8a8a8a;margin:0 0 18px}
.pipeline-stage-track{display:grid;grid-template-columns:repeat(var(--stages),minmax(0,1fr));gap:5px;margin-bottom:12px}.pipeline-stage-segment{height:5px;border-radius:8px;background:#262626;position:relative;overflow:hidden}.pipeline-stage-segment.done{background:#eee}.pipeline-stage-segment.active::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,#aaa,transparent);transform:translateX(-100%);animation:pipeline-stage-sweep 1.8s linear infinite}.pipeline-stage-segment.failed{background:#8c5454}
.pipeline-step-list{display:grid;grid-template-columns:repeat(var(--stages),minmax(0,1fr));list-style:none;padding:0;margin:0 0 18px;gap:5px}.pipeline-step{display:flex;gap:6px;align-items:center;min-width:0;color:#686868;font-size:10px}.pipeline-step-icon{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;border:1px solid #333;flex:none;font-size:9px}.pipeline-step.done{color:#ccc}.pipeline-step.done .pipeline-step-icon{background:#ddd;border-color:#ddd;color:#111}.pipeline-step.active{color:#fff}.pipeline-step.active .pipeline-step-icon{border-color:#aaa}.pipeline-step.failed{color:#e9a3a3}.pipeline-job-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap;border-top:1px solid #222;padding-top:13px}.pipeline-job-actions .btn{font-size:11px;min-height:33px}.pipeline-job-actions .pipeline-delete{margin-left:auto;color:#888}.pipeline-job-error{font-size:11px;line-height:1.5;color:#dea5a5;background:#201616;border:1px solid #3e2929;border-radius:8px;padding:10px;margin:10px 0}.pipeline-job [data-result]:not(:empty){grid-column:1/-1;padding-top:8px}.pipeline-job [data-result] img,.pipeline-job [data-result] video{border-radius:10px}
.face-swap-jobs{display:grid;gap:12px;width:100%;max-width:1120px;margin:0 auto}.pipeline-queue-summary{display:flex;gap:18px;flex-wrap:wrap;padding:14px 16px;border:1px solid #292929;border-radius:12px;background:#101010;font-size:12px;color:#aaa}.pipeline-queue-summary strong{color:#eee}.pipeline-group-title{margin:16px 0 2px;font-size:12px;font-weight:600;color:#aaa;letter-spacing:.03em}.pipeline-step.queued{color:#aaa}.pipeline-step.queued .pipeline-step-icon{border-style:dashed}.pipeline-stage-segment.queued{background:#444}.pipeline-job-number{color:#777;font-size:10px;white-space:nowrap}.pipeline-job-notice{font-size:11px;line-height:1.5;color:#aaa;background:#151515;border:1px solid #292929;border-radius:8px;padding:10px;margin:10px 0}
@keyframes pipeline-stage-sweep{to{transform:translateX(100%)}}
@media(max-width:600px){.pipeline-job{grid-template-columns:74px minmax(0,1fr);gap:12px;padding:12px!important}.pipeline-job-head{flex-wrap:wrap;gap:6px;margin-bottom:10px}.pipeline-job-name{width:100%;font-size:11px}.pipeline-job-current{font-size:12px}.pipeline-job-subtitle{font-size:10px;margin-bottom:14px}.pipeline-step{flex-direction:column;align-items:flex-start;gap:5px;font-size:9px}.pipeline-job-actions{gap:6px}.pipeline-job-actions .btn{font-size:10px;padding:6px 9px}.pipeline-job-actions .pipeline-delete{margin-left:0}}
@media(prefers-reduced-motion:reduce){.pipeline-stage-segment.active::after{animation:none;transform:none;background:#777}}
`;
  const sources={faceSwap:'face_swap_natural',upscale:'upscale_manual',faceSwapPhoto:'face_swap_photo'};
  const titles={faceSwap:'Produção automática',upscale:'Upscale de imagem',faceSwapPhoto:'Face Swap de imagem'};
  const neonSheets=()=>typeof NEON_BACKEND!=='undefined'&&NEON_BACKEND;
  const characters=[{id:'jujuh',name:'Jujuh'},{id:'sahry_japah',name:'Sahry japah'},{id:'sahry_gravida',name:'Sahry grávida'}];
  const photoCharacters=[...characters.filter(c=>['jujuh','sahry_japah','luma'].includes(c.id)&&(!neonSheets()||c.id!=='sahry_japah')),{id:'custom',name:'Modelo personalizada'}];
  function syncPhotoCharacters(){
    if(!neonSheets())return;
    const sahry=photoCharacters.findIndex(c=>c.id==='sahry_japah');
    if(sahry>=0)photoCharacters.splice(sahry,1);
    if(!characters.some(c=>c.id==='luma'))characters.push({id:'luma',name:'Luma'});
    if(!photoCharacters.some(c=>c.id==='luma'))photoCharacters.splice(photoCharacters.length-1,0,characters.find(c=>c.id==='luma'));
  }
  function photoSelection(root,d){
    const custom=d?.character==='custom',box=root.querySelector('[data-custom-model]');
    box.hidden=!custom;
    const input=box.querySelector('input');input.disabled=!custom;input.required=custom&&!d?.original;
    syncSheetChoices(root,d,true);
    root.querySelector('[data-character-count]').textContent=custom?'Envie a foto da modelo que você quer usar.':d?.character?'Folha selecionada: '+photoCharacters.find(c=>c.id===d.character).name:'Escolha uma modelo.';
  }
  let characterRequest=null,photoOptionsRequest=null;
  const pinnedPhotoIds=new Map();
  const characterPreviewUrls=new Map();
  const elapsedText=start=>{
    const ms=Date.parse(start||"");if(!Number.isFinite(ms))return "Aguardando início";
    const sec=Math.max(0,Math.floor((Date.now()-ms)/1000));
    return "Processando há "+[Math.floor(sec/3600),Math.floor(sec/60)%60,sec%60]
      .map(n=>String(n).padStart(2,"0")).join(":");
  };
  function tickPipelineTimers(){
    if(!["faceSwap","upscale","faceSwapPhoto"].includes(currentPage)||document.hidden)return;
    for(const el of document.querySelectorAll("#"+currentPage+" [data-pipeline-started]"))
      el.textContent=elapsedText(el.dataset.pipelineStarted);
  }
  const defaultVideoWorkflow='genjutsu';
  const videoWorkflows=[{key:'genjutsu',label:'GENJUTSU 0'},{key:'motion_control',label:'Motion Control V7'}];
  const workflowLabel=j=>j.meta?.video_workflow?.key==='genjutsu'?'GENJUTSU 0':videoWorkflows.find(w=>w.key===j.meta?.video_workflow?.key)?.label||'Motion Control V7';
  function workflowSelector(d){
    return '<label class="pipeline-workflow"><b>Workflow após Face Swap</b><select name="video_workflow" '+(d.workflowLocked?'disabled':'')+'>'+videoWorkflows.map(w=>'<option value="'+w.key+'" '+((d.workflow||defaultVideoWorkflow)===w.key?'selected':'')+'>'+w.label+'</option>').join('')+'</select><small>A foto gerada no Face Swap segue diretamente para o vídeo.'+(d.workflowLocked?' Escolha fixada neste envio.':'')+'</small></label>';
  }
  function lockWorkflows(root){for(const entry of drafts.faceSwap?.entries||[]){if(entry.workflowLocked)for(const el of (root.querySelectorAll?.('[data-entry="'+entry.id+'"] select,[data-entry="'+entry.id+'"] input')||[]))el.disabled=true;}}
  function characterSelector(photo=false){
    const choices=photo?photoCharacters:characters;
    return '<fieldset class="pipeline-characters"><legend>'+(photo?'Foto da modelo · escolha a personagem':'Para qual modelo é este vídeo?')+'</legend><p>'+(photo?'Use uma folha salva ou envie a foto de outra modelo.':'Escolha as personagens. Cada personagem selecionada gera um vídeo separado.')+'</p><div class="pipeline-character-grid">'+choices.map(c=>'<label class="pipeline-character"><input type="'+(photo?'radio':'checkbox')+'" name="character" value="'+c.id+'" '+(photo?'required':'')+'>'+(c.id==='custom'?'<small>Enviar minha foto</small>':'<img data-character-preview="'+c.id+'" alt="Folha de '+c.name+'" hidden>')+'<strong>'+c.name+'</strong>'+(c.id==='custom'?'':'<a data-character-open="'+c.id+'" target="_blank" rel="noopener" hidden>Abrir folha ↗</a>')+'</label>').join('')+'</div><p data-character-count>'+(photo?'Escolha uma modelo.':'Escolha pelo menos uma modelo.')+'</p></fieldset>';
  }
  style.textContent+='.pipeline-characters{border:1px solid #333;border-radius:12px;padding:16px;min-width:0}.pipeline-characters p{font-size:12px;color:#aaa}.pipeline-character-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.pipeline-character{border:1px solid #333;border-radius:10px;padding:10px;cursor:pointer;font-size:12px;align-content:start}.pipeline-character:has(input:checked){border-color:#fff;background:#202020}.pipeline-character img{width:100%;aspect-ratio:16/9;object-fit:contain;background:#111;border-radius:6px}.pipeline-character input{width:18px;height:18px;accent-color:#fff}.pipeline-character a{font-size:10px;color:#bbb}.pipeline-character-tag{display:inline-block;border:1px solid #555;padding:4px 8px;border-radius:6px;font-size:10px;margin-bottom:10px}@media(max-width:420px){.pipeline-character-grid{gap:6px}.pipeline-character{padding:7px;font-size:11px}}';
  style.textContent+='[data-custom-model][hidden]{display:none!important}.pipeline-character small{color:#aaa;font-size:11px}.pipeline-workflow{display:grid;gap:8px}.pipeline-workflow select{width:100%;min-height:44px;border:1px solid #444;border-radius:10px;background:#111;color:#eee;padding:10px;font:inherit}.pipeline-workflow small{color:#aaa;font-size:12px}';
  async function loadCharacters(root){
    const uid=owner;
    try{
      const photo=root.id==='faceSwapPhoto';
      if(photo){
        photoOptionsRequest=cloudFetch('?resource=image-pipeline-characters&source=face_swap_photo');
      }else if(!characterRequest){
        characterRequest=cloudFetch('?resource=image-pipeline-characters')
          .catch(err=>{characterRequest=null;throw err;});
      }
      const r=await (photo?photoOptionsRequest:characterRequest);
      if(uid!==cloudSession?.user?.id||!root.isConnected)return;
      for(const character of r.characters||[]){
        if(photo)pinnedPhotoIds.set(character.id,character.photo_id);
        const previewKey=photo?'photo:'+character.id+':'+(character.photo_id||'preset'):character.id;
        let url=character.photo_id?null:characterPreviewUrls.get(previewKey);
        if(!url){
          const source=String(character.preview_url||"");
          const match=/^data:([^;]+);base64,(.+)$/s.exec(source);
          if(match){
            const bytes=Uint8Array.from(atob(match[2]),ch=>ch.charCodeAt(0));
            url=URL.createObjectURL(new Blob([bytes],{type:match[1]}));
          }else url=source;
          if(!character.photo_id)characterPreviewUrls.set(previewKey,url);
        }
        if(!url)continue;
        for(const img of root.querySelectorAll('[data-character-preview="'+character.id+'"]')){
          if(img.src!==url)img.src=url;
          img.loading="lazy";img.decoding="async";img.hidden=false;
          const link=img.parentElement.querySelector('[data-character-open="'+character.id+'"]');
          link.href=url;link.hidden=false;
          link.onclick=event=>{
            event.preventDefault();event.stopPropagation();
            const win=window.open("","_blank");
            if(win){win.opener=null;const photo=win.document.createElement("img");photo.src=url;photo.style.maxWidth="100%";win.document.body.append(photo);}
          };
        }
      }
    }catch(err){
      if(uid===cloudSession?.user?.id)
        (root.closest("form")||root).querySelector("[data-pipeline-error]")?.replaceChildren(
          document.createTextNode("Não foi possível carregar as folhas: "+err.message));
    }
  }
  let sheets=[],sheetLibraryRequest=null;
  const LUMA_MANUAL='Luma — Folha manual',LUMA_AUTO='Luma — Folha automática (Face Swap)';
  const manualLuma=entry=>entry?.mode==='luma_manual';
  const directProduction=entry=>entry?.mode==='ready'||manualLuma(entry);
  const manualSheet=()=>sheets.find(s=>s.character_id==='luma'&&s.label===LUMA_MANUAL);
  function faceSwapSheets(id){return sheets.filter(s=>s.character_id===id&&(id!=='luma'||s.label!==LUMA_MANUAL));}
  function syncManualLuma(root,entry){
    if(!manualLuma(entry)||!root)return;
    const sheet=manualSheet();
    if(!entry.workflowLocked)entry.manualSheet=sheet?.id||'';
    const preview=root.querySelector('[data-luma-manual-preview]');
    if(!preview)return;
    const active=sheet&&entry.manualSheet===sheet.id;
    preview.hidden=!active;if(active){preview.href=sheet.preview_url;const image=preview.querySelector('img');image.src=sheet.preview_url;image.referrerPolicy='no-referrer';}
    const label=root.querySelector('[data-luma-manual-status]');if(label)label.textContent=active?'Folha manual cadastrada · direto ao GENJUTSU 0':'Folha manual indisponível. Cadastre em Gerenciar folhas.';
  }
  const imageTypes=['image/jpeg','image/png','image/webp'];
  function safeImage(f){return f&&imageTypes.includes(f.type)&&f.size>0&&f.size<=10*1024*1024;}
  function sheetManager(){
    if(!neonSheets())return '';
    return '<details class="pipeline-sheet-manager" data-sheet-manager><summary>Gerenciar folhas de personagem</summary><div class="pipeline-sheet-controls"><label>Personagem<select data-manager-character>'+characters.map(c=>'<option value="'+c.id+'">'+e(c.name)+'</option>').join('')+'</select></label><label>Referência<select data-manager-sheet><option value="">Nova folha</option></select></label><img data-manager-preview alt="Prévia da folha" hidden><label>Nome<input data-manager-label placeholder="Ex.: Luma — Folha 01" maxlength="100"></label><label>Arquivo<input data-manager-file type="file" accept="image/jpeg,image/png,image/webp"></label><div class="pipeline-sheet-actions"><button type="button" class="btn primary" data-sheet-save>Adicionar / substituir</button><button type="button" class="btn" data-sheet-delete>Excluir referência</button><button type="button" class="btn" data-sheet-reload>Atualizar</button></div><p data-sheet-status role="status"></p></div></details>';
  }
  style.textContent+=' .pipeline-sheet-manager{border:1px solid #333;background:#101010;padding:12px;border-radius:10px;margin-bottom:12px;font-size:12px}.pipeline-sheet-manager summary{cursor:pointer;font-weight:600}.pipeline-sheet-controls{display:grid;gap:10px;margin-top:12px}.pipeline-sheet-controls label,.pipeline-sheet-choice{display:grid;gap:6px}.pipeline-sheet-manager input,.pipeline-sheet-manager select,.pipeline-sheet-choice select,.pipeline-mode select{width:100%;min-width:0;background:#171717;color:#eee;border:1px solid #444;border-radius:6px;padding:8px;font:inherit}.pipeline-sheet-manager img,.pipeline-sheet-choice img{width:100%;max-height:170px;object-fit:contain;border-radius:8px;background:#171717}.pipeline-sheet-actions{display:flex;flex-wrap:wrap;gap:6px}.pipeline-sheet-choice{margin-top:8px}.pipeline-mode{display:grid;gap:8px}.pipeline-ready-photo img{max-width:100%;max-height:180px;object-fit:contain}.pipeline-sheet-choice[hidden],.pipeline-ready-photo[hidden],[data-auto-mode][hidden],[data-manager-preview][hidden]{display:none!important}';
  style.textContent+=".pipeline-character .pipeline-sheet-choice select{font-size:11px;padding:7px 5px}.pipeline-character .pipeline-sheet-thumb{display:flex;align-items:center;gap:6px;text-decoration:none;min-width:0;padding:4px;border:1px solid #383838;border-radius:6px;background:#141414}.pipeline-character .pipeline-sheet-thumb img{flex:0 0 70px;width:70px;max-width:52%;height:42px;display:block!important;aspect-ratio:auto;object-fit:contain;border-radius:4px}.pipeline-character .pipeline-sheet-thumb span{font-size:10px;line-height:1.25;overflow-wrap:anywhere;min-width:0}.pipeline-sheet-thumb[hidden]{display:none!important}.pipeline-character:has(.pipeline-sheet-choice[data-has-selected=\"true\"]:not([hidden]))>img[data-character-preview],.pipeline-character:has(.pipeline-sheet-choice[data-has-selected=\"true\"]:not([hidden]))>a[data-character-open]{display:none!important}";
  style.textContent+="#faceSwapPhoto [data-pipeline-form]>.studio-form-inputs{grid-template-columns:minmax(0,1fr)!important;gap:12px!important}#faceSwapPhoto .pipeline-characters{grid-column:1/-1!important;width:100%;box-sizing:border-box;min-width:0;padding:10px!important}#faceSwapPhoto .pipeline-character-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:8px!important}#faceSwap .pipeline-character,#faceSwapPhoto .pipeline-character{display:grid!important;grid-template-columns:18px minmax(0,1fr)!important;align-items:center!important;gap:6px!important;min-width:0!important;max-width:100%;box-sizing:border-box}#faceSwap .pipeline-character>input,#faceSwapPhoto .pipeline-character>input{grid-column:1;grid-row:1}#faceSwap .pipeline-character>strong,#faceSwapPhoto .pipeline-character>strong{grid-column:2;grid-row:1;min-width:0;overflow-wrap:anywhere}#faceSwap .pipeline-character>:is(img,a,small,.pipeline-sheet-choice),#faceSwapPhoto .pipeline-character>:is(img,a,small,.pipeline-sheet-choice){grid-column:1/-1;min-width:0;max-width:100%}#faceSwap .pipeline-character>[hidden],#faceSwapPhoto .pipeline-character>[hidden]{display:none!important}#faceSwap .pipeline-sheet-choice,#faceSwapPhoto .pipeline-sheet-choice{width:100%;min-width:0;margin-top:2px!important}#faceSwap .pipeline-sheet-thumb,#faceSwapPhoto .pipeline-sheet-thumb{width:100%;box-sizing:border-box}#faceSwap .pipeline-sheet-thumb img,#faceSwapPhoto .pipeline-sheet-thumb img{min-width:0}";
  function showManager(root,keep=''){
    const manager=root.querySelector('[data-sheet-manager]');if(!manager)return;
    const char=manager.querySelector('[data-manager-character]').value;
    const select=manager.querySelector('[data-manager-sheet]');
    select.innerHTML='<option value="">Nova folha</option>'+sheets.filter(x=>x.character_id===char).map(x=>'<option value="'+e(x.id)+'">'+e(x.label)+'</option>').join('');
    if(sheets.some(x=>x.id===keep&&x.character_id===char))select.value=keep;
    const item=sheets.find(x=>x.id===select.value),img=manager.querySelector('[data-manager-preview]');
    img.hidden=!item;img.referrerPolicy='no-referrer';if(item)img.src=item.preview_url;else img.removeAttribute('src');
    manager.querySelector('[data-manager-label]').value=item?.label||'';
    manager.querySelector('[data-sheet-delete]').disabled=!item;
  }
  function syncSheetChoices(root,d,photo=false){
    if(!neonSheets()||!root?.querySelectorAll)return;
    for(const card of root.querySelectorAll('.pipeline-character')){
      const input=card.querySelector('input[name=character]');if(!input||input.value==='custom')continue;
      let box=card.querySelector('[data-sheet-choice]');
      if(!box){box=document.createElement('div');box.className='pipeline-sheet-choice';box.dataset.sheetChoice=input.value;card.append(box);}
      const available=faceSwapSheets(input.value);
      let current=photo?d?.sheet:d?.sheets?.[input.value];
      const automatic=input.value==='luma'&&available.find(x=>x.label===LUMA_AUTO);
      if(input.checked&&automatic&&!current&&d&&!d.workflowLocked){
        current=automatic.id;
        if(photo)d.sheet=current;else (d.sheets||(d.sheets={}))[input.value]=current;
      }
      box.hidden=!input.checked;
      box.innerHTML='<select aria-label="Folha de '+e(input.value)+'" data-sheet-select="'+e(input.value)+'"><option value="">'+(input.value==='luma'?'Selecione uma folha':'Referência padrão')+'</option>'+available.map(x=>'<option value="'+e(x.id)+'">'+e(x.label)+'</option>').join('')+'</select><a class="pipeline-sheet-thumb" data-sheet-thumb target="_blank" rel="noopener noreferrer" hidden><img alt="" loading="eager" decoding="async" style="display:block!important;width:70px;height:42px;object-fit:contain"><span></span></a>';
      const select=box.querySelector('select');if(current)select.value=current;
      const thumb=box.querySelector('[data-sheet-thumb]'),preview=thumb.querySelector('img'),chosen=available.find(x=>x.id===current);
      // Preview a single available sheet without implicitly selecting it.
      const sample=chosen||(!current&&input.value==='luma'&&available.length===1?available[0]:null);
      box.dataset.hasSelected=String(!!chosen);
      if(input.checked&&sample?.preview_url){
        thumb.hidden=false;thumb.href=sample.preview_url;thumb.title='Abrir '+sample.label;
        preview.alt='Prévia de '+sample.label;preview.referrerPolicy='no-referrer';preview.src=sample.preview_url;
        thumb.querySelector('span').textContent=chosen?'Abrir prévia ↗':'Folha disponível ↗';
        thumb.onclick=event=>event.stopPropagation();
      }
      if(current&&!chosen){select.insertAdjacentHTML('beforeend','<option value="'+e(current)+'" selected disabled>Referência indisponível · escolha outra</option>');}
      if(d?.workflowLocked)select.disabled=true;
    }
  }
  function syncAllSheets(root){
    if(root.id==='faceSwapPhoto')syncSheetChoices(root,drafts.faceSwapPhoto,true);
    else for(const entry of drafts.faceSwap?.entries||[]){const row=root.querySelector('[data-entry="'+entry.id+'"]');syncSheetChoices(row,entry);syncManualLuma(row,entry);}
  }
  async function refreshSheets(root){
    if(!neonSheets())return;
    const uid=owner;
    try{
      if(!sheetLibraryRequest)sheetLibraryRequest=cloudFetch('?resource=character-sheets').finally(()=>{sheetLibraryRequest=null;});
      const r=await sheetLibraryRequest;if(uid!==cloudSession?.user?.id||!root.isConnected)return;
      sheets=r.sheets||[];showManager(root,root.querySelector('[data-manager-sheet]')?.value);syncAllSheets(root);
    }catch(err){const el=root.querySelector('[data-sheet-status]');if(el)el.textContent='Não consegui carregar as folhas: '+err.message;}
  }
  function batchMode(d){
    if(!neonSheets())return characterSelector()+workflowSelector(d);
    const ready=d.mode==='ready',manual=manualLuma(d),direct=directProduction(d);
    return '<label class="pipeline-mode"><b>Modo de produção</b><select name="production_mode" '+(d.workflowLocked?'disabled':'')+'><option value="automatic" '+(!direct?'selected':'')+'>Face Swap automático</option><option value="luma_manual" '+(manual?'selected':'')+'>Luma — Folha manual · sem Face Swap</option><option value="ready" '+(ready?'selected':'')+'>Foto pronta · direto ao GENJUTSU 0</option></select></label><div data-auto-mode '+(direct?'hidden':'')+'>'+characterSelector()+workflowSelector(d)+'</div><div class="pipeline-ready-photo" '+(!ready?'hidden':'')+'><label>Foto pronta (JPG, PNG ou WebP)<input name="ready_photo" type="file" accept="image/jpeg,image/png,image/webp" '+(d.workflowLocked?'disabled':'')+'></label>'+(d.urls.ready?'<img alt="Foto pronta" src="'+e(d.urls.ready)+'">':'')+'<p class="muted">O vídeo e a foto seguem diretamente para o GENJUTSU 0, sem Face Swap.</p></div>'+(manual?'<div class="pipeline-ready-photo"><a data-luma-manual-preview target="_blank" rel="noopener noreferrer" hidden><img alt="Luma — Folha manual" loading="eager"></a><p data-luma-manual-status class="muted">Carregando folha manual…</p></div>':'');
  }
  style.textContent+='[data-batch-list]{display:grid;gap:16px}.pipeline-upload-entry{border:1px solid #303030;background:#111;border-radius:12px;padding:14px;display:grid;gap:12px;min-width:0}.pipeline-upload-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.pipeline-upload-head strong{min-width:0;font-size:12px;overflow-wrap:anywhere}.pipeline-upload-head .btn{flex:none;font-size:11px}.pipeline-upload-entry [data-entry-status]{font-size:12px;color:#aaa;margin:0}@media(max-width:420px){.pipeline-upload-head{align-items:flex-start;flex-direction:column}.pipeline-upload-entry{padding:10px}}';
  const drafts={},busy=new Set(),previewCache=new Map(),viewFilters={},searchTerms={},resultCache=new Map();let jobs=[],loading=false,timer=null,generation=0,owner=cloudSession?.user?.id||'';
  function batchDraft(){return drafts.faceSwap||(drafts.faceSwap={id:crypto.randomUUID(),urls:{},entries:[]});}
  function addBatchFiles(files){
    const d=batchDraft();d.entries=d.entries||[];
    const invalid=[];
    for(const f of files){
      if(!f.type.startsWith('video/')||!f.size||f.size>500*1024*1024){invalid.push(f.name);continue;}
      if(d.entries.some(x=>x.original.name===f.name&&x.original.size===f.size&&x.original.lastModified===f.lastModified))continue;
      d.entries.push({id:crypto.randomUUID(),original:f,urls:{original:URL.createObjectURL(f)},characters:[],sheets:{},mode:'automatic',workflow:defaultVideoWorkflow,variantIds:{}});
    }
    return invalid;
  }
  function selectBatchFiles(root,files){
    const invalid=addBatchFiles(files);
    drawBatch(root);
    root.querySelector('[data-pipeline-error]').textContent=invalid.length?'Arquivos inválidos: '+invalid.join(', ')+'. Escolha vídeos de até 500 MB.':'';
  }
  function bindDesktopDrop(root){
    const zone=root.querySelector('[data-batch-drop]');if(!zone)return;
    const hint=zone.querySelector('[data-drop-hint]');
    const desktop=window.matchMedia?.('(hover: hover) and (pointer: fine)');
    const enabled=()=>!!desktop?.matches&&!window.navigator?.userAgentData?.mobile&&!/Android|iPhone|iPad|iPod/.test(window.navigator?.userAgent||'');
    const sync=()=>{hint.hidden=!enabled();zone.classList.remove('is-dragging');};
    const hasFiles=event=>enabled()&&Array.from(event.dataTransfer?.types||[]).includes('Files');
    zone.ondragover=event=>{
      if(!hasFiles(event))return;
      event.preventDefault();
      event.dataTransfer.dropEffect=busy.has('faceSwap')?'none':'copy';
      zone.classList.toggle('is-dragging',!busy.has('faceSwap'));
    };
    zone.ondragleave=event=>{if(!zone.contains(event.relatedTarget))zone.classList.remove('is-dragging');};
    zone.ondrop=event=>{
      if(!hasFiles(event))return;
      event.preventDefault();zone.classList.remove('is-dragging');
      if(!busy.has('faceSwap'))selectBatchFiles(root,[...event.dataTransfer.files]);
    };
    desktop?.addEventListener?.('change',sync);
    sync();
  }
  function drawBatch(root){
    const list=root.querySelector('[data-batch-list]');if(!list)return;
    const entries=drafts.faceSwap?.entries||[];
    list.innerHTML=entries.map((d,i)=>'<article class="pipeline-upload-entry" data-entry="'+d.id+'"><div class="pipeline-upload-head"><div><strong>'+String(i+1).padStart(2,'0')+' · '+e(d.original.name)+'</strong><div class="studio-entry-tags">'+characters.filter(c=>d.characters.includes(c.id)).map(c=>'<span class="studio-model-tag" data-character="'+c.id+'">'+e(c.name)+'</span>').join('')+'</div></div><button type="button" class="btn" data-remove-entry="'+d.id+'" aria-label="Remover '+e(d.original.name)+'">Remover</button></div><video class="studio-entry-media" controls playsinline preload="none" src="'+e(d.urls.original)+'"></video>'+batchMode(d)+'<p role="status" data-entry-status>'+e(d.error||'Aguardando envio')+'</p></article>').join('')||'<p class="muted">Adicione os vídeos. Escolha uma ou mais modelos para cada arquivo.</p>';
    for(const d of entries){const row=list.querySelector('[data-entry="'+d.id+'"]');for(const c of row.querySelectorAll('input[name=character]'))c.checked=d.characters.includes(c.value);row.querySelector('[data-character-count]').textContent=d.characters.length?d.characters.length+' vídeo(s) serão gerados para este arquivo.':'Escolha pelo menos uma modelo.';}
    if(entries.length)loadCharacters(list);
    syncAllSheets(root);
    const count=root.querySelector('[data-batch-count]');if(count)count.textContent=entries.length+' vídeo(s) selecionado(s)';
  }
  async function videoDuration(entry){
    if(entry.duration)return entry.duration;
    entry.duration=await new Promise((resolve,reject)=>{
      const video=document.createElement('video');let done=false,value;
      const finish=error=>{if(done)return;done=true;clearTimeout(timeout);video.onloadedmetadata=null;video.onerror=null;video.removeAttribute('src');video.load();error?reject(error):resolve(value);};
      const timeout=setTimeout(()=>finish(new Error('Não consegui ler a duração do vídeo.')),15000);
      video.onloadedmetadata=()=>{value=video.duration;finish(Number.isFinite(value)&&value>0?null:new Error('Vídeo com duração inválida.'));};
      video.onerror=()=>finish(new Error('Não consegui abrir o vídeo.'));video.preload='metadata';video.src=entry.urls.original;
    });return entry.duration;
  }
  async function submitBatch(root){
    if(busy.has('faceSwap'))return;
    const form=root.querySelector('form'),status=form.querySelector('[data-pipeline-status]'),error=form.querySelector('[data-pipeline-error]');
    const d=drafts.faceSwap,entries=d?.entries||[],uid=owner;
    error.textContent='';
    if(!entries.length){error.textContent='Selecione os vídeos.';return;}
    const missing=entries.find(x=>manualLuma(x)?!x.manualSheet:x.mode==='ready'?!x.readyPhoto:!x.characters.length||x.characters.some(c=>c==='luma'&&!x.sheets?.[c]));if(missing){error.textContent='Escolha a personagem e sua folha, ou envie a foto pronta para '+missing.original.name+'.';return;}
    busy.add('faceSwap');form.querySelectorAll('input,select,button').forEach(x=>x.disabled=true);
    const submitButton=form.querySelector('button[type=submit]');if(submitButton)submitButton.setAttribute?.('aria-busy','true');
    let completed=0,failures=0;
    const describe=f=>({name:f.name,size:f.size,type:f.type});
    try{
      for(const [index,entry] of entries.entries()){
        const row=root.querySelector('[data-entry="'+entry.id+'"] [data-entry-status]');
        try{
          if(uid!==cloudSession?.user?.id)throw new Error('Sessão alterada; selecione os vídeos novamente.');
          status.textContent='Vídeo '+(index+1)+' de '+entries.length+' · '+entry.original.name;
          if(row)row.textContent='Buscando primeiro frame válido e preparando envio…';
          const genjutsu=directProduction(entry)||(entry.workflow||defaultVideoWorkflow)==='genjutsu';
          if((genjutsu||(entry.workflow||defaultVideoWorkflow)==='genjutsu_v3')&&(!['video/mp4','video/webm','video/quicktime'].includes(entry.original.type)||entry.original.size>30*1024*1024))throw new Error('GENJUTSU: use MP4, WebM ou MOV de até 30 MiB.');
          const seconds=genjutsu?await videoDuration(entry):null;
          entry.workflowLocked=true;lockWorkflows(root);
          if(neonSheets()&&directProduction(entry)){
            const manual=manualLuma(entry);
            if(manual?!entry.manualSheet:!safeImage(entry.readyPhoto))throw new Error(manual?'A folha manual da Luma está indisponível.':'Selecione uma foto pronta válida de até 10 MB.');
            const variant=manual?'luma_manual:'+entry.manualSheet:'ready';
            const id=entry.variantIds[variant]||(entry.variantIds[variant]=crypto.randomUUID());
            const ticket=await request('image-pipeline-ticket',{source:sources.faceSwap,job_id:id,workflow_key:'genjutsu',input_mode:'manual_frame',duration_seconds:seconds,original:describe(entry.original),...(manual?{character_id:'luma',sheet_id:entry.manualSheet}:{reference:describe(entry.readyPhoto)})});
            if(!ticket.registered){
              if(manual&&ticket.reference)throw new Error('O servidor não reconheceu a folha manual. Atualize a página.');
              const uploads=[uploadFaceSwapPart(ticket.original,entry.original,()=>{})];
              if(!manual)uploads.push(uploadFaceSwapPart(ticket.reference,entry.readyPhoto,()=>{}));
              await Promise.all(uploads);
              if(uid!==cloudSession?.user?.id)throw new Error('Sessão alterada durante o envio.');
              await request('image-pipeline-complete',{job_id:ticket.job_id});
            }
            entry.sent=true;entry.error='';completed++;if(row)row.textContent=manual?'Luma — Folha manual encaminhada ao GENJUTSU.':'Foto pronta encaminhada ao GENJUTSU.';continue;
          }
          entry.reference=entry.reference||new File([await extractFirstFrameBlob(entry.urls.original,{skipBlank:true})],'primeiro-frame.jpg',{type:'image/jpeg'});
          for(const c of characters.filter(c=>entry.characters.includes(c.id))){
            if(uid!==cloudSession?.user?.id)throw new Error('Sessão alterada durante o envio.');
            const variant=(entry.workflow||defaultVideoWorkflow)+':'+c.id+(entry.sheets?.[c.id]?':'+entry.sheets[c.id]:'');const id=entry.variantIds[variant]||(entry.variantIds[variant]=crypto.randomUUID());
            if(row)row.textContent='Preparando upload para '+c.name+'…';
            const ticket=await request('image-pipeline-ticket',{source:sources.faceSwap,job_id:id,character_id:c.id,...(entry.sheets?.[c.id]?{sheet_id:entry.sheets[c.id]}:{}),workflow_key:entry.workflow||defaultVideoWorkflow,...(genjutsu?{duration_seconds:seconds}:{}),original:describe(entry.original),reference:describe(entry.reference)});
            if(!ticket.registered){
              const total=entry.original.size+(ticket.same_input?0:entry.reference.size);
              let sentVideo=0,sentFrame=0,lastPaint=0;
              const paint=()=>{
                const now=Date.now();if(now-lastPaint<120)return;lastPaint=now;
                const pct=Math.min(100,Math.floor(100*(sentVideo+sentFrame)/Math.max(1,total)));
                if(row?.isConnected)row.textContent='Enviando '+c.name+' · '+pct+'%';
              };
              const uploads=[uploadFaceSwapPart(ticket.original,entry.original,bytes=>{sentVideo=bytes;paint();})];
              if(!ticket.same_input)uploads.push(uploadFaceSwapPart(ticket.reference,entry.reference,bytes=>{sentFrame=bytes;paint();}));
              await Promise.all(uploads);
              if(row?.isConnected)row.textContent='Confirmando arquivos de '+c.name+'…';
              if(uid!==cloudSession?.user?.id)throw new Error('Sessão alterada durante o envio.');
              await request('image-pipeline-complete',{job_id:ticket.job_id});
            }
          }
          entry.sent=true;entry.error='';completed++;if(row)row.textContent='Envio confirmado. Processamento automático na fila.';
        }catch(err){failures++;entry.error=err.message;if(row)row.textContent=err.message;if(uid!==cloudSession?.user?.id)break;}
      }
      if(uid===cloudSession?.user?.id&&drafts.faceSwap===d){
        for(const entry of entries.filter(x=>x.sent))Object.values(entry.urls).forEach(url=>URL.revokeObjectURL(url));
        d.entries=entries.filter(x=>!x.sent);drawBatch(root);
        status.textContent=completed+' vídeo(s) enviado(s).'+(failures?' '+failures+' com envio pendente; tente novamente.':' O processamento continua automaticamente.');
        if(failures)error.textContent='Os envios confirmados foram preservados. Confira os vídeos restantes.';
      }
      await refresh();
    }finally{busy.delete('faceSwap');form.querySelectorAll('input,select,button').forEach(x=>x.disabled=false);submitButton?.removeAttribute?.('aria-busy');lockWorkflows(root);}
  }
  function resetOwner(){
    const id=cloudSession?.user?.id||'';if(id===owner)return;
    owner=id;generation++;jobs=[];previewCache.clear();resultCache.clear();characterRequest=null;photoOptionsRequest=null;pinnedPhotoIds.clear();sheets=[];sheetLibraryRequest=null;
    for(const url of characterPreviewUrls.values())if(url?.startsWith("blob:"))URL.revokeObjectURL(url);
    characterPreviewUrls.clear();
    for(const key of Object.keys(viewFilters))delete viewFilters[key];for(const key of Object.keys(searchTerms))delete searchTerms[key];
    for(const [key,d] of Object.entries(drafts)){Object.values(d.urls||{}).forEach(url=>URL.revokeObjectURL(url));for(const entry of d.entries||[])Object.values(entry.urls||{}).forEach(url=>URL.revokeObjectURL(url));delete drafts[key];}
    for(const id of Object.keys(sources)){const root=document.getElementById(id);if(root){root.replaceChildren();delete root.dataset.pipelineMounted;}}
  }
  const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const request=(action,body,method='POST')=>cloudFetch('?action='+action,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  function resultRequest(path){
    const key=owner+':'+path,cached=resultCache.get(key);
    if(cached&&cached.until>Date.now())return cached.promise;
    const promise=cloudFetch(path).catch(err=>{resultCache.delete(key);throw err;});
    resultCache.set(key,{promise,until:Date.now()+10*60000});
    if(resultCache.size>80)resultCache.delete(resultCache.keys().next().value);
    return promise;
  }
  async function showOriginal(root,id){
    const uid=owner,token=crypto.randomUUID(),box=root.querySelector('[data-studio-result]')||root.querySelector('[data-result="'+id+'"]');
    if(!box)return;box.dataset.resultToken=token;box.dataset.selectedJob=id;
    box.innerHTML='<p class="studio-empty" role="status">Carregando vídeo original…</p>';
    const valid=()=>uid===cloudSession?.user?.id&&box.isConnected&&box.dataset.resultToken===token;
    try{
      const r=await resultRequest('?resource=image-pipeline-preview&kind=original&id='+encodeURIComponent(id));if(!valid())return;
      box.innerHTML='<div class="studio-result-body"><video controls playsinline preload="metadata" aria-label="Vídeo original"></video></div><div class="studio-result-actions"><button type="button" class="btn" data-download-original="'+e(id)+'">Baixar vídeo original</button></div>';
      box.querySelector('video').src=r.url;
    }catch(err){if(valid()){box.replaceChildren();const msg=document.createElement('p');msg.className='studio-empty';msg.textContent='Não foi possível abrir o original: '+err.message;box.append(msg);}}
  }
  async function showResult(root,id){
    const uid=owner,token=crypto.randomUUID(),box=root.querySelector('[data-studio-result]')||root.querySelector('[data-result="'+id+'"]');
    if(!box)return;box.dataset.resultToken=token;box.dataset.selectedJob=id;
    box.innerHTML='<p class="studio-empty" role="status">Carregando resultado…</p>';
    const valid=()=>uid===cloudSession?.user?.id&&box.isConnected&&box.dataset.resultToken===token;
    try{
      const r=await resultRequest('?resource=image-pipeline-result&id='+encodeURIComponent(id));if(!valid())return;
      box.innerHTML='<div class="studio-result-body"></div><div class="studio-result-actions"><button type="button" class="btn" data-enlarge="'+e(id)+'">Ampliar</button><button type="button" class="btn primary" data-download="'+e(id)+'">Baixar '+(r.type==='video'?'vídeo':'imagem')+'</button>'+(r.type==='video'?'<button type="button" class="btn" data-calendar="'+e(id)+'">Calendário</button>':'')+'</div>';
      const body=box.querySelector('.studio-result-body');
      if(r.type==='video'){body.innerHTML='<video controls playsinline preload="metadata" aria-label="Vídeo final"></video>';body.firstChild.src=r.url;return;}
      try{
        // The native frame endpoint returns the actual target/reference, never the model sheet.
        const before=await resultRequest('?resource=face-swap-preview&kind=frame&id='+encodeURIComponent(id));if(!valid())return;
        if(!window.CloudentStudio?.comparison)throw new Error('Comparador indisponível');
        window.CloudentStudio.comparison(body,before.url,r.url);
      }catch{if(valid()){body.innerHTML='<img alt="Imagem final"><p class="studio-compare-hint">Original indisponível para comparação. Resultado preservado.</p>';body.firstChild.src=r.url;}}
    }catch(err){if(valid()){box.replaceChildren();const msg=document.createElement('p');msg.className='studio-empty';msg.textContent='Não foi possível abrir o resultado: '+err.message;box.append(msg);}}
  }
  async function showComparison(root,id){
    const uid=owner,box=root.querySelector('[data-studio-result]')||root.querySelector('[data-result="'+id+'"]');if(!box)return;
    const token=crypto.randomUUID();box.dataset.resultToken=token;box.dataset.selectedJob=id;box.innerHTML='<p class="studio-empty" role="status">Carregando comparação…</p>';
    const valid=()=>uid===cloudSession?.user?.id&&box.isConnected&&box.dataset.resultToken===token;
    try{
      const [before,after]=await Promise.all([resultRequest('?resource=face-swap-preview&kind=frame&id='+encodeURIComponent(id)),resultRequest('?resource=image-pipeline-preview&id='+encodeURIComponent(id))]);if(!valid())return;
      box.innerHTML='<div class="studio-result-body"></div><div class="studio-result-actions"><button type="button" class="btn" data-open="'+e(id)+'">Ver vídeo final</button></div>';
      window.CloudentStudio.comparison(box.querySelector('.studio-result-body'),before.url,after.url);
    }catch(err){if(valid()){box.replaceChildren();const p=document.createElement('p');p.className='studio-empty';p.textContent='Comparação indisponível: '+err.message;box.append(p);}}
  }
  async function refresh(){
    if(loading||!cloudSession||!sources[currentPage])return;loading=true;
    const g=++generation,uid=cloudSession.user?.id;
    try{
      if(['faceSwapPhoto','faceSwap'].includes(currentPage)&&typeof NEON_BACKEND!=='undefined'&&NEON_BACKEND){
        await request('neon-photo-tick',{}).catch(()=>{});
      }
      if(typeof loadPanelViews==='function')await loadPanelViews();const r=await cloudFetch('?resource=image-pipeline');if(g!==generation||uid!==cloudSession?.user?.id)return;jobs=r.jobs||[];drawJobs();}
    catch(err){const root=document.querySelector('#'+currentPage+' [data-pipeline-error]');if(root)root.textContent=err.message;}
    finally{loading=false;}
  }
  const pipelineStatus=j=>j.meta?.source===sources.faceSwap&&j.production?j.production.status:j.status;
  function label(j){
    const m=j.meta||{};
    if(m.video_workflow?.key==='genjutsu_v3'&&m.pipeline_status==='CONTROL_MOTION_RUNNING')return m.upscale_skipped?'Face Swap ✓ · GENJUTSU V3 processando…':'Face Swap ✓ · GENJUTSU V3 processando…';
    if(m.video_workflow?.key==='genjutsu_v3'&&m.pipeline_status==='CONTROL_MOTION_WAITING')return m.upscale_skipped?'Face Swap ✓ · GENJUTSU V3 aguardando…':'Face Swap ✓ · GENJUTSU V3 aguardando…';
    if(m.video_workflow?.key==='genjutsu_v3'&&m.pipeline_status==='UPSCALE_SKIPPED')return 'Face Swap ✓ · Encaminhando ao GENJUTSU V3…';
    if(m.provider_queue_waiting&&!j.runninghub_task_id&&j.status==='waiting')return 'Aguardando vaga no RunningHub';
    if(j.production?.status==='ready')return 'Vídeo pronto';
    if(pipelineStatus(j)==='ready')return m.source==='face_swap_natural'?'Vídeo pronto':'Imagem pronta';
    if(m.input_mode==='manual_frame'&&j.production){return 'Foto pronta · GENJUTSU '+({running:'gerando vídeo',queued:'na fila',failed:'com falha',cancelled:'cancelado'}[j.production.status]||'aguardando');}
    if(m.neon_photo&&m.video_workflow?.key==='genjutsu'&&m.stage==='control_motion'){
      const next={running:'gerando vídeo',queued:'na fila do RunningHub',uploading:'enviando ao RunningHub',failed:'com falha',cancelled:'cancelado'}[j.production?.status]||'aguardando na fila';
      return 'Face Swap concluído · GENJUTSU '+next;
    }
    if(j.status==='failed'||j.production?.status==='failed')return 'Falha em '+({face_swap:'Face Swap',upscale:'Upscale',control_motion:'Control Motion'}[m.error_stage||m.stage]||'processamento');
    return {UPLOADING:'Aguardando upload',UPLOADED:'Arquivos enviados',FACE_SWAP_RUNNING:'Face Swap processando…',FACE_SWAP_COMPLETED:'Face Swap concluído',UPSCALE_RUNNING:'Face Swap ✓ · Upscale processando…',CONTROL_MOTION_RUNNING:'Face Swap ✓ · Vídeo em processamento…',COMPLETED:'Concluído'}[m.pipeline_status]||'Aguardando';
  }
  function queueState(j){
    if(j.meta?.video_workflow?.key==='genjutsu_v3'&&j.meta?.pipeline_status==='CONTROL_MOTION_RUNNING')return false;
    const p=['control_motion','motion'].includes(j.meta?.stage)?j.production:null;
    const status=p?.status||j.status;
    return !['failed','ready','cancelled'].includes(status)&&(
      ['waiting','motion_waiting','queued'].includes(status)||p?.meta?.provider_queue_waiting===true||j.meta?.stage!=='control_motion'&&j.meta?.provider_queue_waiting===true);
  }
  function pipelineSteps(j){
    const m=j.meta||{},ready=pipelineStatus(j)==='ready';
    const natural=m.source==='face_swap_natural',manual=m.source==='upscale_manual';
    const steps=[{key:'upload',name:manual?'Imagem':natural?'Upload':'Imagens',done:m.stage!=='upload'}];
    if(!manual&&m.input_mode!=='manual_frame')steps.push({key:'face_swap',name:'Face Swap',done:!!m.face_swap_result});
    // Skip the Upscale step for V3 when no Upscale provider task was started.
    // Previously-started Upscale jobs retain their visible progress and history.
    const directV3=natural&&!m.upscale_result&&
      (m.upscale_skipped||m.stage!=='upscale'||!j.runninghub_task_id);
    if(m.upscale_result||(m.stage==='upscale'&&j.runninghub_task_id))steps.push({key:'upscale',name:'Upscale',done:!!m.upscale_result||ready&&!natural});
    if(natural)steps.push({key:'control_motion',name:workflowLabel(j),done:ready});
    if(ready)steps.forEach(step=>step.done=true);
    const cancelled=m.stage==='control_motion'&&(j.status==='cancelled'||j.production?.status==='cancelled');
    const failed=pipelineStatus(j)==='failed',queued=!cancelled&&!ready&&!failed&&queueState(j);
    const current=steps.findIndex(step=>!step.done);
    steps.forEach((step,index)=>step.state=step.done?'done':index===current?(cancelled?'waiting':failed?'failed':queued?'queued':'active'):'waiting');
    return {steps,ready,failed,queued,cancelled,done:steps.filter(step=>step.done).length,current};
  }
  async function fillJobPreviews(node,rows){
    const uid=owner;
    for(const j of rows){
      const target=node.querySelector('[data-pipeline-preview="'+j.id+'"]');if(!target)continue;
      const finishedPhoto=j.meta?.source===sources.faceSwapPhoto&&j.status==='ready'&&!!j.result_storage_path;
      const resource=finishedPhoto?'image-pipeline-result':'image-pipeline-preview';
      const version=finishedPhoto?j.result_storage_path:j.meta?.upscale_result?.path||j.meta?.face_swap_result?.path||j.frame_storage_path;
      const key=uid+':'+j.id+':'+resource+':'+version;
      try{
        let saved=previewCache.get(key);
        if(!saved||saved.expires<Date.now()){
          const pending=cloudFetch('?resource='+resource+'&id='+encodeURIComponent(j.id));
          saved={pending,expires:Date.now()+15*60*1000};previewCache.set(key,saved);
        }
        const preview=await saved.pending;
        if(uid!==cloudSession?.user?.id||!target.isConnected)continue;
        let link=target.querySelector('a');if(!link){link=document.createElement('a');link.target='_blank';link.rel='noopener noreferrer';target.prepend(link);}
        const previewLabel=preview.label||'Prévia';
        link.href=preview.url;link.title='Abrir imagem em tamanho original';link.setAttribute('aria-label','Abrir '+previewLabel+' em tamanho original (nova aba)');
        let img=link.querySelector('img');if(!img){img=document.createElement('img');img.alt=finishedPhoto?'Imagem final do Face Swap':'Prévia do processamento';img.loading='lazy';link.append(img);}
        img.onload=()=>target.querySelector('.pipeline-job-placeholder')?.remove();
        img.onerror=()=>{img.remove();const hint=target.querySelector('.pipeline-job-placeholder span');if(hint)hint.textContent='Prévia indisponível';};
        img.src=preview.url;
        const tag=target.querySelector('.pipeline-preview-tag');if(tag)tag.textContent=previewLabel+' · Ampliar ↗';
      }catch{previewCache.delete(key);const hint=target.querySelector('.pipeline-job-placeholder span');if(hint)hint.textContent='Prévia indisponível';}
    }
  }
  function drawJobs(){
    const node=document.querySelector('#'+currentPage+' [data-pipeline-jobs]');if(!node)return;
    const rank=j=>pipelineStatus(j)==='cancelled'&&j.meta?.stage==='control_motion'?4:pipelineStatus(j)==='ready'?2:pipelineStatus(j)==='failed'?3:queueState(j)?1:0;
    const stageRank=j=>({face_swap:0,upscale:1,control_motion:2}[j.meta?.stage]??3);
    const allRows=jobs.filter(j=>j.meta.source===sources[currentPage]);
    const visibleRows=(typeof panelVisibleRows==='function'?panelVisibleRows(currentPage,allRows):allRows).sort((a,b)=>rank(a)-rank(b)||(rank(a)===1?stageRank(a)-stageRank(b):0)||String(a.created_at||'').localeCompare(String(b.created_at||''))||a.id.localeCompare(b.id));
    const dock=document.querySelector('#'+currentPage+' [data-studio-result]');
    if(dock?.dataset.selectedJob&&!visibleRows.some(j=>j.id===dock.dataset.selectedJob)){delete dock.dataset.selectedJob;delete dock.dataset.resultToken;dock.innerHTML='<p class="studio-empty">Selecione um resultado na lista.</p>';}
    const filter=viewFilters[currentPage]||'all',term=(searchTerms[currentPage]||'').trim().toLocaleLowerCase('pt-BR');
    const rows=visibleRows.filter(j=>(filter==='all'||filter==='active'&&rank(j)<2||filter==='ready'&&rank(j)===2||filter==='failed'&&rank(j)===3)&&(!term||String(j.original_file_name+' '+(j.meta?.character_name||'')).toLocaleLowerCase('pt-BR').includes(term)));
    const signature=JSON.stringify([filter,term,typeof panelViews==='undefined'?null:panelViews[currentPage],rows.map(j=>[j.id,j.status,j.meta?.pipeline_status,j.result_storage_path,j.meta?.face_swap_result?.path,j.meta?.upscale_result?.path,j.last_error,j.production?.last_error,j.meta?.provider_queue_waiting,j.meta?.queue_reason,j.production?.meta?.provider_queue_waiting,j.production?.status,j.production?.progress])]);
    if(node.dataset.signature===signature)return;node.dataset.signature=signature;
    const groups=['Em processamento','Na fila','Concluídos','Precisam de atenção','Cancelados'];
    const counts=groups.map((_,i)=>rows.filter(j=>rank(j)===i).length);
    let previous=-1,previousStage='',queuePositions={};
    const stageNames={face_swap:'Face Swap',upscale:'Upscale',control_motion:'Vídeo final'};
    const stageSummary='<div class="pipeline-queue-summary" aria-label="Filas por etapa">'+Object.entries(stageNames).map(([stage,name])=>'<span>'+name+' · <strong>'+rows.filter(j=>rank(j)<2&&j.meta.stage===stage).length+'</strong> pendentes</span>').join('')+'</div>';
    const summary=stageSummary+'<div class="pipeline-queue-summary" role="status">'+['Processando','Aguardando','Concluídos','Atenção','Cancelados'].map((name,i)=>'<span><strong>'+counts[i]+'</strong> '+name+'</span>').join('')+'</div>';
    node.innerHTML=(typeof panelViewToolbar==='function'?panelViewToolbar(currentPage,rows):'')+(rows.length?summary+rows.map((j,index)=>{
      const group=rank(j),stage=j.meta.stage;let heading=previous!==group?'<h3 class="pipeline-group-title">'+groups[group]+'</h3>':'';
      if(group===1&&(previous!==group||previousStage!==stage))heading+='<h4 class="pipeline-group-title">Fila de '+e(stageNames[stage]||'processamento')+'</h4>';
      previous=group;previousStage=stage;
      const state=pipelineSteps(j),{ready,failed,steps,queued,cancelled}=state;
      const retry=j.status==='failed'&&j.meta.provider_failed&&!j.meta.dispatch_uncertain;
      const current=state.current>=0?steps[state.current].name:'';
      if(queued)queuePositions[stage]=(queuePositions[stage]||0)+1;
      const v3Bypass=stage==='upscale'&&j.meta?.source==='face_swap_natural'&&!j.runninghub_task_id&&!j.meta?.upscale_result;
      const preparing=queued&&stage==='upscale'&&!j.runninghub_task_id&&!j.meta.provider_queue_waiting&&j.meta.queue_reason!=='provider_capacity';
      const title=cancelled?'Cancelado':ready?(j.meta.source==='face_swap_natural'?'Vídeo final pronto':'Imagem final pronta'):failed?'Falha em '+current:preparing?(v3Bypass?'Encaminhando ao GENJUTSU V3':'Preparando Upscale'):queued?'Na fila de '+current:current+' em processamento';
      const subtitle=cancelled?'Espera cancelada · vídeo original e imagem final preservados':ready?'Concluído · resultado disponível para visualizar e baixar':failed?'As etapas concluídas foram preservadas':preparing?(v3Bypass?'Foto do Face Swap pronta · Upscale dispensado.':'Imagem salva · encaminhamento automático ao Upscale.'):queued?(stage==='upscale'?(v3Bypass?'Face Swap salvo · aguardando envio direto ao GENJUTSU V3.':j.meta.source==='upscale_manual'?'Imagem enviada · aguardando sua vez no Upscale.':'Face Swap salvo · aguardando vaga confirmada no provedor.'):stage==='control_motion'?'Imagem final salva · aguardando na fila de '+workflowLabel(j)+'.':'Fila própria de Face Swap · inicia quando houver vaga na RunningHub.'):state.done+' de '+steps.length+' etapas concluídas · processamento automático';
      const deletable=['ready','failed','cancelled'].includes(pipelineStatus(j))&&!j.meta.dispatch_uncertain;
      return heading+'<article class="card pipeline-job" style="--stages:'+steps.length+'">'+
        '<figure class="pipeline-job-preview" data-pipeline-preview="'+j.id+'"><div class="pipeline-job-placeholder"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="m4 17 5-5 4 4 3-3 5 5"/><circle cx="15" cy="8" r="2"/></svg><span>Carregando prévia</span></div><figcaption class="pipeline-preview-tag">Prévia</figcaption></figure>'+
        '<div class="pipeline-job-info"><div class="pipeline-job-head"><span class="pipeline-job-number">'+(queued?'FILA '+String(queuePositions[stage]).padStart(2,'0'):'VÍDEO '+String(jobs.filter(x=>x.meta.source===sources[currentPage]).slice().sort((a,b)=>String(a.created_at||'').localeCompare(String(b.created_at||''))||a.id.localeCompare(b.id)).findIndex(x=>x.id===j.id)+1).padStart(2,'0'))+'</span><strong class="pipeline-job-name" title="'+e(j.original_file_name)+'">'+e(j.original_file_name)+'</strong><span class="pipeline-job-badge '+(ready?'ready':failed?'failed':'')+'">'+(cancelled?'CANCELADO':ready?'CONCLUÍDO':failed?'ATENÇÃO':preparing?'PREPARANDO':queued?'NA FILA':'PROCESSANDO')+'</span></div>'+
        (j.meta.source==='face_swap_natural'?'<span class="pipeline-character-tag">'+e(workflowLabel(j))+'</span>':'')+(j.meta.character_name?'<span class="pipeline-character-tag studio-model-tag" data-character="'+e(window.CloudentStudio?.modelOf?.(j)||'')+'">'+e(j.meta.character_name)+'</span>':'')+'<p class="pipeline-job-current"><span class="pipeline-status-dot"></span>'+e(title)+'</p><p class="pipeline-job-subtitle">'+e(subtitle)+'</p>'+
         ((j.status==='running'&&j.started_at&&['face_swap','upscale'].includes(stage))?'<p class="pipeline-live-timer" role="timer" data-pipeline-started="'+e(j.started_at)+'">'+e(elapsedText(j.started_at))+'</p>':'')+
        '<div class="pipeline-stage-track" role="progressbar" aria-label="Etapas concluídas" aria-valuemin="0" aria-valuemax="'+steps.length+'" aria-valuenow="'+state.done+'" aria-valuetext="'+e(title)+'">'+steps.map(step=>'<span class="pipeline-stage-segment '+step.state+'"></span>').join('')+'</div>'+
        '<ol class="pipeline-step-list">'+steps.map((step,i)=>'<li class="pipeline-step '+step.state+'" '+(step.state==='active'?'aria-current="step"':'')+'><span class="pipeline-step-icon">'+(step.done?'✓':step.state==='failed'?'!':i+1)+'</span><span>'+step.name+'</span></li>').join('')+'</ol>'+
        ((j.last_error||j.production?.last_error)?'<p class="'+(failed?'pipeline-job-error':'pipeline-job-notice')+'">'+e(j.last_error||j.production?.last_error)+'</p>':'')+
        '<div class="pipeline-job-actions">'+(j.meta.genjutsu_v3_job_id?'<button type="button" class="btn" data-open-v3>Abrir GENJUTSU V3</button>':'')+(j.meta.source==='face_swap_natural'?'<button type="button" class="btn" data-original="'+j.id+'">▷ Vídeo original</button>':'')+(j.meta.source==='face_swap_natural'&&(j.meta.upscale_result||j.meta.face_swap_result)?'<button type="button" class="btn" data-compare="'+j.id+'">Comparar imagem</button>':'')+(ready&&!j.meta.genjutsu_v3_job_id?'<button type="button" class="btn primary" data-open="'+j.id+'">Ver resultado</button><button type="button" class="btn" data-download="'+j.id+'">↓ Baixar</button>':'')+(ready&&!j.meta.genjutsu_v3_job_id&&j.meta.source==='face_swap_natural'?'<button type="button" class="btn" data-calendar="'+j.id+'">Adicionar ao calendário</button>':'')+(stage==='control_motion'&&j.status==='waiting'&&j.production?.status==='motion_waiting'?'<button type="button" class="btn" data-cancel="'+j.id+'">Cancelar espera</button>':'')+(retry&&!(stage==='control_motion'&&j.meta.genjutsu_v3_job_id)?'<button type="button" class="btn" data-retry="'+j.id+'">Tentar etapa novamente</button>':'')+'<button type="button" class="btn pipeline-delete" data-delete="'+j.id+'" '+(deletable?'':'disabled title="Disponível após o processamento"')+'>Excluir</button></div></div><div data-result="'+j.id+'"></div></article>';
    }).join(''):'<div class="card"><p class="muted">Envie um arquivo para acompanhar as etapas e a prévia aqui.</p></div>');
    fillJobPreviews(node,rows);
    tickPipelineTimers();
  }
  function render(page){
    resetOwner();syncPhotoCharacters();
    if(page==='upscale'){showPage('faceSwap');return;}if(!sources[page])return;
    const root=document.getElementById(page);if(!root)return;
    if(root.dataset.pipelineMounted==='12'){drawJobs();refresh();if(neonSheets())refreshSheets(root);return;}
    root.dataset.pipelineMounted='12';
    const photo=page==='faceSwapPhoto',natural=page==='faceSwap';
    const tabs='<nav class="studio-tabs" aria-label="Modo de produção">'+[['faceSwap','Produção automática'],['faceSwapPhoto','Apenas foto']].map(([id,label])=>'<button type="button" '+(id===page?'aria-current="page" ':'')+'class="btn '+(id===page?'primary':'')+'" data-mode="'+id+'">'+label+'</button>').join('')+'</nav>';
    const upload=(kind,title,help)=>'<div class="studio-form-inputs"><label class="studio-upload" '+(natural?'data-batch-drop':'')+'><input name="'+kind+'" type="file" accept="'+(natural?'video/*':'image/jpeg,image/png,image/webp')+'" '+(natural?'multiple':photo&&kind==='original'?'':'required')+'><span><b>'+title+'</b><small>'+help+'</small>'+(natural?'<small data-drop-hint hidden>Solte os vídeos aqui</small>':'')+'</span><span class="studio-upload-action">Escolher '+(natural?'vídeos':'foto')+'</span><div data-preview="'+kind+'"></div></label><button class="btn" type="button" data-remove="'+kind+'">Remover '+(kind==='reference'?'foto alvo':natural?'vídeos':'imagem')+'</button></div>';
    root.classList?.add('studio-page');
    root.innerHTML='<div class="face-swap-shell">'+(window.CloudentPoints?.header()||'')+'<div class="studio-page-header"><div><span class="studio-eyebrow">FACE SWAP</span><h2>'+titles[page]+'</h2><p>'+(natural?'Envie seus vídeos e escolha uma ou mais modelos para cada arquivo.':photo?'Escolha a modelo e a foto alvo. Compare o original com a imagem final.':'Melhore a imagem e confira a diferença antes de baixar.')+'</p></div></div>'+tabs+'<div class="'+(natural?'':'studio-image-workspace')+'"><div class="card studio-input-card">'+sheetManager()+'<form data-pipeline-form><div class="studio-form-inputs">'+(photo?characterSelector(true)+'<div data-custom-model hidden>'+upload('original','Foto da sua modelo','JPG, PNG ou WebP · até 10 MB. Esta foto define a identidade.')+'</div>':upload('original',natural?'Adicionar vídeos':photo?'Foto da modelo':'Imagem para upscale',natural?'Selecione vários arquivos de uma vez.':photo?'Modelo fixada ou uma foto enviada por você.':'JPG, PNG ou WebP'))+(photo?upload('reference','Foto alvo','Envie apenas a foto de referência onde a personagem será aplicada.'):'')+'</div>'+(natural?'<div data-batch-list></div>':'')+'<div class="studio-submit-bar"><small '+(natural?'data-batch-count':'')+'>'+(natural?'0 vídeos selecionados':'A tarefa roda no servidor. Volte a esta aba para carregar o resultado.')+'</small><button class="btn primary" type="submit">'+(natural?'Iniciar produção':photo?'Gerar imagem':'Iniciar upscale')+'</button></div><p role="status" data-pipeline-status></p><p role="alert" data-pipeline-error></p></form></div>'+(natural?'':'<aside class="card studio-result-dock"><h3>Comparar resultado</h3><div data-studio-result><div class="studio-empty"><span>↔</span><b>Antes e depois, no mesmo lugar</b><p>Abra um resultado concluído abaixo para comparar arrastando a linha central.</p></div></div></aside>')+'</div><div class="studio-queue-head"><h3>'+(natural?'Fila de produção':'Resultados recentes')+'</h3><button class="btn" type="button" data-refresh>Atualizar</button></div><div class="studio-filters" aria-label="Filtrar resultados">'+[['all','Todos'],['active','Em produção'],['ready','Prontos'],['failed','Erro']].map(([key,label])=>'<button type="button" class="btn" data-filter="'+key+'" aria-pressed="'+((viewFilters[page]||'all')===key)+'">'+label+'</button>').join('')+'<input type="search" data-pipeline-search aria-label="Buscar por nome ou modelo" placeholder="Buscar vídeo ou modelo" value="'+e(searchTerms[page]||'')+'"></div><div class="'+(natural?'studio-queue-workspace':'')+'"><div class="face-swap-jobs" data-pipeline-jobs></div>'+(natural?'<aside class="card studio-result-dock"><h3>Resultado selecionado</h3><div data-studio-result><div class="studio-empty"><span>▷</span><b>Confira imagem ou vídeo</b><p>Selecione Comparar imagem ou Ver resultado em um dos vídeos da fila.</p></div></div></aside>':'')+'</div></div>';
    if(natural)bindDesktopDrop(root);
    root.oninput=evt=>{if(evt.target.hasAttribute('data-pipeline-search')){searchTerms[page]=evt.target.value;drawJobs();}};
    root.onchange=evt=>{
      if(busy.has(page))return;
      const manager=evt.target.closest('[data-sheet-manager]');
      if(manager){if(evt.target.hasAttribute('data-manager-character'))showManager(root);else if(evt.target.hasAttribute('data-manager-sheet'))showManager(root,evt.target.value);return;}
      if(evt.target.hasAttribute('data-sheet-select')){
        if(photo){const d=drafts[page];if(!d)return;d.sheet=evt.target.value;d.variantIds={};syncSheetChoices(root,d,true);}
        else {const entry=drafts.faceSwap?.entries?.find(x=>x.id===evt.target.closest('[data-entry]')?.dataset.entry);if(entry&&!entry.workflowLocked){entry.sheets[evt.target.dataset.sheetSelect]=evt.target.value;syncSheetChoices(evt.target.closest('[data-entry]'),entry);}}
        return;
      }
      if(page==='faceSwap'&&['production_mode','ready_photo'].includes(evt.target.name)){
        const entry=drafts.faceSwap?.entries?.find(x=>x.id===evt.target.closest('[data-entry]')?.dataset.entry);if(!entry||entry.workflowLocked)return;
        if(evt.target.name==='production_mode'){entry.mode=evt.target.value;entry.workflow=defaultVideoWorkflow;drawBatch(root);}
        else {const f=evt.target.files?.[0];if(!safeImage(f)){root.querySelector('[data-pipeline-error]').textContent='Use JPG, PNG ou WebP de até 10 MB.';evt.target.value='';return;}if(entry.urls.ready)URL.revokeObjectURL(entry.urls.ready);entry.readyPhoto=f;entry.urls.ready=URL.createObjectURL(f);drawBatch(root);}
        return;
      }
      if(page==='faceSwap' &&evt.target.name==='original'){selectBatchFiles(root,[...evt.target.files]);evt.target.value='';return;}
      if(page==='faceSwap'&&evt.target.name==='video_workflow'){const entry=drafts.faceSwap?.entries?.find(x=>x.id===evt.target.closest('[data-entry]')?.dataset.entry);if(!entry)return;if(entry.workflowLocked){evt.target.value=entry.workflow||defaultVideoWorkflow;return;}if(videoWorkflows.some(w=>w.key===evt.target.value))entry.workflow=evt.target.value;return;}
      if(page==='faceSwap'&&evt.target.name==='character'){
        const entry=drafts.faceSwap?.entries?.find(x=>x.id===evt.target.closest('[data-entry]')?.dataset.entry);if(!entry)return;const row=evt.target.closest('[data-entry]');entry.characters=[...row.querySelectorAll('input[name=character]:checked')].map(x=>x.value);const tags=row.querySelector('.studio-entry-tags');if(tags)tags.innerHTML=characters.filter(c=>entry.characters.includes(c.id)).map(c=>'<span class="studio-model-tag" data-character="'+c.id+'">'+e(c.name)+'</span>').join('');syncSheetChoices(row,entry);row.querySelector('[data-character-count]').textContent=entry.characters.length?entry.characters.length+' vídeo(s) serão gerados para este arquivo.':'Escolha pelo menos uma modelo.';return;
      }
      if(evt.target.name==='character'){
        const d=drafts[page]||(drafts[page]={id:crypto.randomUUID(),urls:{}});d.character=evt.target.value;d.sheet='';d.id=crypto.randomUUID();d.variantIds={};
        photoSelection(root,d);return;
      }
      const f=evt.target.files?.[0];if(!f)return;
      if(photo&&(!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size<=0||f.size>10*1024*1024)){root.querySelector('[data-pipeline-error]').textContent='Use uma imagem JPG, PNG ou WebP de até 10 MB.';evt.target.value='';return;}
      root.querySelector('[data-pipeline-error]').textContent='';
      const d=drafts[page]||(drafts[page]={id:crypto.randomUUID(),urls:{}});d.id=crypto.randomUUID();d.variantIds={};d[evt.target.name]=f;
      const k=evt.target.name;if(d.urls[k])URL.revokeObjectURL(d.urls[k]);d.urls[k]=URL.createObjectURL(f);
      const p=root.querySelector('[data-preview="'+k+'"]');p.innerHTML=f.type.startsWith('video/')?'<video controls style="max-width:100%;max-height:220px"></video>':'<img alt="Prévia da imagem selecionada" style="max-width:100%;max-height:220px">';p.firstChild.src=d.urls[k];
    };
    root.querySelector('form').addEventListener('submit',evt=>{evt.preventDefault();submit(page,root);});
    void window.CloudentPoints?.load();
    root.onclick=async evt=>{
      const b=evt.target.closest('button');if(!b||(b.closest('form')&&b.type==='submit')||b.hasAttribute('data-panel-clear')||b.hasAttribute('data-panel-restore')||b.disabled||b.getAttribute('aria-busy')==='true')return;
      b.setAttribute('aria-busy','true');
      try{
        if(busy.has(page)&&b.closest('form'))return;
        if(b.closest('[data-sheet-manager]')){
          if(busy.has(page))return;
          const manager=b.closest('[data-sheet-manager]'),status=manager.querySelector('[data-sheet-status]'),uid=owner;
          if(b.hasAttribute('data-sheet-reload'))return await refreshSheets(root);
          const selected=manager.querySelector('[data-manager-sheet]').value;
          if(b.hasAttribute('data-sheet-delete')){
            if(!selected||!confirm('Excluir esta folha da biblioteca? Produções já enviadas não serão alteradas.'))return;
            await request('character-sheet-delete',{id:selected});status.textContent='Referência excluída.';await refreshSheets(root);return;
          }
          if(b.hasAttribute('data-sheet-save')){
            const file=manager.querySelector('[data-manager-file]').files?.[0],label=manager.querySelector('[data-manager-label]').value.trim(),key=manager.querySelector('[data-manager-character]').value;
            if(!safeImage(file)||!label)throw new Error('Informe um nome e uma imagem válida de até 10 MB.');
            if(selected&&!confirm('Substituir a folha selecionada? Produções anteriores serão preservadas.'))return;
            status.textContent='Salvando referência…';
            const ticket=await request('character-sheet-ticket',{character_id:key,label,file:{name:file.name,type:file.type,size:file.size},replaces_id:selected||null});
            await uploadFaceSwapPart(ticket.upload,file,()=>{});
            if(uid!==cloudSession?.user?.id)throw new Error('Sessão alterada.');
            await request('character-sheet-confirm',{id:ticket.id});status.textContent='Folha salva com sucesso.';
            manager.querySelector('[data-manager-file]').value='';await refreshSheets(root);showManager(root,ticket.id);return;
          }
          return;
        }
        if(b.dataset.removeEntry){const d=drafts.faceSwap,entry=d?.entries?.find(x=>x.id===b.dataset.removeEntry);if(entry){Object.values(entry.urls).forEach(url=>URL.revokeObjectURL(url));d.entries=d.entries.filter(x=>x!==entry);drawBatch(root);}return;}
        if(page==='faceSwap'&&b.dataset.remove==='original'){for(const entry of drafts.faceSwap?.entries||[])Object.values(entry.urls).forEach(url=>URL.revokeObjectURL(url));if(drafts.faceSwap)drafts.faceSwap.entries=[];drawBatch(root);return;}
        if(b.dataset.mode){if(busy.has(page))return;showPage(b.dataset.mode);return;}
        if(b.dataset.remove){const k=b.dataset.remove,d=drafts[page];if(d?.urls[k])URL.revokeObjectURL(d.urls[k]);if(d){delete d[k];delete d.urls[k];d.id=crypto.randomUUID();d.variantIds={};}root.querySelector('input[name="'+k+'"]').value='';root.querySelector('[data-preview="'+k+'"]').replaceChildren();if(photo)photoSelection(root,d);return;}
        if(b.hasAttribute('data-refresh'))return await refresh();
        if(b.hasAttribute('data-open-v3')){showPage('production');await window.CloudentMotionControl?.setMode('genjutsu_v3_history');return;}
        if(b.dataset.original){await showOriginal(root,b.dataset.original);return;}
        if(b.dataset.downloadOriginal){
          const id=b.dataset.downloadOriginal,uid=owner;
          const r=await resultRequest('?resource=image-pipeline-preview&kind=original&id='+encodeURIComponent(id));
          if(uid!==cloudSession?.user?.id)return;
          const response=await fetch(r.url);if(!response.ok)throw new Error('Falha ao baixar o vídeo original.');
          const blob=await response.blob();if(uid!==cloudSession?.user?.id)return;
          const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;
          a.download=jobs.find(j=>j.id===id)?.original_file_name||'video-original.mp4';a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);return;
        }
        if(b.dataset.filter){viewFilters[page]=b.dataset.filter;root.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));drawJobs();return;}
        if(b.dataset.compare){await showComparison(root,b.dataset.compare);return;}
        if(b.dataset.open){await showResult(root,b.dataset.open);return;}
        if(b.dataset.enlarge){const result=await resultRequest('?resource=image-pipeline-result&id='+encodeURIComponent(b.dataset.enlarge));if(owner!==cloudSession?.user?.id)return;const modal=document.getElementById('modalHost');if(modal){modal.innerHTML='<div class="modal production-preview-modal"><div class="modal-box production-preview-box"><div class="modal-head"><b>Resultado final</b><button type="button" class="btn" onclick="closeModal()">Fechar</button></div>'+(result.type==='video'?'<video controls playsinline></video>':'<img alt="Imagem final">')+'</div></div>';modal.querySelector('img,video').src=result.url;}return;}
        const id=b.dataset.download;
        if(id){
          b.disabled=true;const r=await resultRequest('?resource=image-pipeline-result&id='+encodeURIComponent(id));
          if(b.dataset.download){const response=await fetch(r.url);if(!response.ok)throw new Error('Falha no download');const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=(jobs.find(j=>j.id===id)?.meta?.character_name||'cloudentflow')+'-'+id+(r.type==='video'?'.mp4':blob.type==='image/jpeg'?'.jpg':blob.type==='image/webp'?'.webp':'.png');a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
          else{const p=root.querySelector('[data-result="'+id+'"]');p.innerHTML=r.type==='video'?'<video controls style="max-width:100%;max-height:520px"></video>':'<a target="_blank" rel="noopener"><img alt="Imagem final" style="max-width:100%;max-height:520px"></a>';const media=p.querySelector('img,video');media.src=r.url;const a=p.querySelector('a');if(a)a.href=r.url;}
        }
        if(b.dataset.cancel){
          if(!confirm('Cancelar a espera deste vídeo no Motion V7? O vídeo original e as imagens já prontas serão preservados.'))return;
          b.disabled=true;await request('image-pipeline-cancel',{id:b.dataset.cancel},'PATCH');await refresh();
        }
        if(b.dataset.retry){b.disabled=true;await request('image-pipeline-retry',{id:b.dataset.retry},'PATCH');await refresh();}
        if(b.dataset.delete){
          b.disabled=true;
          const id=b.dataset.delete,uid=owner;
          await request('image-pipeline-job',{id},'DELETE');
          if(uid!==cloudSession?.user?.id)return;
          generation++;
          jobs=jobs.filter(job=>job.id!==id);
          drawJobs();
          await refresh();
        }
        if(b.dataset.calendar){await loadProductionData();await openProductionScheduleModal(b.dataset.calendar,1);}
      }catch(err){(b.closest('[data-sheet-manager]')?.querySelector('[data-sheet-status]')||root.querySelector('[data-pipeline-error]')).textContent=err.message;}finally{if(b.isConnected){b.disabled=false;b.removeAttribute('aria-busy');}}
    };
    if(photo){loadCharacters(root);const d=drafts[page];if(d?.character)root.querySelector('input[value="'+d.character+'"]').checked=true;photoSelection(root,d);for(const k of ['original','reference'])if(d?.[k]){const preview=root.querySelector('[data-preview="'+k+'"]');preview.innerHTML='<img alt="Imagem selecionada" style="max-width:100%;max-height:220px">';preview.firstChild.src=d.urls[k];}}
    if(natural)drawBatch(root);
    if(neonSheets()){refreshSheets(root);root.querySelector('[data-sheet-manager]')?.addEventListener('toggle',evt=>{if(evt.target.open)refreshSheets(root);});}
    drawJobs();refresh();
    if(!timer)timer=setInterval(()=>{resetOwner();if(sources[currentPage]&&cloudSession&&!document.hidden)refresh();else if(!cloudSession){jobs=[];generation++;}},8000);
  }
  async function submit(page,root){
    if(page==='faceSwap'&&drafts.faceSwap?.entries)return submitBatch(root);
    if(busy.has(page))return;busy.add(page);
    const form=root.querySelector('form'),button=form.querySelector('button'),status=form.querySelector('[data-pipeline-status]'),error=form.querySelector('[data-pipeline-error]');
    form.querySelectorAll('input,select,button').forEach(x=>x.disabled=true);error.textContent='';form.querySelector('button[type=submit]')?.setAttribute?.('aria-busy','true');
    try{
      const submitOwner=owner,photo=page==='faceSwapPhoto';const d=drafts[page];if(photo){if(!photoCharacters.some(c=>c.id===d?.character))throw new Error('Escolha uma folha salva ou Modelo personalizada.');if(d.character==='luma'&&!d.sheet)throw new Error('Cadastre e selecione uma folha da Luma.');if(d.character==='custom'&&!d.original)throw new Error('Selecione a foto da sua modelo.');if(!d.reference)throw new Error('Selecione a foto alvo de referência.');}else if(!d?.original)throw new Error('Selecione o arquivo de entrada.');
      if(page==='faceSwap'&&!(d.characters||[]).length)throw new Error('Escolha pelo menos uma modelo.');
      if(photo&&d.character!=='custom'&&photoOptionsRequest)await photoOptionsRequest;
      let reference=d.reference;
      if(page==='faceSwap'){status.textContent='Buscando primeiro frame válido…';reference=new File([await extractFirstFrameBlob(d.urls.original,{skipBlank:true})],'primeiro-frame.jpg',{type:'image/jpeg'});}
      const describe=f=>({name:f.name,size:f.size,type:f.type});
      status.textContent='Preparando envio…';
      if(submitOwner!==cloudSession?.user?.id)throw new Error('Sessão alterada; selecione os arquivos novamente.');
      const selected=photo?[photoCharacters.find(c=>c.id===d.character)]:page==='faceSwap'?characters.filter(c=>(d.characters||[]).includes(c.id)):[null];
      if(!selected.length)throw new Error('Escolha pelo menos uma modelo.');
      d.variantIds=d.variantIds||{};let completed=0;
      for(const character of selected){
        if(submitOwner!==cloudSession?.user?.id)throw new Error('Sessão alterada; selecione os arquivos novamente.');
        const jobId=character?(d.variantIds[character.id]||(d.variantIds[character.id]=crypto.randomUUID())):d.id;
        status.textContent='Enviando '+(character?.name||'arquivos')+' · '+(completed+1)+' de '+selected.length+'…';
        const ticket=await request('image-pipeline-ticket',{source:sources[page],job_id:jobId,character_id:character?.id,...(photo&&d.sheet?{sheet_id:d.sheet}:photo&&pinnedPhotoIds.get(character?.id)?{photo_id:pinnedPhotoIds.get(character.id)}:{}),original:photo&&d.character!=='custom'?null:describe(d.original),reference:reference?describe(reference):null});
        if(!ticket.registered){
          if(!ticket.model_selected)await uploadFaceSwapPart(ticket.original,d.original,()=>{});
          if(!ticket.same_input)await uploadFaceSwapPart(ticket.reference,reference,()=>{});
          if(submitOwner!==cloudSession?.user?.id)throw new Error('Sessão alterada durante o envio.');
          await request('image-pipeline-complete',{job_id:ticket.job_id,...(photo?{source:sources[page]}:{})});
        }
        completed++;
      }
      status.textContent=selected.length+' envio(s) confirmado(s). O processamento continua automaticamente.';
      if(page==='faceSwapPhoto'){
        if(d.urls.reference)URL.revokeObjectURL(d.urls.reference);delete d.urls.reference;delete d.reference;d.id=crypto.randomUUID();d.variantIds={};form.reset();root.querySelector('input[value="'+d.character+'"]').checked=true;root.querySelector('[data-preview="reference"]').replaceChildren();photoSelection(root,d);
      }else{
        Object.values(d.urls).forEach(url=>URL.revokeObjectURL(url));delete drafts[page];form.reset();root.querySelectorAll('[data-preview]').forEach(p=>p.replaceChildren());if(page==='faceSwap')root.querySelector('[data-character-count]').textContent='Escolha pelo menos uma modelo.';
      }
      await refresh();
    }catch(err){error.textContent=err.message;status.textContent=page==='faceSwapPhoto'?'Envio da foto interrompido.':'Envio interrompido. Os vídeos já confirmados continuam na fila; tente novamente para concluir os restantes.';refresh();}
    finally{busy.delete(page);form.querySelectorAll('input,select,button').forEach(x=>x.disabled=false);if(page==='faceSwapPhoto')photoSelection(root,drafts[page]);form.querySelector('button[type=submit]')?.removeAttribute?.('aria-busy');}
  }
  document.addEventListener?.('visibilitychange',()=>{if(!document.hidden&&cloudSession&&sources[currentPage]){resetOwner();refresh();}});
  window.ImagePipeline={render,refresh,draw:drawJobs,rowsForPage:page=>jobs.filter(j=>j.meta.source===sources[page])};
  if(sources[currentPage])render(currentPage);
  setInterval(tickPipelineTimers,1000);
})();



