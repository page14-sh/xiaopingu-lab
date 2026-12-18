// Separate visitor sessions from staff, receipt-based and demo logins.
(function (global) {
  'use strict';
  const byId = id => document.getElementById(id);
  const query = new URLSearchParams(location.search);
  const demo = () => localStorage.getItem('xpg_demo_active') === '1';
  const hint = byId('visitor-hint');
  const opener = document.querySelector('.visitor-start');
  let checking = false;

  async function request(action, fields) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 65000);
    try {
      const response = await fetch(SUPABASE_CONFIG.url + '/auth/visitor-account/' + action, {
        method:fields ? 'POST' : 'GET', cache:'no-store', redirect:'error',
        headers:{'Content-Type':'application/json'},
        ...(fields ? {body:JSON.stringify(fields)} : {}), signal:controller.signal
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const error = new Error(data?.message || '账号服务暂时不可用，请稍后再试。');
        error.status = response.status;
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }

  function open(mode, next) {
    if (demo() || visitorAccount() || officialVisitorToken() || byId('visitor-dialog')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'visitor-dialog';
    dialog.setAttribute('aria-labelledby','visitor-title');
    dialog.innerHTML = `
      <form class="visitor-form">
        <div class="visitor-titlebar">
          <h2 id="visitor-title">来访者账号</h2>
          <button type="button" class="visitor-close" aria-label="关闭">×</button>
        </div>
        <p id="visitor-intro"></p>
        <div class="visitor-tabs" aria-label="账号操作">
          <button type="button" data-mode="login">登录</button>
          <button type="button" data-mode="register">注册</button>
        </div>
        <label for="visitor-name">用户名</label>
        <input id="visitor-name" name="username" required maxlength="32" autocomplete="username"
          autocapitalize="none" spellcheck="false" placeholder="请输入用户名" aria-describedby="visitor-name-tip">
        <small id="visitor-name-tip" hidden>3–32 位，可用汉字、字母、数字、下划线和短横线。建议使用昵称。</small>
        <label for="visitor-password">密码</label>
        <div class="visitor-pass">
          <input id="visitor-password" name="password" type="password" required maxlength="128" placeholder="请输入密码" aria-describedby="visitor-pass-tip">
          <button type="button" id="visitor-reveal" aria-pressed="false">显示</button>
        </div>
        <small id="visitor-pass-tip" hidden>12–128 个字符，请妥善保存。目前不支持自助找回密码。</small>
        <div id="visitor-repeat-wrap" hidden>
          <label for="visitor-repeat">确认密码</label>
          <input id="visitor-repeat" type="password" autocomplete="new-password" maxlength="128" placeholder="请再次输入密码">
        </div>
        <p id="visitor-status" role="alert"></p>
        <button class="visitor-submit" type="submit"></button>
        <a class="visitor-old" href="my-assessment.html?legacy=1">用评估号查看旧报告</a>
      </form>`;
    document.body.append(dialog);
    const form = dialog.querySelector('form');
    const username = byId('visitor-name');
    const pass = byId('visitor-password');
    const repeat = byId('visitor-repeat');
    const status = byId('visitor-status');
    const reveal = byId('visitor-reveal');
    const submit = form.querySelector('[type=submit]');
    const tabs = form.querySelectorAll('[data-mode]');
    const closeButton = form.querySelector('.visitor-close');
    let busy = false;
    function switchMode(value) {
      mode = value;
      const register = value === 'register';
      tabs.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === value)));
      byId('visitor-title').textContent = register ? '注册来访者账号' : '来访者登录';
      byId('visitor-intro').textContent = next === 'start' ? '登录或注册后，继续本次评估。' :
        register ? '新评估会保存在这个账号下，旧报告仍可凭原链接查看。' : '登录后查看自己的评估和预约。';
      byId('visitor-repeat-wrap').hidden = byId('visitor-name-tip').hidden = byId('visitor-pass-tip').hidden = !register;
      repeat.required = register;
      repeat.disabled = !register;
      pass.autocomplete = register ? 'new-password' : 'current-password';
      pass.value = repeat.value = status.textContent = '';
      pass.type = repeat.type = 'password';
      reveal.textContent = '显示';
      reveal.setAttribute('aria-pressed','false');
      submit.textContent = (register ? '注册并登录' : '登录') + (next === 'start' ? '，继续评估' : '');
      username.focus();
    }
    tabs.forEach(b => b.onclick = () => switchMode(b.dataset.mode));
    reveal.onclick = () => {
      const show = pass.type === 'password';
      pass.type = repeat.type = show ? 'text' : 'password';
      reveal.textContent = show ? '隐藏' : '显示';
      reveal.setAttribute('aria-pressed',String(show));
    };
    closeButton.onclick = () => dialog.close();
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { form.reset(); dialog.remove(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      const register = mode === 'register';
      if (register && [...pass.value].length < 12) {
        status.textContent = '密码至少需要 12 个字符。'; pass.focus(); return;
      }
      if (register && pass.value !== repeat.value) {
        status.textContent = '两次输入的密码不一致。'; repeat.focus(); return;
      }
      const fields = { username:username.value.trim(), password:pass.value };
      busy = true;
      const controls = [...form.elements].filter(el => !el.disabled);
      controls.forEach(el => { el.disabled = true; });
      status.textContent = register ? '正在创建账号…' : '正在登录…';
      try {
        const account = await request(mode, fields);
        if (!account.token || !account.visitor_id) throw new Error('未能取得登录信息，请重新登录。');
        sessionStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(account));
        dialog.close();
        // Reload before opening the questionnaire so draft/consent keys use the new subject.
        location.replace(next === 'start' ? 'index.html?start=1' : next === 'records' ? 'my-assessment.html?mine=1' : 'index.html');
      } catch (error) {
        status.textContent = error.status ? error.message : '未能确认登录状态，请检查网络或浏览器存储权限后重试。';
        busy = false;
        controls.forEach(el => { el.disabled = false; });
      }
    };
    switchMode(mode);
    dialog.showModal();
    username.focus();
  }

  function render(account) {
    byId('visitor-anonymous').hidden = Boolean(account);
    byId('visitor-signed').hidden = !account;
    byId('visitor-greeting').textContent = account ? '你好，' + account.username : '来访者';
    hint.textContent = account ? '本次评估将保存到你的账号。' : '登录后可保存评估、查看进度和预约咨询。';
  }

  async function check(next) {
    if (checking) return;
    const account = visitorAccount();
    if (!account) {
      if (next) open('login', next);
      return;
    }
    checking = true;
    opener.disabled = true;
    hint.textContent = '正在确认登录状态…';
    try {
      const data = await request('session');
      if (data.visitor_id !== account.visitor_id) throw Object.assign(new Error(), {status:401});
      render(account);
      if (next === 'start') startSignedAssessment();
      else if (next === 'records') location.replace('my-assessment.html?mine=1');
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearVisitorAccount();
        render(null);
        if (next) open('login',next);
      } else {
        hint.textContent = '暂时无法确认登录状态，请检查网络后重试。';
      }
    } finally {
      checking = false;
      opener.disabled = false;
    }
  }

  global.XpgVisitor = {
    begin(start) {
      if (demo() || officialVisitorToken()) return start();
      return check('start');
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    opener.disabled = false;
    if (demo() || officialVisitorToken()) {
      document.querySelector('.visitor-nav').hidden = true;
      hint.textContent = demo() ? '演示模式 · 请仅使用测试资料' : '已通过微信登录';
      return;
    }
    const bar = document.querySelector('.demo-account-bar');
    if (bar) byId('visitor-demo').append(bar);
    for (const b of document.querySelectorAll('[data-visitor]')) {
      b.onclick = () => open(b.dataset.visitor);
      b.disabled = false;
    }
    byId('visitor-logout').onclick = logoutVisitorAccount;
    const account = visitorAccount();
    render(account);
    if (query.has('view')) return;
    const next = query.get('start') === '1' ? 'start' : query.get('next') === 'records' ? 'records' : '';
    if (query.has('login') && !account) open('login',next);
    else if (account || next) check(next);
    if (next || query.has('login')) history.replaceState(null,'',location.pathname);
  });
})(window);
