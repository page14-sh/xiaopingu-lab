const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { fixture } = require('../../../scripts/fixtures/v2-portal.cjs');
const { createRequestHandler } = require('../app');
const { COLLECTIONS: C } = require('../assessment/model');
const prefix = '/auth/visitor-account/';
const password = 'synthetic-test-password';
const user = { username:'来访者Ace',password };

async function setup() {
  const f = await fixture();
  const handler = createRequestHandler({store:f.store, portalEnabled:true,sessionSecret:randomUUID()});
  async function request(url,body,token,headers={}) {
    const stream = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(stream,{url,method:body?'POST':'GET',headers:{...headers,...(token?{authorization:'Bearer '+token}:{})}});
    let status,data;
    await handler(stream,{setHeader(){},writeHead(n){status=n;},end(d){data=JSON.parse(d);}});
    return {status,data};
  }
  return {...f,request};
}

test('registration is atomic, normalized, visitor-only and stores no cleartext password',async()=>{
  const {request,source}=await setup();
  assert.equal((await request(prefix+'register',{...user,role:'admin'})).status,400);
  assert.equal((await request(prefix+'register',{...user,password:'weak'})).status,400);
  const attempts=await Promise.all([user,{...user,username:' 来访者ＡＣＥ '}].map(u=>request(prefix+'register',u)));
  assert.deepEqual(attempts.map(a=>a.status).sort(),[201,409]);
  const {data}=attempts.find(a=>a.status===201);
  assert.deepEqual(Object.keys(data).sort(),['expires_at','token','username','visitor_id']);
  const accounts=source.snapshot()[C.visitorAccounts];
  assert.equal(accounts.size,1);
  assert.equal(JSON.stringify([...accounts.values()]).includes(password),false);
  assert.equal((await request('/v1/xg/me',null,data.token)).data.role,'visitor');
  assert.equal((await request('/v1/xg/portal/board',null,data.token)).status,403);
  assert.equal((await request('/rest/v1/visitor_accounts',null,data.token)).status,404);
  assert.equal((await request(prefix+'login',{...user,password:'not-the-password'})).status,401);
  assert.equal((await request(prefix+'login',{...user,username:'another'})).status,401);
});

test('login restores only the owner records; links and claims do not unlock account records',async()=>{
  const {request,source,asid}=await setup();
  const {data:a}=await request(prefix+'register',user);
  const {data:b}=await request(prefix+'register',{username:'someone-else',password});
  const id=randomUUID(), intake={id,visitor_name:'合成来访者',crisis_level:'safe',client_claim_secret:'spoofed',visitor_user_id:b.visitor_id};
  const route='/rest/v1/assessments', list='/v1/xg/portal/my-assessments';
  assert.equal((await request(route,intake)).status,401);
  assert.equal((await request(route,intake,a.token)).status,201);
  assert.equal((await request(route,intake,b.token)).status,409);
  const {data:again}=await request(prefix+'login',user);
  assert.equal(again.visitor_id,a.visitor_id);
  assert.deepEqual((await request(list,null,again.token)).data.map(v=>v.id),[id]);
  assert.deepEqual((await request(list,null,b.token)).data,[]);
  const path=route+'?id=eq.'+id;
  const record=(await request(path,null,again.token)).data[0];
  assert.equal(record.visitor_user_id,a.visitor_id);
  assert.equal(record.migration_access,'account');
  assert.equal(record.client_claim_secret,undefined);
  assert.deepEqual((await request(path,null,b.token)).data,[]);
  assert.deepEqual((await request(path)).data,[]);
  assert.equal((await request('/resolve?code='+record.short_id,null,a.token)).data.id,id);
  assert.equal((await request('/auth/history',{credential:id})).status,403);
  assert.equal((await request('/v1/xg/portal/appointments?assessment_id='+id,null,null,{'x-assessment-token':id})).status,403);
  assert.equal((await request('/auth/history',{credential:asid})).status,200);
  assert.equal((await request(prefix+'logout',{},a.token)).status,200);
  assert.equal((await request('/v1/xg/me',null,a.token)).status,401);
  assert.equal((await request(path,null,a.token)).status,401);
  assert.equal((await request(prefix+'session',null,again.token)).status,200);
  await source.transaction(async tx=>tx.put(C.visitors,a.visitor_id,{...await tx.get(C.visitors,a.visitor_id),disabled:true}));
  assert.equal((await request(list,null,again.token)).status,401);
  assert.equal((await request(prefix+'login',user)).status,401);
});

test('registration rolls back both documents if a write fails',async()=>{
  const {source,request}=await setup();
  const before=source.snapshot();
  source.failNextWriteTo(C.visitors);
  assert.equal((await request(prefix+'register',user)).status,503);
  assert.deepEqual(source.snapshot(),before);
});
