/* Production sync v2: cloud acknowledgements, durable pending drafts, safe refresh. */
(function(){
 'use strict';
 if(new URLSearchParams(location.search).has('register'))return;
 const PROTOCOL=2,keys=['sanxun-demo-editable-v1','sanxun-activity-roster-v1','sanxun-public-submissions-v1'];
 const prefix='sanxun-sync-v2-pending:', archivePrefix='sanxun-sync-v2-recovery:';
 const pageId=globalThis.crypto?.randomUUID?.()||newId()+'-'+Math.random().toString(36).slice(2);
 let me=null,granted=[],version=null,initialized=false,ready=false,busy=false,refreshing=false,dirty=false,blocked=false,migration=false,conflict=false,storageFailed=false,backupDownloaded=false;
 let recoveryNotice=false;
 let journalKey='',sourceJournal=null,baseSignature='',timer=null,legacy=null,cloud=null,bar,txt,backupBtn,retryBtn,adoptBtn,recoverSelect,recoverBtn,settingsBtn,initBtn,overlay,syncLayer,syncEntry;
 const read=k=>{try{return localStorage.getItem(k)}catch{return null}};
 const write=(k,v)=>{try{localStorage.setItem(k,v);return true}catch{return false}};
 const remove=k=>{try{localStorage.removeItem(k)}catch{}};
 const allKeys=()=>{try{return Object.keys(localStorage)}catch{return []}};
 const parse=(s)=>{try{return JSON.parse(s)}catch{return null}};
 const own=(o,k)=>Object.hasOwn(o,k);
 const normalized=p=>{
   const result={db:{},rosters:{},publicSubmissions:[]};
   for(const k of granted)if(Array.isArray(p?.db?.[k]))result.db[k]=p.db[k];
   if(granted.includes('活動管理')||granted.includes('參與紀錄'))for(const [k,rows] of Object.entries(p?.rosters||{}))if(Array.isArray(rows))Object.defineProperty(result.rosters,k,{value:rows,enumerable:true,writable:true,configurable:true});
   if(granted.includes('活動管理')&&Array.isArray(p?.publicSubmissions))result.publicSubmissions=p.publicSubmissions;
   return result;
 };
 const snapshot=()=>structuredClone(normalized({db,rosters,publicSubmissions}));
 // Order-independent object signature; array ordering and all field values remain significant.
 const stable=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';
 const signature=p=>{const n=normalized(p);n.rosters=Object.fromEntries(Object.entries(n.rosters).filter(([,rows])=>rows.length));return stable(n);};
 const markerKey=()=>`sanxun-sync-v2-confirmed:${me?.id}`;
 const admin=()=>!!me&&(me.admin||String(me.username||'').toLowerCase()==='boss');
 const editorOpen=()=>!!document.querySelector('#editOverlay,#sx-booking-overlay,.modalBackdrop');
 function lock(on){
   // Keep navigation and recovery controls usable once authentication is confirmed.
   for(const node of [document.querySelector('#side'),document.querySelector('header.top')])if(node)node.inert=!me;
   const content=document.querySelector('#content');if(content)content.inert=on;
   if(bar)bar.dataset.locked=on?'yes':'no';
   updateEntry();
 }
 function status(message,kind='ok'){
   if(!bar)return;txt.textContent=message+(recoveryNotice?'｜舊資料已保留於本機備份，請管理員比對。':'');bar.dataset.kind=kind;
   backupBtn.hidden=(kind==='ok'&&!admin()&&!recoveryNotice)||!me;retryBtn.hidden=(!dirty&&!blocked&&!storageFailed)&&kind!=='error';
   retryBtn.disabled=busy||refreshing||migration;
   adoptBtn.hidden=!(migration||conflict);recoverBtn.hidden=recoverSelect.hidden=!migration||!recoverSelect.options.length;
   initBtn.hidden=!(me?.admin&&!initialized&&ready&&!migration);
   settingsBtn.hidden=!admin();settingsBtn.disabled=busy;
   updateEntry();
   if((migration||!ready||!initialized)&&['error','warning'].includes(kind)&&syncLayer)syncLayer.hidden=false;
 }
 function rawBrowser(){
   const out={};for(const k of keys){out[k]=read(k);const before=read(k+'-precloud-backup');if(before!==null)out[k+'-precloud-backup']=before;}return out;
 }
 function listDrafts(){
   if(!me)return [];
   const p=prefix+me.id+':';return allKeys().filter(k=>k.startsWith(p)&&k!==journalKey).map(key=>({key,raw:read(key)})).map(x=>({...x,draft:parse(x.raw)})).filter(x=>x.draft?.account===String(me.id)&&Number.isSafeInteger(x.draft.revision)&&x.draft.payload).sort((a,b)=>String(b.draft.savedAt).localeCompare(String(a.draft.savedAt)));
 }
 function makeBackup(){
   const p=snapshot();const data={exportedAt:new Date().toISOString(),url:location.origin,cloudRevision:version,cloudConfirmed:ready&&initialized&&!dirty&&!migration&&!conflict&&!blocked,keys:{[keys[0]]:JSON.stringify(p.db),[keys[1]]:JSON.stringify(p.rosters),[keys[2]]:JSON.stringify(p.publicSubmissions)}};
   if((migration||!ready)&&legacy&&admin())data.previousBrowserKeys=legacy.raw;
   if(me){
     // Preserve old pre-cloud backups and recovery copies; never upload them automatically.
     data.recoveryCopies={};for(const k of allKeys().filter(k=>k.startsWith(archivePrefix+me.id+':')))data.recoveryCopies[k]=parse(read(k))||read(k);
     data.previousCloudLoadBackups={};for(const k of keys)if(read(k+'-precloud-backup')!==null)data.previousCloudLoadBackups[k]=read(k+'-precloud-backup');
   }
   data.pendingDrafts=listDrafts().map(x=>x.draft);if(dirty)data.activeDraft={account:String(me?.id),revision:version,payload:p,savedAt:new Date().toISOString()};
   return data;
 }
 function download(){
   if(!me)return alert('尚未確認登入權限，請先重試連線，不要清除瀏覽器資料。');
   const data=makeBackup();const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
   const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='三巡府瀏覽器資料備份-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),20000);backupDownloaded=true;
 }
 function archive(data){return write(archivePrefix+me.id+':'+new Date().toISOString()+':'+pageId,JSON.stringify(data));}
 function journal(){
   if(!journalKey||!Number.isSafeInteger(version))return false;
   const record={account:String(me.id),revision:version,savedAt:new Date().toISOString(),payload:snapshot()};
   return write(journalKey,JSON.stringify(record));
 }
 function storeConfirmed(p){
   const ok=keys.map((k,i)=>write(k,JSON.stringify(i===0?db:i===1?rosters:publicSubmissions))).every(Boolean);
   if(ok){write(markerKey(),signature(p));}else remove(markerKey());
   return ok;
 }
 function replace(p,render=true){
   const filtered=normalized(p);
   const active=window.activeActivity,wasRoster=!!document.getElementById('rosterSearch');
   for(const name of new Set([...Object.keys(db),...Object.keys(filtered.db)]))db[name]=structuredClone(filtered.db[name]||[]);
   rosters=structuredClone(filtered.rosters);publicSubmissions=structuredClone(filtered.publicSubmissions);
   if(render){try{if(wasRoster&&active&&activityById(active))showActivity(active);else go(current||'首頁總覽')}catch(e){console.error('畫面更新失敗',e);}}
 }
 async function request(url,opt={}){
   const c=new AbortController(),t=setTimeout(()=>c.abort(),15000);
   try{const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...opt,signal:c.signal});let j;try{j=await r.json()}catch{throw Error('伺服器未回傳有效資料')};if(!r.ok){const e=new Error(j.error||'HTTP '+r.status);e.http=r.status;e.code=j.code;throw e}return j;}
   finally{clearTimeout(t)}
 }
 function settle(result){
   if(!Number.isSafeInteger(result.revision)||!result.payload?.db)throw Error('未取得雲端確認版本');
   replace(result.payload);version=result.revision;cloud=result;initialized=true;baseSignature=signature(snapshot());
   const saved=storeConfirmed(result.payload);
   dirty=false;blocked=false;conflict=false;migration=false;storageFailed=!saved;backupDownloaded=false;
   // Never delete another tab's newer draft; remove only a recovered draft with identical content.
   remove(journalKey);
   if(sourceJournal&&read(sourceJournal.key)===sourceJournal.raw)remove(sourceJournal.key);sourceJournal=null;
   lock(false);status(saved?'☁ 雲端已儲存｜版本 '+version:'☁ 雲端已儲存｜本機快取空間不足',saved?'ok':'warning');
 }
 function queue(){
   if(!ready||!initialized||migration){
     // Normally the inert editing region prevents any edit in these states.
     status('⚠ 尚未連接可寫入的雲端版本，請先完成資料同步設定。','error');return false;
   }
   dirty=true;backupDownloaded=false;storageFailed=!journal();
   status(storageFailed?'⚠ 本機空間不足，資料尚未同步，請勿關閉頁面；立即下載備份。':'⏳ 已保留本機待同步紀錄，等待雲端確認…',storageFailed?'error':'pending');
   clearTimeout(timer);if(!conflict)timer=setTimeout(()=>void save(),180);return true;
 }
 // All business save entry points share the same durable draft, including rosters and payments.
 persist=queue;saveRosters=queue;publicSave=queue;
 async function save(){
   if(!dirty||busy||refreshing||!ready||!initialized||migration)return;
   if(editorOpen()){clearTimeout(timer);timer=setTimeout(()=>void save(),600);return;}
   busy=true;lock(true);storageFailed=!journal();status(storageFailed?'⚠ 本機快取失敗，正在嘗試雲端儲存，請勿關閉頁面。':'⏳ 正在儲存雲端，請稍候確認…',storageFailed?'error':'pending');
   try{
     const sent=snapshot(),rev=version;
     const result=await request('/api/sync',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({protocol:PROTOCOL,revision:rev,payload:sent})});
     // The editing region is locked for this short request. If a script nevertheless changed data,
     // preserve the new draft instead of replacing it with the response.
     if(signature(snapshot())!==signature(sent))throw Object.assign(Error('儲存期間本機又有新資料，已保留待同步紀錄，請重試'),{code:'LOCAL_CHANGED'});
     settle(result);
   }catch(e){
     blocked=true;conflict=e.http===409;dirty=true;storageFailed=!journal();
     status('⚠ '+(e.message||'雲端儲存失敗')+'。'+(storageFailed?'本機暫存失敗，務必立即下載備份，勿關閉頁面。':'未同步紀錄已保留，'+(conflict?'請下載備份並由管理員比對。':'連線恢復後會重試。')),'error');
   }finally{busy=false;lock(migration);retryBtn.disabled=migration;settingsBtn.disabled=false;}
 }
 async function refresh(){
   if(!ready||!initialized||busy||refreshing||dirty||migration||conflict||editorOpen())return;
   const before=signature(snapshot());refreshing=true;
   try{
     const result=await request('/api/sync');
     // A form may have opened or a change may have happened during GET. Never apply that stale GET.
     if(busy||dirty||migration||conflict||editorOpen()||signature(snapshot())!==before)return;
     if(!result.initialized||result.protocol!==PROTOCOL)throw Error('雲端資料或同步版本異常');
     if(result.revision<version)throw Error('雲端回傳較舊版本，已停止更新');
     if(result.revision!==version)settle(result);else if(!storageFailed)status('☁ 雲端已儲存｜版本 '+version);
   }catch(e){blocked=true;status('⚠ 無法確認雲端最新資料：'+e.message+'。目前畫面保留，請檢查連線。','error');}
   finally{refreshing=false;retryBtn.disabled=busy||!ready||migration;if(dirty)void save();}
 }
 function migrationPrompt(reason){
   migration=true;lock(true);recoverSelect.replaceChildren();for(const x of listDrafts()){
     const o=document.createElement('option');o.value=x.key;o.textContent=new Date(x.draft.savedAt).toLocaleString('zh-TW')+'｜原版本 '+x.draft.revision;recoverSelect.append(o);
   }
   status('⚠ '+reason+'。選單可切換，目前暫停資料編輯。請按「下載本機備份」，確認檔案已保存後，再按「使用雲端版本」恢復操作；有待同步草稿則可選擇續傳。','error');
 }
 async function recover(){
   if(!backupDownloaded){download();return alert('已發出備份下載，確認檔案已保存後，再按一次「續傳未同步資料」。');}
   const x=listDrafts().find(a=>a.key===recoverSelect.value);if(!x)return alert('找不到未同步紀錄，請重新整理並檢查備份。');
   if(!confirm('請確認這份未同步資料屬於你目前要續傳的工作，並先關閉仍在修改同份資料的其他頁面。系統會比對原版本，不直接覆蓋雲端。'))return;
   version=x.draft.revision;replace(x.draft.payload);sourceJournal=x;dirty=true;migration=false;conflict=false;initialized=true;storageFailed=!journal();lock(false);void save();
 }
 async function adoptCloud(){
   if(busy)return;
   if(!backupDownloaded){download();return alert('已發出備份下載。確認檔案已保存後，再按一次「使用雲端版本」。');}
   if(!confirm('這個動作只會讓此頁面使用最新雲端資料，不會把本機未同步資料上傳。請確認備份已妥善保存，待管理員比對補登。'))return;
   const data=makeBackup();delete data.recoveryCopies;if(!archive(data)&&!confirm('本機空間不足，無法額外保留救援副本。確定已將下載的備份檔保存在安全位置？'))return;
   busy=true;lock(true);
   try{
     const result=await request('/api/sync');if(!result.initialized||result.protocol!==PROTOCOL)throw Error('雲端尚未初始化或版本不符');
     // Other drafts remain available for manual recovery; do not remove them just because the UI is refreshed.
     sourceJournal=null;settle(result);
   }catch(e){status('⚠ 無法載入雲端資料：'+e.message,'error');}finally{busy=false;lock(migration);settingsBtn.disabled=false;}
 }
 async function initialize(){
   if(!me?.admin||initialized||busy)return;
   if(!legacy||!keys.some(k=>legacy.raw[k]!==null)||!Object.values(snapshot().db).some(rows=>rows.length))return alert('本機沒有可確認的原始資料，不允許首次匯入空白資料。');
   if(!backupDownloaded){download();return alert('首次匯入前請確認本機備份已下載，再按一次匯入。');}
   if(!confirm('只有當雲端確實沒有資料且本機為完整原始資料時才可執行首次匯入。確定？'))return;
   busy=true;lock(true);try{settle(await request('/api/sync/initialize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({protocol:PROTOCOL,payload:snapshot()})}));}catch(e){status('⚠ 首次匯入失敗：'+e.message,'error');}finally{busy=false;lock(!initialized);}
 }
 function updateEntry(){
   if(!syncEntry||!bar)return;
   const issue=['error','warning'].includes(bar.dataset.kind)||migration||conflict||(!ready&&!!me);
   syncEntry.hidden=!admin()&&!issue;
   syncEntry.textContent=admin()?'⚙ 宮務行政 · 資料備份':'⚠ 同步救援';
   syncEntry.title=issue?'有同步狀態需要確認':'查看同步狀態及下載備份';
 }
 function openSync(){
   if(!syncLayer)return;
   syncLayer.hidden=false;
   document.getElementById('side')?.classList.remove('open');
 }
 function addModuleEntry(){
   if(!admin()||current!=='宮務行政')return;
   const actions=document.querySelector('#content .moduleHead .actionbar');
   if(!actions||actions.querySelector('#sx-module-backup'))return;
   const b=document.createElement('button');b.type='button';b.id='sx-module-backup';b.className='secondary';b.textContent='⚙ 資料備份與版本';b.onclick=openSync;actions.prepend(b);
 }
 function ui(){
   const style=document.createElement('style');style.textContent=`#sx-safe-sync{position:sticky;top:0;z-index:90;display:flex;flex-wrap:wrap;align-items:center;gap:7px;margin:0 0 6px;padding:6px 14px;background:#eef7f2;color:#286653;font-size:12px;line-height:1.5;border-bottom:1px solid #dce9e2}#sx-safe-sync[data-kind=error],#sx-safe-sync[data-kind=warning]{background:#fff0d8;color:#884600;border-color:#e6c89b}#sx-safe-sync[data-kind=pending]{background:#f1f5f6;color:#355964}#sx-safe-sync button,#sx-safe-sync select,#sx-sync-settings button{font:inherit;padding:5px 10px;border:1px solid #c6d9d1;border-radius:7px;background:white;color:#23594d;cursor:pointer}#sx-safe-sync[data-locked=yes] #sx-sync-text{flex-basis:100%;font-weight:700}#sx-safe-sync[data-locked=yes] #sx-sync-backup,#sx-safe-sync[data-locked=yes] #sx-sync-adopt{background:#fff;color:#873d00;border-color:#c89051;font-weight:700}#sx-safe-sync button:disabled{opacity:.55;cursor:default}#sx-safe-sync [hidden],#sx-sync-settings[hidden]{display:none!important}#sx-sync-settings{position:fixed;inset:0;background:#001c2c80;display:grid;place-items:center;z-index:100100;padding:18px}#sx-sync-settings section{width:min(620px,100%);max-height:85vh;overflow:auto;background:#fff;border-radius:16px;padding:22px;color:#173d39}#sx-sync-settings a{color:#08736b;text-decoration:underline}#sx-sync-settings .sx-version-row{padding:7px 0;border-bottom:1px solid #e2ece8;font-size:13px}#sx-sync-settings .sx-close{float:right}`;style.textContent+=`#sx-sync-entry[hidden],#sx-sync-center[hidden]{display:none!important}#sx-sync-center{position:fixed;inset:0;background:#001c2c80;display:grid;place-items:center;z-index:100090;padding:18px}#sx-sync-center section{width:min(650px,100%);max-height:85vh;overflow:auto;background:white;color:#173d39;border-radius:16px;padding:22px}#sx-sync-center .sx-center-close{float:right;cursor:pointer}#sx-sync-center #sx-safe-sync{position:static;display:flex;margin:12px 0;border-radius:8px}#sx-sync-entry{margin:8px 0;width:100%;text-align:left}`;document.head.append(style);
   bar=document.createElement('div');bar.id='sx-safe-sync';bar.setAttribute('role','status');bar.innerHTML='<span id="sx-sync-text">☁ 正在確認雲端版本…</span><button type="button" id="sx-sync-backup" hidden>下載本機備份</button><button type="button" id="sx-sync-retry" hidden>重試同步</button><select id="sx-sync-drafts" aria-label="選擇未同步紀錄" hidden></select><button type="button" id="sx-sync-recover" hidden>續傳未同步資料</button><button type="button" id="sx-sync-adopt" hidden>使用雲端版本</button><button type="button" id="sx-sync-init" hidden>首次匯入</button><button type="button" id="sx-sync-settings-btn" hidden>資料備份與版本</button>';
   syncLayer=document.createElement('div');syncLayer.id='sx-sync-center';syncLayer.hidden=true;syncLayer.innerHTML='<section role="dialog" aria-modal="true" aria-label="同步與備份"><button type="button" class="sx-center-close">關閉 ✕</button><h2>宮務行政 · 同步與備份</h2><p>資料同步在背景進行。此處可確認儲存狀態及處理未同步資料。</p></section>';syncLayer.querySelector('section').append(bar);document.body.append(syncLayer);
   syncLayer.querySelector('.sx-center-close').onclick=()=>syncLayer.hidden=true;
   syncLayer.addEventListener('click',e=>{if(e.target===syncLayer)syncLayer.hidden=true});
   syncEntry=document.createElement('button');syncEntry.type='button';syncEntry.id='sx-sync-entry';syncEntry.className='navitem';syncEntry.hidden=true;syncEntry.onclick=openSync;
   const nav=document.getElementById('nav');if(nav)nav.after(syncEntry);else document.getElementById('side')?.append(syncEntry);
   const content=document.getElementById('content');if(content)new MutationObserver(addModuleEntry).observe(content,{childList:true,subtree:true});
   const $=id=>document.getElementById(id);txt=$('sx-sync-text');backupBtn=$('sx-sync-backup');retryBtn=$('sx-sync-retry');adoptBtn=$('sx-sync-adopt');recoverSelect=$('sx-sync-drafts');recoverBtn=$('sx-sync-recover');settingsBtn=$('sx-sync-settings-btn');initBtn=$('sx-sync-init');
   backupBtn.onclick=download;retryBtn.onclick=()=>dirty?void save():ready?void refresh():void boot();adoptBtn.onclick=adoptCloud;recoverBtn.onclick=recover;initBtn.onclick=initialize;settingsBtn.onclick=openSettings;
   lock(true);
 }
 async function openSettings(){
   if(!admin())return;
   if(!overlay){overlay=document.createElement('div');overlay.id='sx-sync-settings';overlay.innerHTML='<section role="dialog" aria-modal="true" aria-label="資料備份與版本"><button type="button" class="sx-close">關閉 ✕</button><h2>資料備份與版本</h2><p>可下載本機待同步資料與雲端已儲存資料。備份內含信眾個資，請妥善保管。</p><button type="button" class="sx-local">下載本機備份</button>　<a href="/api/backups/current">下載目前雲端備份</a><hr><h3>最近儲存版本（保留 30 日）</h3><div class="sx-history">讀取中…</div><h3>每日備份（保留 90 日）</h3><div class="sx-daily">讀取中…</div><p style="font-size:12px">不提供一鍵還原，避免舊備份覆蓋目前資料。需要補登時先比對版本。</p></section>';document.body.append(overlay);overlay.querySelector('.sx-close').onclick=()=>overlay.hidden=true;overlay.querySelector('.sx-local').onclick=download;overlay.onclick=e=>{if(e.target===overlay)overlay.hidden=true;};}
   overlay.hidden=false;
   const list=(target,rows,link,label)=>{target.replaceChildren();if(!rows.length)target.textContent='尚無紀錄';for(const row of rows){const div=document.createElement('div');div.className='sx-version-row';const a=document.createElement('a');a.href=link(row);a.textContent=label(row);div.append(a);target.append(div);}};
   const hist=overlay.querySelector('.sx-history'),daily=overlay.querySelector('.sx-daily');hist.textContent=daily.textContent='讀取中…';
   const [h,d]=await Promise.allSettled([request('/api/backups/history'),request('/api/backups')]);
   if(h.status==='fulfilled')list(hist,h.value.versions||[],r=>'/api/backups/history/'+encodeURIComponent(r.revision),r=>'版本 '+r.revision+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'｜下載 JSON');else hist.textContent='無法讀取歷史版本：'+h.reason.message;
   if(d.status==='fulfilled')list(daily,d.value.backups||[],r=>'/api/backups/'+encodeURIComponent(r.day),r=>r.day+'｜版本 '+r.revision+'｜下載 JSON');else daily.textContent='無法讀取每日備份：'+d.reason.message;
 }
 async function boot(){
   if(busy)return;busy=true;lock(true);
   try{
     const u=await request('/api/me');me=u.user;if(!me)throw Error('登入資料異常');granted=me.permissions||[];lock(true);addModuleEntry();journalKey=prefix+me.id+':'+pageId;
     if(!legacy)legacy={raw:rawBrowser(),payload:snapshot()};
     const result=await request('/api/sync');cloud=result;
     if(result.protocol!==PROTOCOL)throw Error('伺服器尚未更新為新版同步程式');
     ready=true;initialized=!!result.initialized;
     if(!initialized){status('⚠ 雲端尚未初始化，請由最高管理員確認完整資料後首次匯入。','warning');return;}
     version=result.revision;
     const hasBrowserData=keys.some(k=>legacy.raw[k]!==null);
     const oldSignature=signature(legacy.payload),serverSignature=signature(result.payload);
     const corrupt=keys.some((k,i)=>{if(legacy.raw[k]===null)return false;const v=parse(legacy.raw[k]);return i===2?!Array.isArray(v):!v||typeof v!=='object'||Array.isArray(v);});
     const drafts=listDrafts();
     
     // First upgrade from v1 has no trustworthy local base. Preserve differing legacy copies instead of guessing.
     if(drafts.length||(hasBrowserData&&(corrupt||(oldSignature!==serverSignature&&read(markerKey())!==oldSignature)))){
       // Preserve the untrusted local snapshot and all previous drafts before changing the view.
       // Never submit an unknown-base snapshot as a current cloud revision.
       const recovery={exportedAt:new Date().toISOString(),previousBrowserKeys:legacy.raw,payload:legacy.payload,pendingDrafts:drafts.map(x=>x.draft)};
       if(!archive(recovery)){migrationPrompt('本機空間不足，無法安全保存舊資料');return;}
       recoveryNotice=true;
     }
     settle(result);
   }catch(e){ready=false;status('⚠ 無法安全開啟系統：'+e.message+'。資料尚未覆蓋，請檢查連線後重試。','error');retryBtn.hidden=false;retryBtn.disabled=false;}
   finally{busy=false;lock(!ready||!initialized||migration);settingsBtn.disabled=false;}
 }
 window.addEventListener('beforeunload',e=>{if(dirty||migration||conflict||busy){e.preventDefault();e.returnValue='';}});
 // Logout must not silently abandon edits; keep draft until an explicit decision.
 document.addEventListener('click',e=>{const el=e.target?.closest?.('button');if(el&&/登出/.test(el.textContent||'')&&(dirty||migration||conflict)){if(!confirm('有未同步或待比對的資料。請先下載備份。確定仍要登出？')){e.preventDefault();e.stopImmediatePropagation();}else download();}},true);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(dirty)void save();else void refresh();}});
 window.addEventListener('online',()=>{if(dirty)void save();else if(!ready)void boot();else void refresh();});
 window.addEventListener('focus',()=>{if(!dirty)void refresh();});
 setInterval(()=>{if(dirty&&!conflict)void save();else if(!ready&&!busy)void boot();else void refresh();},15000);
 // Defer until remaining inline view scripts have initialized, but lock the page now.
 ui();void boot();
})();
