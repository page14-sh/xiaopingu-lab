const { createHmac, timingSafeEqual } = require('node:crypto');
const { COLLECTIONS, AssessmentError, documentKey } = require('../assessment/model');
const { AUDIENCE, fields, deny } = require('../assessment/authorization');
const { validVisitor } = require('../assessment/visitor-identity');

const WINDOW_MS = 5 * 60000;
const CALLBACK = 'https://www.xpgpsy.com/my-assessment.html';
const providerError = () => new AssessmentError('XPG_OFFICIAL_UNAVAILABLE', '服务号授权暂不可用，请稍后重试', 503);

// Integration Center holds the WeChat secret. Only the server calls its HTTP function.
function integrationProvider(env, request = fetch) {
  const { TCB_ENV: environment, CLOUDBASE_APIKEY: key, XPG_OFFICIAL_OAUTH_FUNCTION: name } = env;
  async function call(route, body) {
    if (!key || !/^[a-z0-9-]+$/.test(environment || '') || !/^[\w-]{1,128}$/.test(name || '')) throw providerError();
    const endpoint = 'https://' + environment + '.api.tcloudbasegateway.com/v1/functions/' + name + '/oauth/' + route + '?webfn=true';
    let result;
    try {
      const r = await request(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!r.ok) throw providerError();
      result = await r.json();
    } catch { throw providerError(); }
    if (result?.code !== 0 || !result.data) {
      if (route === 'token') throw new AssessmentError('XPG_OFFICIAL_CODE', '微信授权未完成或已过期，请重新登录', 401);
      throw providerError();
    }
    return result.data;
  }
  return {
    async appId() { return (await call('config', {})).appId; },
    async openid(code) { return (await call('token', { code })).openid; }
  };
}

function createOfficialOAuth({ source, signSession, sessionSecret, readJson, sendJson,
  provider = integrationProvider(process.env), now = () => Date.now() }) {
  function signedState(stamp, verifier, appId) {
    return stamp + createHmac('sha256', sessionSecret)
      .update(JSON.stringify(['official-oauth', stamp, verifier, appId, CALLBACK])).digest('hex');
  }
  return async function handle(req, res, url) {
    const start = url.pathname === '/auth/official/start';
    if (!start && url.pathname !== '/auth/official/finish') return false;
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') throw new AssessmentError('XPG_METHOD', '请使用 POST', 405);
    const input = await readJson(req, 2048);
    fields(input, start ? ['verifier'] : ['verifier', 'state', 'code', 'appid']);
    if (typeof input.verifier !== 'string' || !/^[a-f0-9]{64}$/.test(input.verifier)) deny('请从原微信页面重新登录');
    if (start) {
      const appId = await provider.appId();
      if (typeof appId !== 'string' || !/^wx[0-9a-f]{16}$/i.test(appId)) throw providerError();
      const state = signedState(String(now()), input.verifier, appId);
      const authorize = new URL('https://open.weixin.qq.com/connect/oauth2/authorize');
      authorize.search = new URLSearchParams({ appid: appId, redirect_uri: CALLBACK, response_type: 'code', scope: 'snsapi_base', state });
      authorize.hash = 'wechat_redirect';
      sendJson(res, 200, { authorize_url: authorize.href, state, appid: appId });
      return true;
    }
    const { state, code, appid } = input;
    if (typeof state !== 'string' || !/^\d{13}[a-f0-9]{64}$/.test(state) ||
        typeof appid !== 'string' || !/^wx[0-9a-f]{16}$/i.test(appid) ||
        typeof code !== 'string' || !/^[\w-]{1,256}$/.test(code)) deny('微信授权信息无效，请重新登录');
    const stamp = state.slice(0, 13);
    const expires = Number(stamp) + WINDOW_MS;
    if (now() < Number(stamp) || now() >= expires ||
        !timingSafeEqual(Buffer.from(state), Buffer.from(signedState(stamp, input.verifier, appid)))) deny('微信授权已失效，请重新登录');
    if (await provider.appId() !== appid) throw providerError();
    const openid = await provider.openid(code);
    if (typeof openid !== 'string' || !/^[\w-]{1,128}$/.test(openid)) throw providerError();
    const id = 'oa_' + documentKey(appid, openid);
    const receipt = documentKey('official-oauth', state);
    await source.transaction(async tx => {
      if (now() >= expires || await tx.get(COLLECTIONS.assertions, receipt)) deny('此授权已使用或过期，请重新登录');
      const existing = await tx.get(COLLECTIONS.visitors, id);
      if (existing && !validVisitor(existing, 'wechat-official')) deny('该来访身份不可用');
      if (!existing) await tx.put(COLLECTIONS.visitors, id, { visitor_id: id, provider: 'wechat-official', disabled: false, created_at: new Date(now()).toISOString() });
      await tx.put(COLLECTIONS.assertions, receipt, { visitor_id: id, expires_at: expires });
    });
    const exp = now() + 3600000;
    const token = signSession({ role: 'visitor', subject: id, auth_method: 'wechat-official', aud: AUDIENCE, demo: false, exp }, sessionSecret);
    sendJson(res, 200, { token, visitor_id: id, expires_at: exp });
    return true;
  };
}
module.exports = { createOfficialOAuth, integrationProvider };
