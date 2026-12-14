import test from 'node:test';
import assert from 'node:assert/strict';
import {mergePayload,equal,SyncConflict} from './sync-merge.js';
const perm=['信眾管理','活動管理','財務管理'];
const person=(n)=>({_id:'p'+n,姓名:'測試'+n});
const signup=(n)=>({id:'s'+n,personId:'p'+n,rituals:[{name:'祈福',price:500}],payments:[]});
const original=()=>({db:{信眾管理:Array.from({length:60},(_,i)=>person(i+1)),活動管理:[{_id:'a1',活動名稱:'天赦日'}],財務管理:[{_id:'f1',金額:'500'}]},rosters:{a1:Array.from({length:30},(_,i)=>signup(i+1))},publicSubmissions:[]});
const clone=structuredClone;
test('30 筆舊名冊和 45 筆新名冊：另一裝置新增，合併到 46 筆，不回退',()=>{
 const base=original(),cloud=clone(base),local=clone(base);for(let i=31;i<=45;i++)cloud.rosters.a1.push(signup(i));local.rosters.a1.push(signup(46));const next=mergePayload(base,local,cloud,perm);assert.equal(next.rosters.a1.length,46);assert.equal(cloud.rosters.a1.length,45);
});
test('舊名冊未修改，僅新增信眾，不覆蓋其他裝置的 45 人報名',()=>{
 const base=original(),cloud=clone(base),local=clone(base);for(let i=31;i<=45;i++)cloud.rosters.a1.push(signup(i));local.db.信眾管理.unshift(person(61));const next=mergePayload(base,local,cloud,perm);assert.equal(next.rosters.a1.length,45);assert.equal(next.db.信眾管理.length,61);
});
test('兩裝置同時新增不同報名，都保留',()=>{
 const base=original(),a=clone(base),b=clone(base);a.rosters.a1.push(signup(31));b.rosters.a1.push(signup(32));const x=mergePayload(base,a,base,perm);const y=mergePayload(base,b,x,perm);assert.equal(y.rosters.a1.length,32);
});
test('同一筆收款被不同裝置修改時，不自動覆蓋',()=>{
 const base=original(),a=clone(base),b=clone(base);a.rosters.a1[0].payments.push({amount:100});b.rosters.a1[0].payments.push({amount:200});assert.throws(()=>mergePayload(base,b,a,perm),SyncConflict);assert.equal(a.rosters.a1[0].payments[0].amount,100);
});
test('重送同一筆已成功提交的資料不新增重複紀錄',()=>{
 const base=original(),local=clone(base);local.rosters.a1.push(signup(31));const cloud=mergePayload(base,local,base,perm);const again=mergePayload(base,local,cloud,perm);assert.ok(equal(cloud,again));
});
test('兩裝置同時替同一信眾報名（不同紀錄 ID）停止合併',()=>{
 const base=original(),a=clone(base),b=clone(base);a.rosters.a1.push(signup(31));b.rosters.a1.push({...signup(31),id:'other'});assert.throws(()=>mergePayload(base,b,a,perm),/重複報名/);
});
test('正常刪除最後一筆報名仍可完成',()=>{
 const base=original();base.rosters.a1=[signup(1)];const local=clone(base);local.rosters.a1=[];assert.deepEqual(mergePayload(base,local,base,perm).rosters.a1,[]);
});
test('大批誤刪 15 筆報名被阻止，雲端資料未變動',()=>{
 const base=original(),local=clone(base);local.rosters.a1.splice(0,15);assert.throws(()=>mergePayload(base,local,base,perm),/單次移除 15 筆/);assert.equal(base.rosters.a1.length,30);
});
test('沒有財務管理權限的帳號，不會覆蓋財務資料',()=>{
 const base=original(),local={db:{活動管理:base.db.活動管理},rosters:clone(base.rosters),publicSubmissions:[]};local.rosters.a1.push(signup(31));const result=mergePayload(base,local,base,['活動管理']);assert.deepEqual(result.db.財務管理,base.db.財務管理);
});
test('未取得授權模組的寫入被拒絕',()=>{
 const base=original();assert.throws(()=>mergePayload(base,base,base,['活動管理']),/修改權限/);
});
test('PostgreSQL JSONB 改變欄位排列不會造成衝突',()=>assert.equal(equal({b:2,a:1},{a:1,b:2}),true));
test('不同裝置一台刪除、一台修改同一筆，必須人工確認',()=>{
 const base=original(),a=clone(base),b=clone(base);a.rosters.a1.shift();b.rosters.a1[0].note='修改';assert.throws(()=>mergePayload(base,b,a,perm),SyncConflict);
});
test('舊裝置未修改的活動、名冊與財務資料保留最新內容',()=>{
 const base=original(),local=clone(base),cloud=clone(base);cloud.db.財務管理.push({_id:'f2',金額:'800'});cloud.rosters.a2=[signup(31)];local.db.信眾管理.unshift(person(61));const next=mergePayload(base,local,cloud,perm);assert.equal(next.db.財務管理.length,2);assert.equal(next.rosters.a2.length,1);
});
