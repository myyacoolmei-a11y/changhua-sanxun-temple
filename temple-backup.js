// Server-side daily snapshots, independent of browser sessions.
const TZ = 'Asia/Taipei';
export async function initTempleBackup(pool){
 await pool.query(`create table if not exists temple_daily_backups (
  backup_day date primary key, created_at timestamptz not null default now(),
  revision bigint not null, payload jsonb not null)`);
}
export async function runTempleBackup(pool){
 // Single statement: a consistent committed snapshot; concurrent replicas cannot duplicate a day.
 return pool.query(`insert into temple_daily_backups(backup_day,revision,payload)
 select (now() at time zone 'Asia/Taipei')::date,revision,payload
 from temple_sync_state where id=1 on conflict(backup_day) do nothing`);
}
export function startTempleBackup(pool){
 let busy=false;
 const tick=async()=>{if(busy)return;busy=true;try{
  await runTempleBackup(pool);
  await pool.query(`delete from temple_daily_backups where backup_day < (now() at time zone 'Asia/Taipei')::date - 89 and exists(select 1 from temple_daily_backups where backup_day=(now() at time zone 'Asia/Taipei')::date)`);
 }catch(e){console.error('Daily backup failed:',e.code||e.message)}finally{busy=false}};
 void tick();const timer=setInterval(tick,15*60*1000);timer.unref();
}
export function installTempleBackup(app,pool,auth){
 const onlyAdmin=(req,res,next)=>req.user.is_admin?next():res.status(403).json({error:'只有最高管理員可以存取備份'});
 app.get('/api/backups',auth,onlyAdmin,async(req,res,next)=>{try{
  const q=await pool.query(`select backup_day::text as day,created_at,revision from temple_daily_backups order by backup_day desc`);
  res.json({backups:q.rows,timezone:TZ,retentionDays:90});
 }catch(e){next(e)}});
 app.get('/api/backups/:day',auth,onlyAdmin,async(req,res,next)=>{try{
  const day=req.params.day;if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return res.status(400).json({error:'日期格式錯誤'});
  const q=await pool.query('select backup_day::text as day,created_at,revision,payload from temple_daily_backups where backup_day::text=$1',[day]);
  if(!q.rowCount)return res.status(404).json({error:'找不到備份'});
  res.attachment(`sanxun-backup-${day}.json`).json(q.rows[0]);
 }catch(e){next(e)}});
}
