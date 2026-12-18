const { randomBytes, randomUUID, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { COLLECTIONS: C, AssessmentError, documentKey } = require('../assessment/model');
const { AUDIENCE, fields, requirePrincipal } = require('../assessment/authorization');
const { validVisitor } = require('../assessment/visitor-identity');
const { LoginRateLimiter } = require('./login-code');

const derive = promisify(scrypt);
const PROFILE = 'scrypt:32768:8:3';
const METHOD = 'web-account';
const SESSION_MS = 8 * 3600000;
const WINDOW_MS = 15 * 60000;
const invalid = () => new AssessmentError('XPG_LOGIN_FAILED', '用户名或密码不正确。', 401);
const expired = () => new AssessmentError('XPG_SESSION_EXPIRED', '登录已失效，请重新登录。', 401);
const limited = () => new AssessmentError('XPG_TRY_LATER', '尝试次数过多，请稍后再试。', 429);
const fakeSalt = randomBytes(16).toString('hex');

function credentials(input, register) {
  fields(input, ['username', 'password']);
  const username = typeof input.username === 'string' ? input.username.normalize('NFKC').trim().toLowerCase() : '';
  if (!/^[\p{Script=Han}a-z0-9][\p{Script=Han}a-z0-9_-]{2,31}$/u.test(username)) {
    throw new AssessmentError('XPG_USERNAME', '用户名需为 3–32 个汉字、字母、数字、下划线或短横线，首位为汉字、字母或数字。', 400);
  }
  const { password } = input;
  if (typeof password !== 'string' || !password.trim() || password.length > 128 ||
      (register && ([...password].length < 12 || password.normalize('NFKC').trim().toLowerCase() === username))) {
    if (!register) throw invalid();
    throw new AssessmentError('XPG_PASSWORD', '密码需为 12–128 个字符，不能与用户名相同。', 400);
  }
  return { username, password, key: documentKey(METHOD, username) };
}

// Only the private account collection contains password verifiers. The business
// identity is random, independent of the username, browser and older receipts.
function createVisitorAccount({ source, signSession, sessionSecret, readJson, sendJson, now = Date.now }) {
  const failures = new LoginRateLimiter({ maxPerCredential: 8, maxPerIp: 32, windowMs: WINDOW_MS });
  const registrations = new LoginRateLimiter({ maxPerIp: 12, windowMs: WINDOW_MS });
  let hashing = 0;
  async function hash(password, salt) {
    if (hashing >= 2) throw limited();
    hashing++;
    try {
      return await derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
    } finally {
      hashing--;
    }
  }

  async function authenticate(input, register, ip) {
    const { username, password, key } = credentials(input, register);
    if (register) {
      if (!registrations.allowed(ip, '')) throw limited();
      registrations.recordFailure(ip, '');
    } else if (!failures.allowed(ip, key)) throw limited();
    const account = await source.get(C.visitorAccounts, key);
    if (!register && account?.locked_until > now()) throw limited();
    const salt = register ? randomBytes(16).toString('hex') : account?.salt || fakeSalt;
    const verifier = await hash(password, salt);
    const matches = !register && account?.profile === PROFILE && /^[a-f0-9]{128}$/.test(account.password_hash) &&
      timingSafeEqual(verifier, Buffer.from(account.password_hash, 'hex'));
    const sid = randomUUID();
    const issued = now(), exp = issued + SESSION_MS;
    const id = register ? 'web_' + randomUUID() : account?.visitor_id;
    const result = await source.transaction(async tx => {
      let current = await tx.get(C.visitorAccounts, key);
      if (register) {
        if (current) throw new AssessmentError('XPG_USERNAME_TAKEN', '该用户名已被使用，请换一个或直接登录。', 409);
        current = { visitor_id: id, username, profile: PROFILE, salt, password_hash: verifier.toString('hex'),
          created_at: new Date(issued).toISOString() };
      } else {
        if (!current || id !== current.visitor_id || current.password_hash !== account?.password_hash) return 'invalid';
        if (current.locked_until > issued) return 'limited';
        if (!matches) {
          const count = issued - (current.window_start || 0) < WINDOW_MS ? (current.failures || 0) + 1 : 1;
          await tx.put(C.visitorAccounts, key, { ...current, failures:count,
            window_start:count === 1 ? issued : current.window_start, locked_until:count >= 8 ? issued + WINDOW_MS : 0 });
          return count >= 8 ? 'limited' : 'invalid';
        }
      }
      const prior = await tx.get(C.visitors, id);
      if (register ? !!prior : !validVisitor(prior, METHOD)) return 'invalid';
      const visitor = prior || { visitor_id:id, provider:METHOD, disabled:false, created_at:current.created_at };
      const sessions = (visitor.sessions || []).filter(s => s.exp > issued).slice(-4);
      sessions.push({ sid, exp });
      await tx.put(C.visitorAccounts, key, { ...current, failures:0, window_start:0, locked_until:0 });
      await tx.put(C.visitors, id, { ...visitor, sessions });
      return 'ok';
    });
    if (result !== 'ok') {
      failures.recordFailure(ip, key);
      throw result === 'limited' ? limited() : invalid();
    }
    failures.reset(key);
    const token = signSession({ role:'visitor', subject:id, auth_method:METHOD, aud:AUDIENCE, demo:false, sid, exp }, sessionSecret);
    return { token, visitor_id:id, username, expires_at:exp };
  }

  async function verify(session) {
    if (session?.auth_method !== METHOD || session.role !== 'visitor') throw expired();
    requirePrincipal(session);
    const row = await source.get(C.visitors, session.subject);
    if (!validVisitor(row, METHOD) || !row.sessions?.some(s => s.sid === session.sid && s.exp > now())) throw expired();
  }

  return async function handle(req, res, url, session) {
    const match = /^\/auth\/visitor-account\/(register|login|logout|session)$/.exec(url.pathname);
    if (!match && session?.auth_method !== METHOD) return false;
    if (!match && url.pathname.startsWith('/auth/')) return false;
    try {
      if (!match) {
        await verify(session);
        return false;
      }
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Vary','Authorization');
      const action = match[1];
      if (url.search || req.method !== (action === 'session' ? 'GET' : 'POST')) {
        throw new AssessmentError('XPG_BAD_REQUEST','请求方式不正确。',400);
      }
      if (action === 'login' || action === 'register') {
        const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
        const input = await readJson(req, 2048);
        const data = await authenticate(input, action === 'register', ip);
        sendJson(res, action === 'register' ? 201 : 200, data);
      } else {
        await verify(session);
        if (action === 'logout') {
          await source.transaction(async tx => {
            const row = await tx.get(C.visitors, session.subject);
            if (row) await tx.put(C.visitors, session.subject, { ...row, sessions:row.sessions.filter(s => s.sid !== session.sid) });
          });
          sendJson(res, 200, { ok:true });
        } else sendJson(res, 200, { visitor_id:session.subject, expires_at:session.exp });
      }
    } catch (error) {
      if (error instanceof AssessmentError) sendJson(res, error.statusCode, { code:error.code, message:error.message });
      else if ([400,413].includes(error.statusCode)) sendJson(res, error.statusCode, {message:'请求内容不正确。'});
      else sendJson(res, 503, {message:'账号服务暂不可用，请稍后重试。'});
    }
    return true;
  };
}
module.exports = { createVisitorAccount };
