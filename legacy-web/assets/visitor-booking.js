/* Registration is tied to the visitor's own authenticated assessment. */
(function (global) {
  'use strict';
  const DAY = 86400000;
  const china = value => new Date(new Date(value).getTime() + 8 * 3600000);
  const dayKey = value => china(value).toISOString().slice(0, 10);
  const monday = value => dayKey(new Date(value).getTime() - (china(value).getUTCDay() + 6) % 7 * DAY);
  const dateText = value => {
    const date = china(value);
    return (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日 周' + '日一二三四五六'[date.getUTCDay()];
  };
  const clock = value => china(value).toISOString().slice(11, 16);
  function timeText(slot) {
    return clock(slot.start_at) + '–' + (dayKey(slot.start_at) === dayKey(slot.end_at) ? '' : '次日 ') + clock(slot.end_at);
  }
  const when = slot => dateText(slot.start_at) + ' ' + timeText(slot);
  function add(parent, tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  }
  function button(parent, text, action, cls) {
    const b = add(parent, 'button', text, cls || 'btn ghost');
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  const LABELS = {
    confirmed: '双方已确认', awaiting_counselor_confirmation: '等待咨询师确认',
    completed: '已完成', feedback_pending: '待双方反馈', payment_mismatch: '金额不一致',
    cancelled: '已取消', expired: '未确认，时段已过期'
  };

  let generation = 0;
  async function mount(root, record, assessmentId) {
    const version = ++generation;
    const current = () => generation === version;
    const counselorId = record.match_request_cid;
    root.replaceChildren();
    root.hidden = !counselorId || !['pending', 'visitor_confirmed', 'approved', 'contacted'].includes(record.match_request_status);
    if (root.hidden) return;

    const heading = add(root, 'div', '', 'booking-head');
    add(heading, 'h2', '我的预约');
    const refresh = button(heading, '刷新', () => location.reload(), 'booking-refresh');
    add(root, 'p', '以下时间均为北京时间（UTC+8）。', 'note');
    const status = add(root, 'p', '正在加载预约…', 'booking-message');
    status.setAttribute('role', 'status');
    const area = add(root, 'div');
    if (location.hash === '#booking') root.scrollIntoView({ block: 'start' });

    const api = SUPABASE_CONFIG.url + '/v1/xg/portal/appointments';
    async function send(path, body, query) {
      const params = new URLSearchParams({ assessment_id: assessmentId, ...query });
      const response = await fetch(api + path + '?' + params, {
        method: body ? 'POST' : 'GET', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) {
        const error = new Error(result?.message || result?.error?.message || '预约服务暂不可用，请刷新后重试。');
        error.status = response.status;
        throw error;
      }
      return result;
    }

    // Reuse the existing receipt exchange, never promote a report URL to a write credential.
    async function restore() {
      const credential = localStorage.getItem('xpg_v2_visitor_credential');
      if (!credential || visitorAccount() || sessionStorage.getItem('xpg_official_token') || localStorage.getItem('xpg_demo_active') === '1') return false;
      const r = await fetch(SUPABASE_CONFIG.url + '/auth/visitor-receipt', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential })
      });
      if (!r.ok) return false;
      const data = await r.json();
      if (!data.token || !current()) return false;
      localStorage.setItem('xpg_v2_visitor_token', data.token);
      return true;
    }

    function failure(error) {
      if (!current()) return;
      status.classList.add('booking-error');
      if (error.status === 401 || error.status === 403) {
        area.replaceChildren();
        status.textContent = '请使用本次初评的来访者身份登录，再从咨询档案进入预约。';
        add(area, 'a', '来访者登录', 'btn block').href = 'index.html?login=1&next=records';
        add(area, 'a', '使用填写凭证登录', 'btn ghost block').href = 'portal.html?role=visitor';
      } else {
        status.textContent = error.message || '连接失败，请刷新核对预约状态。';
      }
    }

    let submitting = false;
    async function mutate(path, body, message, label) {
      if (submitting || !current()) return;
      submitting = true;
      try {
        if (message && !await global.XPG_CONFIRM(message, label)) return;
        if (!current()) return;
        const controls = Array.from(area.querySelectorAll('button:not(:disabled),input,textarea'));
        controls.forEach(el => { el.disabled = true; });
        refresh.disabled = true;
        status.textContent = '正在提交…';
        try {
          await send(path, body);
          if (current()) load(); // reload the assessment too, including matching and contact permissions
        } catch (error) {
          if (error.status === 409 || !error.status || error.status >= 500) {
            area.replaceChildren();
            status.textContent = (error.status === 409 ? error.message : '暂时无法确认提交结果。') + ' 请刷新核对最新状态。';
            button(area, '刷新预约', () => location.reload(), 'btn block');
          } else {
            controls.forEach(el => { el.disabled = false; });
            failure(error);
          }
        } finally {
          refresh.disabled = false;
        }
      } finally {
        submitting = false;
      }
    }

    function showBooking(row) {
      const card = add(area, 'div', '', 'booking-summary');
      add(card, 'strong', when(row));
      add(card, 'span', LABELS[row.status] || '预约状态待核对', 'booking-state');
      const path = '/' + encodeURIComponent(row.appointment_id);
      if (['confirmed','awaiting_counselor_confirmation'].includes(row.status) && Date.parse(row.start_at) > Date.now()) {
        button(card, '取消预约', () => mutate(path + '/cancel', {}, '取消 ' + when(row) + ' 的预约？时段将重新开放。', '确认取消预约'));
      } else if (row.status === 'feedback_pending' || row.status === 'payment_mismatch') {
        if (row.submitted_feedback && row.status !== 'payment_mismatch') {
          add(card, 'p', '已确认 ' + row.confirmed_amount + ' 元，等待咨询师反馈。', 'note');
          return;
        }
        if (row.status === 'payment_mismatch') {
          add(card, 'p', '你填写了 ' + row.confirmed_amount + ' 元，咨询师填写了 ' + row.other_party_confirmed_amount + ' 元。请核对后重新提交。', 'note');
        }
        const form = add(card, 'form');
        const amount = add(add(form, 'label', '实际支付金额（元）'), 'input');
        Object.assign(amount, { type: 'number', inputMode: 'decimal', required: true, min: '0', max: '1000000', step: '0.01' });
        if (row.confirmed_amount != null) amount.value = row.confirmed_amount;
        const feedback = add(add(form, 'label', '本次反馈（选填）'), 'textarea');
        feedback.maxLength = 2000;
        add(form, 'button', '提交反馈', 'btn block').type = 'submit';
        form.onsubmit = event => {
          event.preventDefault();
          mutate(path + '/feedback', { amount: Number(amount.value), feedback: feedback.value }, '确认本次实际支付 ' + amount.value + ' 元？', '确认提交');
        };
      }
    }

    async function showSlots() {
      const start = Date.now();
      const weeks = [...new Set([monday(start), monday(start + 7 * DAY)])];
      const results = await Promise.all(weeks.map(week_start => send('/availability', null, { counselor_id: counselorId, week_start })));
      if (!current()) return;
      const slots = results.flatMap(d => d.slots).filter(s => Date.parse(s.start_at) > Date.now() && Date.parse(s.start_at) <= start + 7 * DAY)
        .sort((a, b) => a.start_at.localeCompare(b.start_at));
      const open = slots.filter(slot => slot.state === 'available');
      status.textContent = open.length ? '请选择未来 7 天的咨询时间。咨询师确认后预约生效。' : '未来 7 天暂无可预约时段，请稍后刷新查看。';
      if (!slots.length) return;
      const groups = new Map();
      let selected;
      for (const slot of slots) {
        const day = dateText(slot.start_at);
        if (!groups.has(day)) {
          const line = add(area, 'div', '', 'booking-day');
          add(line, 'strong', day);
          groups.set(day, add(line, 'div', '', 'booking-times'));
        }
        const label = timeText(slot);
        const available = slot.state === 'available';
        const b = button(groups.get(day), label + (available ? '' : ' 已约'), () => {
          if (selected) selected.setAttribute('aria-pressed','false');
          selected = b;
          b.setAttribute('aria-pressed','true');
          summary.textContent = '已选 ' + when(slot);
          submit.disabled = false;
          submit.onclick = () => {
            if (Date.parse(slot.start_at) <= Date.now()) return failure(new Error('该时段已过期，请刷新。'));
            mutate('/request', { assessment_id: assessmentId, counselor_id: counselorId, start_at: slot.start_at },
              '确认预约 ' + when(slot) + '（北京时间）？提交后还需咨询师确认。', '确认预约');
          };
        }, 'booking-slot');
        b.disabled = !available;
        b.setAttribute('aria-label', day + ' ' + b.textContent);
        b.setAttribute('aria-pressed','false');
      }
      if (!open.length) return;
      const summary = add(area, 'p', '尚未选择时段', 'booking-selection');
      summary.setAttribute('aria-live', 'polite');
      const submit = button(area, '提交预约', null, 'btn block');
      submit.disabled = true;
    }

    try {
      let rows;
      try {
        rows = await send('');
      } catch (error) {
        if (![401,403].includes(error.status) || !await restore()) throw error;
        rows = await send('');
      }
      if (!current()) return;
      const relevant = rows.filter(row => row.counselor_id === counselorId);
      const active = relevant.find(row => ['awaiting_counselor_confirmation','confirmed','feedback_pending','payment_mismatch'].includes(row.status));
      status.textContent = '';
      if (active) {
        showBooking(active);
      } else {
        await showSlots();
      }
      const previous = relevant.filter(row => row !== active).reverse();
      if (previous.length && current()) {
        const history = add(area, 'details', '', 'booking-history');
        add(history, 'summary', '以往预约（' + previous.length + '）');
        previous.forEach(row => showBookingInHistory(history,row));
      }
    } catch (error) {
      failure(error);
    }
  }
  function showBookingInHistory(parent, row) {
    add(parent, 'p', when(row) + ' · ' + (LABELS[row.status] || '已结束'), 'note');
  }
  global.XpgBooking = { mount };
})(window);
