const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createRequestHandler, signSession } = require('../app');
const { fixture } = require('../../../scripts/fixtures/v2-portal.cjs');
const { Readable } = require('node:stream');

async function nativePortal() {
  const f = await fixture();
  const handler = createRequestHandler({store: f.store, portalEnabled: true, sessionSecret: 'synthetic-test-key'});
  async function request(path, body, token) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, { method: body ? 'POST' : 'GET', url: path, headers: token ? {authorization:'Bearer '+token} : {} });
    let status, data;
    await handler(req, {setHeader(){},writeHead(value){status=value;}, end(value){data=JSON.parse(value);}});
    return {status,data};
  }
  return { ...f, request };
}

test('native visitors can submit without a Web receipt and read only their own records from the menu', async () => {
  const f = await nativePortal();
  async function visitor(openid) {
    const {id} = await f.store.identity.exchangeIdentity({ appid:'mini-test', openid, exp:Date.now()/1000+60, jti:randomBytes(16).toString('hex') });
    return signSession({role:'visitor',subject:id,aud:'xg-assessment',auth_method:'wechat-cloud',demo:false,exp:Date.now()+60000}, 'synthetic-test-key');
  }
  const own = await visitor('synthetic-first'), other = await visitor('synthetic-second');
  const saved = await f.request('/rest/v1/assessments', {visitor_name:'测试',crisis_level:'safe'}, own);
  assert.equal(saved.status, 201);
  const id = saved.data[0].id;
  const list = '/v1/xg/portal/my-assessments';
  assert.deepEqual((await f.request(list, null, own)).data.map(row=>row.id), [id]);
  assert.deepEqual((await f.request(list, null, other)).data, []);
  assert.equal((await f.request(list)).status, 401);
  assert.deepEqual((await f.request('/rest/v1/assessments?id=eq.'+id)).data, []);
  assert.equal((await f.request('/auth/history', {credential:id})).status, 403);
  const appointments = await f.request('/v1/xg/portal/appointments?assessment_id='+id, null, own);
  assert.deepEqual(appointments, {status:200,data:[]});
});
