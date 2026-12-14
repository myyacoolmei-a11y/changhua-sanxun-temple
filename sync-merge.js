// Three-way merge of stable row IDs. Never replace an entire stale snapshot.
export class SyncConflict extends Error {
  constructor(message){super(message);this.name='SyncConflict';}
}
const own=(o,k)=>Object.hasOwn(o,k);
export function equal(a,b){
  if(a===b)return true;
  if(a==null||b==null||typeof a!==typeof b||typeof a!=='object')return false;
  if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equal(v,b[i]));
  const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(k=>own(b,k)&&equal(a[k],b[k]));
}
function index(rows,idKey,label){
  if(!Array.isArray(rows))throw new SyncConflict(`${label}：資料不是清單`);
  const m=new Map();for(const row of rows){const id=row?.[idKey];if(typeof id!=='string'||!id.trim()||m.has(id))throw new SyncConflict(`${label}：有缺少或重複的紀錄識別碼，請先檢查備份`);m.set(id,row);}return m;
}
function mergeRows(base,local,current,idKey,label,roster=false){
  // Skip untouched collections, including old records whose format needs repair.
  if(equal(base,local))return structuredClone(current);
  const b=index(base,idKey,label),l=index(local,idKey,label),c=index(current,idKey,label);
  const removed=[...b.keys()].filter(id=>!l.has(id));
  // No normal form in the existing application deletes a large group in one save.
  if(removed.length>5)throw new SyncConflict(`${label}：單次移除 ${removed.length} 筆，已暫停以防誤刪`);
  const out=new Map(c);
  for(const id of new Set([...b.keys(),...l.keys()])){
    const before=b.get(id),wanted=l.get(id),actual=c.get(id);
    if(equal(before,wanted)||equal(actual,wanted))continue;
    if(!equal(actual,before))throw new SyncConflict(`${label}：同一筆紀錄已由其他裝置修改，未覆蓋任何雲端資料`);
    if(wanted===undefined)out.delete(id);else out.set(id,wanted);
  }
  const rows=[...out.values()];
  if(roster){
    const counts=rs=>{const m=new Map();for(const r of rs){if(r.personId)m.set(r.personId,(m.get(r.personId)||0)+1);}return m;};
    const bc=counts(base),lc=counts(local),cc=counts(current);
    for(const [person,n] of counts(rows))if(n>1&&n>Math.max(bc.get(person)||0,cc.get(person)||0,1))throw new SyncConflict(`${label}：發現重複報名，已停止本次同步`);
  }
  // Keep local ordering for newly inserted records (new contacts are normally prepended).
  const added=[...l.keys()].filter(id=>!b.has(id)&&!c.has(id));
  const prepend=added.length>0&&local[0]?.[idKey]===added[0]&&current.length>0;
  return structuredClone(prepend?[...added.map(id=>out.get(id)),...rows.filter(r=>!added.includes(r[idKey]))]:rows);
}
export function mergePayload(base,local,current,permissions){
  const next=structuredClone(current);
  next.db??={};next.rosters??={};next.publicSubmissions??=[];
  for(const [name,rows] of Object.entries(local.db)){
    if(!permissions.includes(name))throw new SyncConflict(`沒有「${name}」修改權限`);
    next.db[name]=mergeRows(base.db?.[name]||[],rows,current.db?.[name]||[],'_id',name);
  }
  const rosterPerm=permissions.includes('活動管理')||permissions.includes('參與紀錄');
  if(rosterPerm){
    for(const id of new Set([...Object.keys(base.rosters||{}),...Object.keys(local.rosters||{})])){
      // Missing event keys are not used as a bulk-delete command; explicit [] represents an empty roster.
      if(!own(local.rosters,id))continue;
      const rows=mergeRows(base.rosters?.[id]||[],local.rosters[id],current.rosters?.[id]||[],'id','活動報名名冊',true);
      Object.defineProperty(next.rosters,id,{value:rows,writable:true,enumerable:true,configurable:true});
    }
  }else if(Object.keys(local.rosters).length)throw new SyncConflict('沒有活動報名修改權限');
  if(permissions.includes('活動管理'))next.publicSubmissions=mergeRows(base.publicSubmissions||[],local.publicSubmissions,current.publicSubmissions||[],'id','線上報名');
  else if(local.publicSubmissions.length)throw new SyncConflict('沒有活動管理權限');
  return next;
}
