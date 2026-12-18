/* Service Account H5 entry. State and verifier stay in the initiating WeChat tab. */
window.XpgOfficialEntry = (() => {
  const pendingKey = 'xpg_official_pending';
  const status = () => document.getElementById('official-status');
  async function api(path, body) {
    const res = await fetch(SUPABASE_CONFIG.url + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.error?.message || '微信服务暂不可用，请稍后重试');
    return data;
  }

  async function start(target) {
    status().textContent = '正在打开微信授权…';
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const verifier = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    const result = await api('/auth/official/start', { verifier });
    const authorize = new URL(result.authorize_url);
    if (authorize.origin !== 'https://open.weixin.qq.com' ||
        authorize.searchParams.get('redirect_uri') !== location.origin + location.pathname) {
      throw new Error('请从服务号菜单的正式网址打开本页');
    }
    sessionStorage.setItem(pendingKey, JSON.stringify({ verifier, appid: result.appid, state: result.state, target }));
    location.replace(authorize.href);
  }

  async function finish(params) {
    // Strip authorization details before making any further requests.
    history.replaceState(null, '', location.pathname);
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
    sessionStorage.removeItem(pendingKey);
    if (!pending || pending.state !== params.get('state') || !params.get('code') || params.get('code') === 'authdeny') throw new Error('微信授权已取消或失效，请重新登录');
    const data = await api('/auth/official/finish', {
      appid: pending.appid, verifier: pending.verifier, state: pending.state, code: params.get('code')
    });
    if (!data.token || !data.visitor_id) throw new Error('未能取得微信登录会话，请重试');
    sessionStorage.setItem('xpg_official_subject', data.visitor_id);
    sessionStorage.setItem('xpg_official_token', data.token);
    return pending.target;
  }

  function open(showRecord) {
    // Only the registered callback origin can finish official-account OAuth.
    if (location.origin !== SUPABASE_CONFIG.officialWebOrigin) return false;
    const params = new URLSearchParams(location.search);
    const callback = params.has('state') || params.has('code');
    if ((!callback && visitorAccount() && (params.has('aid') || params.has('mine'))) || localStorage.getItem('xpg_demo_active') === '1' || params.get('legacy') === '1' ||
        (!callback && !/MicroMessenger/i.test(navigator.userAgent))) return false;

    const target = params.get('aid') || params.get('asid') || '';
    document.getElementById('gate').style.display = 'none';
    document.getElementById('official-records').hidden = false;
    const retry = document.getElementById('official-retry');
    retry.onclick = () => { location.replace(location.pathname); };
    async function run() {
      status().textContent = '正在确认微信身份…';
      let requested = target;
      if (callback) requested = await finish(params);
      else {
        // Each fresh menu visit identifies the current WeChat account.
        sessionStorage.removeItem('xpg_official_token');
        sessionStorage.removeItem('xpg_official_subject');
        await start(target);
        return;
      }
      if (requested) { showRecord(requested); return; }
      const rows = await api('/v1/xg/portal/my-assessments');
      const list = document.getElementById('official-list');
      for (const row of rows) {
        const link = document.createElement('a');
        link.className = 'btn ghost block';
        link.href = 'my-assessment.html?aid=' + encodeURIComponent(row.id);
        link.onclick = event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          history.replaceState(null, '', link.href);
          showRecord(row.id);
        };
        link.textContent = [String(row.created_at || '').slice(0,10), '评估 ' + (row.short_id || row.id.slice(0,8))].filter(Boolean).join(' · ');
        list.appendChild(link);
      }
      status().textContent = rows.length ? '选择一份评估查看报告。' : '已通过微信登录。你还没有用这个微信账号填写过评估。';
      document.getElementById('official-new').hidden = false;
    }
    run().catch(error => { status().textContent = error.message || '微信登录失败'; retry.hidden = false; });
    return true;
  }
  return { open };
})();
