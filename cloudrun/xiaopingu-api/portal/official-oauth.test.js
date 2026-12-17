const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Readable } = require('node:stream');
const { createRequestHandler } = require('../app');
const { fixture } = require('../../../scripts/fixtures/v2-portal.cjs');
const { integrationProvider } = require('./official-oauth');

const base = '/auth/official/';
async function setup() {
  const f = await fixture();
  const appid = 'wx0123456789abcdef';
  const server = createRequestHandler({ store:f.store, portalEnabled:true, sessionSecret:'test-signing-secret',
    officialOAuthProvider:{appId:async()=>appid, openid:async code=>({first:'user-a',again:'user-a',second:'user-b'})[code]} });
  async function request(url, body, token) {
    const stream = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(stream, {url, method:body?'POST':'GET', headers:token?{authorization:'Bearer '+token}:{}});
    let status, data;
    await server(stream, {setHeader(){},writeHead(n){status=n;},end(raw){data=JSON.parse(raw);}});
    return {status, data};
  }
  async function challenge(code) {
    const verifier = randomBytes(32).toString('hex');
    const {status,data} = await request(base+'start', {verifier});
    assert.equal(status,200);
    const url = new URL(data.authorize_url);
    assert.equal(url.origin,'https://open.weixin.qq.com');
    assert.equal(url.searchParams.get('scope'),'snsapi_base');
    assert.equal(url.searchParams.get('redirect_uri'),'https://www.xpgpsy.com/my-assessment.html');
    return {code,appid,state:data.state,verifier};
  }
  return {request,challenge};
}

test('service account login persists record ownership across visits and separates visitors', async () => {
  const {request,challenge} = await setup();
  async function enter(code) {
    const input = await challenge(code);
    const {status,data} = await request(base+'finish',input);
    assert.equal(status,200);
    assert.deepEqual(Object.keys(data).sort(),['expires_at','token','visitor_id']);
    return data;
  }
  const first = await enter('first'), second = await enter('second');
  const saved = await request('/rest/v1/assessments',{visitor_name:'测试',crisis_level:'safe'},first.token);
  assert.equal(saved.status,201);
  const id = saved.data[0].id;
  const returning = await enter('again');
  assert.equal(returning.visitor_id,first.visitor_id);
  assert.notEqual(returning.visitor_id,second.visitor_id);
  const list='/v1/xg/portal/my-assessments', detail='/rest/v1/assessments?id=eq.'+id;
  assert.deepEqual((await request(list,null,returning.token)).data.map(r=>r.id),[id]);
  assert.deepEqual((await request(list,null,second.token)).data,[]);
  assert.equal((await request(detail,null,returning.token)).data[0].visitor_name,'测试');
  assert.deepEqual((await request(detail,null,second.token)).data,[]);
  assert.deepEqual((await request(detail)).data,[]);
});

test('callbacks require the same browser, timely state, a valid provider result and one successful exchange',async()=>{
  const {request,challenge} = await setup();
  const input=await challenge('first');
  assert.equal((await request(base+'finish',{...input,verifier:'a'.repeat(64)})).status,403);
  assert.equal((await request(base+'finish',{...input,code:''})).status,403);
  assert.equal((await request(base+'finish',{...input,code:'unknown'})).status,503);
  const original = Date.now;
  try {
    Date.now=()=>original()+301000;
    assert.equal((await request(base+'finish',input)).status,403);
  } finally {Date.now=original;}
  assert.equal((await request(base+'finish',input)).status,200);
  assert.equal((await request(base+'finish',input)).status,403);
});

test('managed OAuth integration uses the configured function and only returns business identity',async()=>{
  const env={TCB_ENV:'test-env',CLOUDBASE_APIKEY:'synthetic-key',XPG_OFFICIAL_OAUTH_FUNCTION:'managed-function'};
  const calls=[];
  const provider=integrationProvider(env,async(url,opts)=>{
    calls.push({url,opts});
    return Response.json({code:0,data:{appId:'wx0123456789abcdef',openid:'test-openid',access_token:'sensitive-provider-example'}});
  });
  assert.equal(await provider.appId(),'wx0123456789abcdef');
  assert.equal(await provider.openid('test-code'),'test-openid');
  assert.equal(calls[1].url,'https://test-env.api.tcloudbasegateway.com/v1/functions/managed-function/oauth/token?webfn=true');
  assert.equal(calls[1].opts.headers.Authorization,'Bearer synthetic-key');
  assert.deepEqual(JSON.parse(calls[1].opts.body),{code:'test-code'});
  await assert.rejects(integrationProvider({}).appId(),{statusCode:503});
});
