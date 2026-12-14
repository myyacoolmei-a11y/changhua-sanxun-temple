import express from 'express';
import {mergePayload,equal,SyncConflict} from './sync-merge.js';
const PROTOCOL=2;
export function installTempleSync(app,pool,auth,modules){
  const r=express.Router();
  const allowed=u=>u.is_admin?modules:(Array.isArray(u.permissions)?u.permissions:[]);
  const filtered=(p,perms)=>{
    const result={db:{},rosters:{},publicSubmissions:[]};
    for(const name of perms)if(Array.isArray(p?.db?.[name]))result.db[name]=p.db[name];
    if(perms.includes('活動管理')||perms.includes('參與紀錄'))result.rosters=p?.rosters||{};
    if(perms.includes('活動管理'))result.publicSubmissions=p?.publicSubmissions||[];
    return result;
  };
  const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
  const valid=p=>obj(p)&&obj(p.db)&&obj(p.rosters)&&Array.isArray(p.publicSubmissions)&&Object.entries(p.db).every(([k,v])=>modules.includes(k)&&Array.isArray(v))&&Object.values(p.rosters).every(Array.isArray);
  const protocol=(req,res,next)=>req.body?.protocol===PROTOCOL?next():res.status(409).json({error:'此頁面為舊版，已禁止舊版寫入。請先下載本機備份，再重新整理。',code:'OLD_CLIENT'});
  r.use(auth);
  r.get('/',async(req,res,next)=>{try{
    const q=await pool.query('select revision,payload,updated_at from temple_sync_state where id=1');
    if(!q.rowCount)return res.json({initialized:false,protocol:PROTOCOL});
    const row=q.rows[0];res.json({initialized:true,protocol:PROTOCOL,revision:Number(row.revision),payload:filtered(row.payload,allowed(req.user)),updatedAt:row.updated_at});
  }catch(e){next(e)}});
  r.post('/initialize',protocol,async(req,res,next)=>{
    let client;try{
      if(!req.user.is_admin)return res.status(403).json({error:'只有最高管理員可首次匯入'});
      if(!valid(req.body?.payload))return res.status(400).json({error:'備份資料格式不正確'});
      const p=structuredClone(req.body.payload);for(const key of modules)if(!Array.isArray(p.db[key]))p.db[key]=[];
      client=await pool.connect();await client.query('BEGIN');
      const q=await client.query('insert into temple_sync_state(id,revision,payload,updated_by) values(1,1,$1,$2) on conflict(id) do nothing returning revision',[JSON.stringify(p),req.user.id]);
      if(!q.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'雲端資料已存在，不能再次初始化或覆蓋'});}
      await client.query('insert into temple_sync_history(revision,payload,updated_by) values(1,$1,$2) on conflict(revision) do nothing',[JSON.stringify(p),req.user.id]);
      await client.query('COMMIT');res.json({ok:true,revision:1,payload:filtered(p,allowed(req.user))});
    }catch(e){if(client)try{await client.query('ROLLBACK')}catch{}next(e)}finally{client?.release()}
  });
  r.put('/',protocol,async(req,res,next)=>{
    let client;try{
      const {revision,payload}=req.body||{};
      if(!Number.isSafeInteger(revision)||revision<1||!valid(payload))return res.status(400).json({error:'資料格式或版本不正確'});
      const perms=allowed(req.user);
      if(Object.keys(payload.db).some(k=>!perms.includes(k))||(!perms.includes('活動管理')&&!perms.includes('參與紀錄')&&Object.keys(payload.rosters).length)||(!perms.includes('活動管理')&&payload.publicSubmissions.length))return res.status(403).json({error:'沒有修改此資料的權限'});
      client=await pool.connect();await client.query('BEGIN');
      const q=await client.query('select revision,payload,updated_by,updated_at from temple_sync_state where id=1 for update');
      if(!q.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'雲端尚未初始化',code:'NO_BASE'});}
      const row=q.rows[0],currentRevision=Number(row.revision);
      let base=row.payload;
      if(revision!==currentRevision){
        const h=await client.query('select payload from temple_sync_history where revision=$1',[revision]);
        if(!h.rowCount||revision>currentRevision){await client.query('ROLLBACK');return res.status(409).json({error:'找不到原始版本，請保留本機備份並由管理員比對',code:'NO_BASE'});}
        base=h.rows[0].payload;
      }
      let merged;
      try{merged=mergePayload(base,payload,row.payload,perms);}catch(e){if(!(e instanceof SyncConflict))throw e;await client.query('ROLLBACK');return res.status(409).json({error:e.message,code:'CONFLICT'});}
      if(equal(merged,row.payload)){await client.query('COMMIT');return res.json({ok:true,revision:currentRevision,payload:filtered(row.payload,perms)});}
      // Version archives and the new current snapshot commit atomically.
      await client.query('insert into temple_sync_history(revision,payload,updated_by,created_at) values($1,$2,$3,$4) on conflict(revision) do nothing',[currentRevision,JSON.stringify(row.payload),row.updated_by,row.updated_at]);
      const nextRevision=currentRevision+1;
      await client.query('update temple_sync_state set revision=$1,payload=$2,updated_by=$3,updated_at=now() where id=1',[nextRevision,JSON.stringify(merged),req.user.id]);
      await client.query('insert into temple_sync_history(revision,payload,updated_by) values($1,$2,$3)',[nextRevision,JSON.stringify(merged),req.user.id]);
      await client.query('COMMIT');res.json({ok:true,revision:nextRevision,payload:filtered(merged,perms)});
    }catch(e){if(client)try{await client.query('ROLLBACK')}catch{}next(e)}finally{client?.release()}
  });
  app.use('/api/sync',r);
}
export async function initTempleSync(pool){
  await pool.query(`create table if not exists temple_sync_state (
    id integer primary key check(id=1),revision bigint not null,payload jsonb not null,
    updated_by bigint references temple_users(id),updated_at timestamptz not null default now())`);
  await pool.query(`create table if not exists temple_sync_history (
    revision bigint primary key,payload jsonb not null,updated_by bigint,created_at timestamptz not null default now())`);
  // Existing production data is archived, not changed, on first deployment.
  await pool.query(`insert into temple_sync_history(revision,payload,updated_by,created_at)
    select revision,payload,updated_by,now() from temple_sync_state where id=1 on conflict(revision) do nothing`);
}
