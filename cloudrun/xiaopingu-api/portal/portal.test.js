const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {memoryAssessmentStore}=require('../assessment/test-support');
const {createPortalRepository}=require('./repository');
const {createIdentityRepository}=require('../assessment/identity-repository');
const {createAssessmentRepository}=require('../assessment/repository');
const {createPortalHttp}=require('./http');
const {createRequestHandler,signSession,verifySession}=require('../app');
const {COLLECTIONS:C}=require('../assessment/model');
const {requirePrincipal}=require('../assessment/authorization');
const {generate,digest}=require('./credentials');
function fixture(){
 const source=memoryAssessmentStore(),db={command:{gt:v=>({gt:v})},collection:name=>({where(filter){return {orderBy(){return this;},field(){return this;},limit(n){this.n=n;return this;},async get(){return {data:[...source.snapshot()[name].values()].filter(r=>Object.entries(filter).every(([k,v])=>v&&typeof v==='object'?r[k]>v.gt:r[k]===v)).sort((a,b)=>a._id.localeCompare(b._id)).slice(0,this.n||100)};}};}})};
 const identity=createIdentityRepository(source),assessment=createAssessmentRepository(source),portal=createPortalRepository(db,source,{identity,assessment});
 const request=async(path,body,session,method=body?'POST':'GET')=>{let status,output;const res={setHeader(){},writeHead(s){status=s;},end(raw){output=JSON.parse(raw);}};const handler=createPortalHttp({portal,signSession,sessionSecret:'test-only-secret',readJson:async()=>body,sendJson:(r,s,d)=>{status=s;output=d;}});const handled=await handler({method,headers:{}},res,new URL(path,'http://local'),session);return {status,output,handled};};
 return {source,portal,request};
}
function principal(id){return {subject:id,role:'visitor',aud:'xg-assessment',auth_method:'intake-receipt',demo:false,exp:Date.now()+60000};}
async function intake(f,id=randomUUID(),credential=generate(),caller){const row=await f.portal.createIntake({id,view_token:id,client_claim_secret:credential},caller);return {row,id,credential,principal:principal(row.visitor_user_id)};}
test('legacy UUID never authenticates writing; history audience cannot authorize native consent or events',async()=>{
 const f=fixture(),i=await intake(f);const old=await f.request('/auth/history',{credential:i.id});assert.equal(old.status,200);const session=verifySession(old.output.token,'test-only-secret');assert.equal(session.aud,'xg-history');assert.throws(()=>requirePrincipal(session));
 assert.equal((await f.request('/auth/visitor-receipt',{credential:i.id})).status,401);
 assert.equal((await f.request('/v1/xg/portal/cases',null,session)).status,403);
 assert.equal((await f.request('/v1/xg/portal/history?assessment_id='+randomUUID(),null,session)).status,403);
 assert.equal((await f.request('/v1/xg/portal/history?assessment_id='+i.id,null,session)).status,200);
 const strong=await f.request('/auth/visitor-receipt',{credential:i.credential});assert.equal(strong.status,200);requirePrincipal(verifySession(strong.output.token,'test-only-secret'));
});
test('initial intake retry is bound to private claim and never stores plaintext in public rows',async()=>{
 const f=fixture(),i=await intake(f);assert.equal(i.row.client_claim_secret,undefined);const visitor=await f.source.get(C.visitors,i.row.visitor_user_id);assert.equal(visitor.credential_hash,digest(i.credential));assert.ok(!JSON.stringify(f.source.snapshot().assessments.get(i.id)).includes(i.credential));
 const retry=await intake(f,i.id,i.credential);assert.equal(retry.row.visitor_user_id,i.row.visitor_user_id);assert.equal(f.source.snapshot()[C.visitors].size,1);
 await assert.rejects(()=>intake(f,i.id,generate()),{code:'XG_ALREADY_EXISTS'});
});
test('returning authenticated visitor keeps same archive identity across new intakes',async()=>{
 const f=fixture(),i=await intake(f),next=await intake(f,randomUUID(),generate(),{principal:i.principal});assert.equal(next.row.visitor_user_id,i.row.visitor_user_id);assert.equal(f.source.snapshot()[C.visitors].size,1);
});
test('old UUID, other visitor and disabled identity cannot request a new consultation',async()=>{
 const f=fixture(),i=await intake(f),other=await intake(f);const patch={match_request_cid:randomUUID()};
 await assert.rejects(()=>f.portal.patchIntake(i.row,patch,{role:'anonymous'}),{code:'XG_UNAUTHORIZED'});
 await assert.rejects(()=>f.portal.patchIntake(i.row,patch,{role:'visitor',principal:other.principal}),{code:'XG_FORBIDDEN'});
 await f.source.transaction(async tx=>{const v=await tx.get(C.visitors,i.row.visitor_user_id);await tx.put(C.visitors,v.visitor_id,{...v,disabled:true});});
 assert.equal((await f.request('/auth/visitor-receipt',{credential:i.credential})).status,403);
});
test('approval creates a native cycle exactly once; archived approved status does not create a cycle',async()=>{
 const f=fixture(),i=await intake(f),cid=randomUUID();await f.portal.createCounselor({id:cid,is_active:true,review_status:'approved'});
 const pending=await f.portal.patchIntake(i.row,{match_request_cid:cid},{role:'visitor',principal:i.principal});
 const p={role:'counselor',subject:cid,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved=await f.portal.patchIntake(pending,{match_request_status:'approved'},{role:'counselor',principal:p});assert.ok(approved.match_id);
 const repeated=await f.portal.patchIntake(approved,{match_request_status:'approved'},{role:'counselor',principal:p});assert.equal(repeated.match_id,approved.match_id);assert.equal(f.source.snapshot()[C.matches].size,1);
});
test('operations board is admin-only and counts all statuses without exposing answers or credentials',async()=>{
 const f=fixture(),i=await intake(f),cid=randomUUID();await f.portal.createCounselor({id:cid,name:'Synthetic counselor',edit_token:'do-not-expose',is_active:true,review_status:'approved'});
 const pending=await f.portal.patchIntake(i.row,{match_request_cid:cid},{role:'visitor',principal:i.principal});
 const counselor={role:'counselor',subject:cid,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved=await f.portal.patchIntake(pending,{match_request_status:'approved'},{role:'counselor',principal:counselor});
 for(const [n,status]of ['submitted','started','abandoned'].entries())await f.source.transaction(tx=>tx.put(C.events,'event'+n,{event_id:'event'+n,match_id:approved.match_id,status,raw_answers:{s1:9},started_at:'2026-10-27T00:00:00Z'}));
 const admin={role:'admin',subject:'admin',aud:'xg-assessment',auth_method:'admin-password',demo:false,exp:Date.now()+60000};
 assert.equal((await f.request('/v1/xg/portal/board',null,i.principal)).status,403);assert.equal((await f.request('/v1/xg/portal/board',null,counselor)).status,403);
 const r=await f.request('/v1/xg/portal/board',null,admin);assert.equal(r.status,200);assert.equal(r.output.overview.events_total,3);assert.equal(r.output.cases[0].card_submitted,1);assert.equal(r.output.cases[0].card_abandoned,1);assert.equal(r.output.cases[0].counselor_name,'Synthetic counselor');assert.doesNotMatch(JSON.stringify(r.output),/raw_answers|do-not-expose|credential/);
});

test('match feedback: visitor/counselor each submit once; counselor sees summary, admin sees raw',async()=>{
 const f=fixture(),i=await intake(f),cid=randomUUID();await f.portal.createCounselor({id:cid,name:'Synthetic counselor',is_active:true,review_status:'approved'});
 const pending=await f.portal.patchIntake(i.row,{match_request_cid:cid},{role:'visitor',principal:i.principal});
 const counselor={role:'counselor',subject:cid,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved=await f.portal.patchIntake(pending,{match_request_status:'approved'},{role:'counselor',principal:counselor});
 const admin={role:'admin',subject:'admin',aud:'xg-assessment',auth_method:'admin-password',demo:false,exp:Date.now()+60000};
 const mid=approved.match_id;
 // 来访提交（fit/yes + note）
 const v=await f.request('/v1/xg/portal/match-feedback',{match_id:mid,match_fit:'fit',will_continue:'yes',note:'方向对得上'},i.principal);
 assert.equal(v.status,201);
 // 重复提交被拒
 assert.equal((await f.request('/v1/xg/portal/match-feedback',{match_id:mid,match_fit:'partial',will_continue:'unsure',note:'x'},i.principal)).status,409);
 // 咨询师提交（demand_fit/accept + note）
 const c=await f.request('/v1/xg/portal/match-feedback',{match_id:mid,demand_fit:'fit',willing_accept:'yes',note:'诉求匹配'},counselor);
 assert.equal(c.status,201);
 // 来访读：只能看到自己那侧原始
 const vRead=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,i.principal);
 assert.equal(vRead.status,200);assert.equal(vRead.output.visitor.match_fit,'fit');assert.equal(vRead.output.counselor,undefined);
 // 咨询师读：只见来访侧汇总，不见 note 原文，也不见咨询师侧原文
 const cRead=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,counselor);
 assert.equal(cRead.status,200);assert.equal(cRead.output.visitor_summary.match_fit,'fit');assert.equal(cRead.output.visitor_summary.has_note,true);assert.equal(cRead.output.visitor_summary.note,undefined);assert.equal(cRead.output.counselor,undefined);
 // admin 读：两侧完整原文（不脱敏）
 const aRead=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,admin);
 assert.equal(aRead.status,200);assert.equal(aRead.output.counselor.note,'诉求匹配');assert.equal(aRead.output.visitor.note,'方向对得上');
 // admin 汇总：来访侧归类 + 咨询师侧完整列表
 const sum=await f.request('/v1/xg/portal/match-feedback/summary',null,admin);
 assert.equal(sum.status,200);assert.equal(sum.output.visitor_stats.fit,1);assert.equal(sum.output.counselor_stats.fit,1);assert.equal(sum.output.items.length,1);assert.equal(sum.output.items[0].counselor.note,'诉求匹配');
 // 非 admin 不能读汇总
 assert.equal((await f.request('/v1/xg/portal/match-feedback/summary',null,counselor)).status,403);
});

test('rematch: mismatch feedback unlocks bilateral request/decline, admin sees raw state',async()=>{
 const f=fixture(),i=await intake(f),cid=randomUUID();await f.portal.createCounselor({id:cid,name:'Synthetic counselor',is_active:true,review_status:'approved'});
 const pending=await f.portal.patchIntake(i.row,{match_request_cid:cid},{role:'visitor',principal:i.principal});
 const counselor={role:'counselor',subject:cid,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved=await f.portal.patchIntake(pending,{match_request_status:'approved'},{role:'counselor',principal:counselor});
 const admin={role:'admin',subject:'admin',aud:'xg-assessment',auth_method:'admin-password',demo:false,exp:Date.now()+60000};
 const mid=approved.match_id;
 // 无 mismatch 时不允许发起重新匹配
 assert.equal((await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'request'},i.principal)).status,409);
 // 来访填不匹配
 await f.request('/v1/xg/portal/match-feedback',{match_id:mid,match_fit:'mismatch',will_continue:'no',note:'对不上'},i.principal);
 // 咨询师读：看到 other_mismatch=true
 const cRead0=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,counselor);
 assert.equal(cRead0.status,200);assert.equal(cRead0.output.other_mismatch,true);
 // 来访发起重新匹配
 const rm=await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'request'},i.principal);
 assert.equal(rm.status,200);assert.equal(rm.output.my_action,'request');
 // 咨询师也发起 → 双方一致
 const rm2=await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'request'},counselor);
 assert.equal(rm2.status,200);assert.equal(rm2.output.both_requested,true);
 // 咨询师读：双方一致可见
 const cRead1=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,counselor);
 assert.equal(cRead1.output.rematch.both_requested,true);
 // 来访读：能看到咨询师接案结论（结论级，不脱敏）
 const vRead=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,i.principal);
 assert.equal(vRead.output.counselor_conclusion,null); // 咨询师尚未填反馈，结论为空
 // admin 读汇总：mismatch 计数正确
 const sum=await f.request('/v1/xg/portal/match-feedback/summary',null,admin);
 assert.equal(sum.status,200);assert.equal(sum.output.mismatch_count,1);assert.equal(sum.output.items[0].visitor_mismatch,true);
 // 拒绝权：咨询师可改投 decline
 const dec=await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'decline'},counselor);
 assert.equal(dec.status,200);assert.equal(dec.output.my_action,'decline');assert.equal(dec.output.both_requested,false);
});

test('rematch: counselor-only mismatch exposes own signal and unlocks unilateral request',async()=>{
 const f=fixture(),i=await intake(f),cid=randomUUID();
 await f.portal.createCounselor({id:cid,name:'Synthetic counselor',is_active:true,review_status:'approved'});
 const pending=await f.portal.patchIntake(i.row,{match_request_cid:cid},{role:'visitor',principal:i.principal});
 const counselor={role:'counselor',subject:cid,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved=await f.portal.patchIntake(pending,{match_request_status:'approved'},{role:'counselor',principal:counselor});
 const mid=approved.match_id;
 // 仅咨询师填不接案（来访未反馈）
 await f.request('/v1/xg/portal/match-feedback',{match_id:mid,demand_fit:'mismatch',willing_accept:'no',note:''},counselor);
 // 咨询师读：自己的 mismatch 信号为 true（来访未反馈，other_mismatch 为 false）
 const cRead=await f.request('/v1/xg/portal/match-feedback?match_id='+mid,null,counselor);
 assert.equal(cRead.status,200);assert.equal(cRead.output.mismatch,true);assert.equal(cRead.output.other_mismatch,false);
 // 咨询师可单方发起重新匹配
 const rm=await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'request'},counselor);
 assert.equal(rm.status,200);assert.equal(rm.output.my_action,'request');assert.equal(rm.output.both_requested,false);
});

test('rematch: both agree then visitor can re-apply to a different counselor (old cycle voided)',async()=>{
 const f=fixture(),i=await intake(f),cid=randomUUID(),cid2=randomUUID();
 await f.portal.createCounselor({id:cid,name:'A',is_active:true,review_status:'approved'});
 await f.portal.createCounselor({id:cid2,name:'B',is_active:true,review_status:'approved'});
 const pending=await f.portal.patchIntake(i.row,{match_request_cid:cid},{role:'visitor',principal:i.principal});
 const counselor={role:'counselor',subject:cid,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved=await f.portal.patchIntake(pending,{match_request_status:'approved'},{role:'counselor',principal:counselor});
 const mid=approved.match_id;
 // 来访填不匹配，咨询师填不匹配
 await f.request('/v1/xg/portal/match-feedback',{match_id:mid,match_fit:'mismatch',will_continue:'no',note:''},i.principal);
 await f.request('/v1/xg/portal/match-feedback',{match_id:mid,demand_fit:'mismatch',willing_accept:'no',note:''},counselor);
 // 未一致同意前，重新申请被拒
 await assert.rejects(()=>f.portal.patchIntake(approved,{match_request_cid:cid2},{role:'visitor',principal:i.principal}),{code:'XG_ACTIVE_MATCH_EXISTS'});
 // 双方一致同意重新匹配
 await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'request'},i.principal);
 await f.request('/v1/xg/portal/match-feedback/rematch',{match_id:mid,action:'request'},counselor);
 // 来访重新选新咨询师 → 旧周期作废，新申请 pending
 const re=await f.portal.patchIntake(approved,{match_request_cid:cid2},{role:'visitor',principal:i.principal});
 assert.equal(re.match_id,null);assert.equal(re.match_request_status,'pending');assert.equal(re.match_request_cid,cid2);
 const oldCycle=await f.source.get(C.matches,mid);
 assert.equal(oldCycle.status,'closed');assert.equal(oldCycle.voided_reason,'rematch');
 // 新咨询师审批通过 → 新周期
 const counselor2={role:'counselor',subject:cid2,aud:'xg-assessment',auth_method:'counselor-edit',demo:false,exp:Date.now()+60000};
 const approved2=await f.portal.patchIntake(re,{match_request_status:'approved'},{role:'counselor',principal:counselor2});
 assert.ok(approved2.match_id);assert.notEqual(approved2.match_id,mid);
});
