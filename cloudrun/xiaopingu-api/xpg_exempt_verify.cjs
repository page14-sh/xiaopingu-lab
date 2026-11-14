// 存量演示豁免迁移 · 线上只读核对
// 生产库：匿名 GET 直连生产服务（无 xpgdemo. 前缀 → 落生产库）
// preview 库：demo_admin 登录拿 xpgdemo. 令牌，请求经生产服务路由转发到 preview 服务
const BASE = 'https://xiaopingu-assessment-308810-6-1300577165.sh.run.tcloudbase.com';
const PASSWORD = 'XpgDemo-71241!';

const PROD_CHECKS = [
  { id: '02f4182f-1e11-440c-a878-3c0a863a913e', label: '刘家艳（豁免种子）', expect: 'exempt' },
  { id: 'e5f5c262-7009-4d54-802b-3357080da22a', label: '华奇（真实·补传）', expect: 'empty' },
  { id: 'b52bf04b-4bfd-4cf8-84cc-dfa4f7948c46', label: '李凤杰（真实·补传）', expect: 'empty' },
  { id: 'fefee7fb-9925-4be0-a4fb-bf053c8178b9', label: '刘悦坦（pending·匿名不可见）', expect: 'hidden' },
];
const PREVIEW_CHECKS = [
  { id: '12e4dec5-7281-4e4b-99a6-62d4eebfcb2a', label: '演示咨询师·示例档案（豁免）', expect: 'exempt' },
  { id: 'e5f5c262-7009-4d54-802b-3357080da22a', label: '华奇·preview（真实·补传）', expect: 'empty' },
  { id: 'b52bf04b-4bfd-4cf8-84cc-dfa4f7948c46', label: '李凤杰·preview（真实·补传）', expect: 'empty' },
  { id: '788cf924-2b33-49d2-8f0e-672673ae36c7', label: '示例待审咨询师·甲（is_demo）', expect: 'exempt' },
];

async function jget(path, auth) {
  const res = await fetch(BASE + path, { headers: auth ? { authorization: 'Bearer ' + auth } : {} });
  const text = await res.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  return { status: res.status, body };
}

async function loginDemo() {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(BASE + '/auth/account', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'admin', username: 'demo_admin', password: PASSWORD }),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body && typeof body.token === 'string') return body.token;
    await new Promise(r => setTimeout(r, 2500));
  }
  throw new Error('demo login failed after retries');
}

function judge(check, row) {
  const declared = Array.isArray(row?.approaches) ? row.approaches : [];
  const verified = Array.isArray(row?.approaches_verified) ? row.approaches_verified : [];
  if (check.expect === 'exempt') {
    const ok = declared.length > 0 && verified.length === declared.length &&
      declared.every(a => verified.includes(a));
    return { ok, detail: `declared=${declared.length} verified=${verified.length}` };
  }
  if (check.expect === 'hidden') {
    // pending 咨询师对匿名不可见（review_status=approved 才公开）——空数组即正确
    return { ok: row === undefined, detail: row === undefined ? '匿名不可见（pending 未公开）' : `意外可见：${row?.name}` };
  }
  return { ok: verified.length === 0, detail: `declared=${declared.length} verified=${verified.length} (${verified.join('/') || '空'})` };
}

(async () => {
  let pass = 0, fail = 0;
  const report = (ok, label, detail) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label} — ${detail}`); ok ? pass++ : fail++; };

  // 0. 双服务健康检查
  for (const [name, url] of [['生产', BASE], ['preview', 'https://xiaopingu-assessment-preview-308810-6-1300577165.sh.run.tcloudbase.com']]) {
    try {
      const res = await fetch(url + '/health');
      report(res.ok, `${name}服务 /health`, `status=${res.status}`);
    } catch (e) { report(false, `${name}服务 /health`, String(e.message || e)); }
  }

  // 1. 生产库（匿名直连）
  console.log('\n== 生产库（匿名） ==');
  for (const c of PROD_CHECKS) {
    try {
      const r = await jget('/rest/v1/counselors?id=eq.' + c.id + '&select=*');
      if (r.status !== 200 || !Array.isArray(r.body)) { report(false, c.label, `HTTP ${r.status}`); continue; }
      if (!r.body[0]) {
        // 空数组仅对 hidden 用例合法（pending 咨询师匿名不可见）
        const { ok, detail } = judge(c, undefined);
        report(ok, c.label, ok ? detail : `HTTP 200 但结果为空（${detail}）`);
        continue;
      }
      const { ok, detail } = judge(c, r.body[0]);
      report(ok, c.label, detail);
    } catch (e) { report(false, c.label, String(e.message || e)); }
  }

  // 2. preview 库（demo 令牌路由）
  console.log('\n== preview 库（demo 令牌） ==');
  let token = null;
  try { token = await loginDemo(); } catch (e) { report(false, 'demo 登录', String(e.message || e)); }
  if (token) {
    report(token.startsWith('xpgdemo.'), 'demo 令牌前缀', token.slice(0, 12) + '…');
    for (const c of PREVIEW_CHECKS) {
      try {
        const r = await jget('/rest/v1/counselors?id=eq.' + c.id + '&select=*', token);
        if (r.status !== 200 || !Array.isArray(r.body) || !r.body[0]) { report(false, c.label, `HTTP ${r.status}`); continue; }
        const { ok, detail } = judge(c, r.body[0]);
        report(ok, c.label, detail);
      } catch (e) { report(false, c.label, String(e.message || e)); }
    }
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('脚本异常:', e); process.exit(1); });
