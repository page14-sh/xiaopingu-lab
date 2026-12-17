const { randomUUID } = require('node:crypto');
const { COLLECTIONS: C, AssessmentError, documentKey } = require('../assessment/model');
const { requireAdmission } = require('../assessment/admission');
const { deny } = require('../assessment/authorization');

const ACTIVE = new Set(['awaiting_counselor_confirmation', 'confirmed', 'feedback_pending', 'payment_mismatch']);
const MINUTE = 60 * 1000;

function fail(code, message, status = 409) {
  throw new AssessmentError(code, message, status);
}

function iso(value, field) {
  if (typeof value !== 'string' || !value) fail('XPG_BAD_PARAM', `${field} 必须是 ISO 时间`, 400);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) fail('XPG_BAD_PARAM', `${field} 无效`, 400);
  return date.toISOString();
}

function weekOf(value) {
  const date = new Date(value);
  const local = new Date(date.getTime() + 8 * 60 * MINUTE);
  const day = (local.getUTCDay() + 6) % 7;
  local.setUTCDate(local.getUTCDate() - day);
  return local.toISOString().slice(0, 10);
}

function safeSlots(slots, now) {
  if (!Array.isArray(slots) || slots.length > 120) fail('XPG_BAD_PARAM', '可预约时段格式不正确', 400);
  const seen = new Set();
  const sorted = slots.map((slot) => {
    if (!slot || typeof slot !== 'object') fail('XPG_BAD_PARAM', '可预约时段格式不正确', 400);
    const start_at = iso(slot.start_at, 'start_at');
    const end_at = iso(slot.end_at, 'end_at');
    const duration = new Date(end_at).getTime() - new Date(start_at).getTime();
    if (duration < 30 * MINUTE || duration > 3 * 60 * MINUTE || duration % (10 * MINUTE) !== 0) {
      fail('XPG_BAD_PARAM', '每个时段须为 30–180 分钟且按 10 分钟对齐', 400);
    }
    if (new Date(start_at).getTime() <= now.getTime()) fail('XPG_BAD_PARAM', '不能维护过去的时段', 400);
    const key = `${start_at}|${end_at}`;
    if (seen.has(key)) fail('XPG_BAD_PARAM', '可预约时段重复', 400);
    seen.add(key);
    return { start_at, end_at };
  }).sort((a, b) => a.start_at.localeCompare(b.start_at));
  for (const [i, slot] of sorted.entries()) {
    if (i && slot.start_at < sorted[i - 1].end_at) fail('XPG_SLOT_OVERLAP', '可预约时段不能重叠', 400);
    if (weekOf(slot.start_at) !== weekOf(Date.parse(slot.end_at) - 1)) fail('XPG_BAD_PARAM', '时段不能跨自然周', 400);
  }
  return sorted;
}

function clearReference(intake) {
  delete intake.appointment_id;
  delete intake.appointment_start_at;
  delete intake.appointment_end_at;
  if (intake.match_request_status === 'visitor_confirmed') intake.match_request_status = 'pending';
}

function stateOf(row, now) {
  if (!row || !ACTIVE.has(row.status)) return row?.status || 'cancelled';
  if (row.status === 'awaiting_counselor_confirmation' && Date.parse(row.start_at) <= now.getTime()) return 'expired';
  if (row.status === 'awaiting_counselor_confirmation' || new Date(row.end_at).getTime() > now.getTime()) return row.status;
  if (row.visitor_feedback && row.counselor_feedback) {
    return Number(row.visitor_feedback.amount) === Number(row.counselor_feedback.amount) ? 'completed' : 'payment_mismatch';
  }
  return 'feedback_pending';
}

function visible(row, principal, now) {
  const status = stateOf(row, now);
  const shared = {
    appointment_id: row.appointment_id,
    assessment_id: row.assessment_id,
    counselor_id: row.counselor_id,
    start_at: row.start_at,
    end_at: row.end_at,
    status,
    visitor_confirmed_at: row.visitor_confirmed_at,
    counselor_confirmed_at: row.counselor_confirmed_at || null,
    cancellation: row.cancellation || null,
    override: row.override || null
  };
  if (principal.role === 'admin') return { ...shared, visitor_id: row.visitor_id, visitor_feedback: row.visitor_feedback || null, counselor_feedback: row.counselor_feedback || null };
  const ownFeedback = principal.role === 'visitor' ? row.visitor_feedback : row.counselor_feedback;
  const peerFeedback = principal.role === 'visitor' ? row.counselor_feedback : row.visitor_feedback;
  return {
    ...shared,
    submitted_feedback: Boolean(ownFeedback),
    other_party_submitted_feedback: Boolean(peerFeedback),
    confirmed_amount: ownFeedback?.amount ?? null,
    other_party_confirmed_amount: peerFeedback?.amount ?? null,
    amount_confirmed: Boolean(ownFeedback && peerFeedback && Number(ownFeedback.amount) === Number(peerFeedback.amount))
  };
}

function createAppointments({ source, scan, approveMatchIn, now = () => new Date() }) {
  async function overdueFeedbackCount(counselorId) {
    const current = now();
    const rows = await scan(C.appointments, { counselor_id: counselorId });
    return rows.filter((row) => new Date(row.end_at).getTime() <= current.getTime() &&
      ['feedback_pending', 'payment_mismatch'].includes(stateOf(row, current)) && !row.counselor_feedback).length;
  }

  async function isCounselorBlocked(counselorId) {
    return (await overdueFeedbackCount(counselorId)) >= 3;
  }

  async function setAvailability(principal, input) {
    if (principal.role !== 'counselor') deny('仅咨询师可维护日历');
    const current = now();
    const slots = safeSlots(input.slots, current);
    const week_start = typeof input.week_start === 'string' ? input.week_start : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week_start)) fail('XPG_BAD_PARAM', 'week_start 格式不正确', 400);
    if (slots.some((slot) => weekOf(slot.start_at) !== week_start)) fail('XPG_BAD_PARAM', '时段必须属于同一自然周', 400);
    const id = documentKey('availability', principal.subject, week_start);
    // The calendar document serializes a slot claim and edits to that week.
    // Client input may never create/remove a reservation.
    return source.transaction(async tx => {
      const previous = await tx.get(C.availability, id);
      const next = slots.map(slot => ({ ...slot }));
      for (const old of previous?.slots || []) {
        if (!old.reservation || old.start_at <= current.toISOString()) continue;
        const slot = next.find(item => item.start_at === old.start_at && item.end_at === old.end_at);
        if (!slot) fail('XPG_SLOT_TAKEN', '日历中已有新预约，请刷新后保留已预约时段');
        slot.reservation = old.reservation;
      }
      const record = { availability_id: id, counselor_id: principal.subject, week_start, slots: next, updated_at: current.toISOString() };
      await tx.put(C.availability, id, record);
      return { ...record, slots };
    });
  }

  async function availability(principal, { counselor_id, week_start, assessment_id }) {
    if (!counselor_id || !week_start) fail('XPG_BAD_PARAM', '缺少咨询师或周起始日', 400);
    if (principal.role === 'visitor') {
      const intake = await requireAdmission(source, assessment_id, principal.subject);
      if (intake.match_request_cid !== counselor_id || !['pending','visitor_confirmed','approved','contacted'].includes(intake.match_request_status)) deny('无权查看该咨询师日程');
    } else if (principal.role !== 'counselor' && principal.role !== 'admin') deny();
    if (principal.role === 'counselor' && principal.subject !== counselor_id) deny('只能查看自己的日历');
    const record = await source.get(C.availability, documentKey('availability', counselor_id, week_start));
    const current = now().toISOString();
    return {
      counselor_id,
      week_start,
      slots: (record?.slots || []).filter(slot => slot.start_at > current)
        .map(({ start_at, end_at, reservation }) => ({ start_at, end_at, state: reservation ? 'booked' : 'available' }))
    };
  }

  async function request(principal, input) {
    if (principal.role !== 'visitor') deny('请以来访者身份预约');
    const current = now();
    const start_at = iso(input.start_at, 'start_at');
    const counselor_id = String(input.counselor_id || '');
    const assessment_id = String(input.assessment_id || '');
    if (!counselor_id || !assessment_id) fail('XPG_BAD_PARAM', '缺少预约信息', 400);
    if (await isCounselorBlocked(counselor_id)) fail('XPG_COUNSELOR_FEEDBACK_BLOCKED', '该咨询师正在补齐历史反馈，暂不提供新的匹配', 409);
    const appointment_id = randomUUID(); // A rebooked slot must not accept stale confirmation links.
    const result = await source.transaction(async tx => {
      if (Date.parse(start_at) <= now().getTime()) fail('XPG_APPOINTMENT_EXPIRED', '时段已过期，请重新选择');
      const intake = await requireAdmission(tx, assessment_id, principal.subject);
      if (intake.match_request_cid !== counselor_id || !intake.current_request_id) deny('当前匹配申请不可预约');
      const prior = intake.appointment_id && await tx.get(C.appointments, intake.appointment_id);
      if (prior && ACTIVE.has(stateOf(prior, current))) fail('XPG_SLOT_TAKEN', '已有预约，请先处理原预约');
      const request = await tx.get(C.requests, intake.current_request_id);
      if (!request || request.assessment_id !== assessment_id || request.counselor_id !== counselor_id ||
          request.visitor_id !== principal.subject) deny('匹配申请已变化');
      if (intake.match_id) {
        const cycle = await tx.get(C.matches, intake.match_id);
        if (cycle?.status !== 'active' || cycle.counselor_id !== counselor_id || cycle.visitor_id !== principal.subject ||
            !['approved', 'contacted'].includes(intake.match_request_status)) deny('当前咨询周期不可预约');
      } else if (request.status !== 'pending' || !['pending', 'visitor_confirmed'].includes(intake.match_request_status)) {
        deny('申请已失效，请重新匹配');
      }
      const counselor = await tx.get('counselors', counselor_id);
      if (!counselor || counselor.is_demo || counselor.is_active !== true || counselor.review_status !== 'approved') {
        fail('XPG_COUNSELOR_UNAVAILABLE', '咨询师暂不可预约');
      }
      const availabilityId = documentKey('availability', counselor_id, weekOf(start_at));
      const calendar = await tx.get(C.availability, availabilityId);
      const slot = calendar?.slots?.find(item => item.start_at === start_at);
      if (!slot) fail('XPG_SLOT_UNAVAILABLE', '该时段不可预约');
      if (slot.reservation) fail('XPG_SLOT_TAKEN', '该时段刚刚被预约，请选择其他时间');
      slot.reservation = appointment_id;
      await tx.put(C.availability, availabilityId, calendar);
      const stamp = current.toISOString();
      const appointment = { appointment_id, assessment_id, visitor_id: principal.subject, counselor_id,
        request_id: request.request_id, start_at, end_at: slot.end_at, match_id: intake.match_id || null,
        status: 'awaiting_counselor_confirmation', visitor_confirmed_at: stamp, counselor_confirmed_at: null,
        visitor_feedback: null, counselor_feedback: null, created_at: stamp, updated_at: stamp };
      await tx.put(C.appointments, appointment_id, appointment);
      await tx.put('assessments', assessment_id, { ...intake, appointment_id, appointment_start_at: start_at,
        appointment_end_at: slot.end_at, updated_at: stamp,
        match_request_status: intake.match_id ? intake.match_request_status : 'visitor_confirmed' });
      return appointment;
    });
    return visible(result, principal, current);
  }

  async function confirm(principal, appointmentId) {
    if (principal.role !== 'counselor') deny('仅咨询师可确认预约');
    return source.transaction(async tx => {
      const current = now();
      const row = await tx.get(C.appointments, appointmentId);
      if (!row || row.counselor_id !== principal.subject) deny('无权确认该预约');
      if (row.status !== 'awaiting_counselor_confirmation') fail('XPG_APPOINTMENT_STATE', '预约状态已变化，请刷新');
      if (Date.parse(row.start_at) <= current.getTime()) fail('XPG_APPOINTMENT_EXPIRED', '预约已过期');
      const intake = await requireAdmission(tx, row.assessment_id, row.visitor_id);
      if (intake.appointment_id !== appointmentId || intake.match_request_cid !== principal.subject ||
          intake.current_request_id !== row.request_id || intake.match_id !== row.match_id)
        fail('XPG_APPOINTMENT_STATE', '匹配申请已变化，请刷新');
      const stamp = current.toISOString();
      let matchId = intake.match_id;
      if (matchId) {
        const cycle = await tx.get(C.matches, matchId);
        if (cycle?.status !== 'active' || cycle.counselor_id !== principal.subject || cycle.visitor_id !== row.visitor_id)
          fail('XPG_APPOINTMENT_STATE', '咨询周期已变化');
      } else {
        if (intake.match_request_status !== 'visitor_confirmed') fail('XPG_APPOINTMENT_STATE', '申请状态已变化');
        const approved = await approveMatchIn(tx, intake, principal, { match_request_status: 'approved',
          match_request_reviewed_at: stamp, match_request_reviewed_by: principal.subject });
        matchId = approved.match_id;
      }
      const next = { ...row, status: 'confirmed', counselor_confirmed_at: stamp, match_id: matchId, updated_at: stamp };
      await tx.put(C.appointments, appointmentId, next);
      return visible(next, principal, current);
    });
  }

  async function release(tx, row, by, current) {
    const id = documentKey('availability', row.counselor_id, weekOf(row.start_at));
    const calendar = await tx.get(C.availability, id);
    const slot = calendar?.slots?.find(s => s.reservation === row.appointment_id);
    if (slot) {
      delete slot.reservation;
      await tx.put(C.availability, id, calendar);
    }
    const stamp = current.toISOString();
    const next = { ...row, status: 'cancelled', cancellation: { by, at: stamp }, updated_at: stamp };
    await tx.put(C.appointments, row.appointment_id, next);
    return next;
  }

  async function releasePending(tx, intake) {
    if (!intake.appointment_id) return;
    const row = await tx.get(C.appointments, intake.appointment_id);
    if (row?.status === 'awaiting_counselor_confirmation' && row.assessment_id === intake.id)
      await release(tx, row, 'counselor', now());
    clearReference(intake);
  }

  async function cancel(principal, appointmentId) {
    return source.transaction(async tx => {
      const current = now();
      const row = await tx.get(C.appointments, appointmentId);
      if (!row || (principal.role !== 'admin' && (!['visitor','counselor'].includes(principal.role) ||
          principal.subject !== row[principal.role + '_id']))) deny('无权取消该预约');
      if (!ACTIVE.has(row.status) || Date.parse(row.start_at) <= current.getTime()) fail('XPG_APPOINTMENT_CANNOT_CANCEL', '预约开始后不能取消');
      const intake = await tx.get('assessments', row.assessment_id);
      if (intake?.appointment_id === appointmentId) {
        clearReference(intake);
        await tx.put('assessments', row.assessment_id, { ...intake, updated_at: current.toISOString() });
      }
      return visible(await release(tx, row, principal.role, current), principal, current);
    });
  }

  async function feedback(principal, appointmentId, input) {
    if (!['visitor', 'counselor'].includes(principal.role)) deny('只有来访者或咨询师可提交反馈');
    const current = now();
    const amount = Number(input.amount);
    if (!['number','string'].includes(typeof input.amount) || !/^\d+(\.\d{1,2})?$/.test(String(input.amount)) || amount > 1000000) fail('XPG_BAD_AMOUNT', '已付金额不正确', 400);
    const text = typeof input.feedback === 'string' ? input.feedback.trim().slice(0, 2000) : '';
    return source.transaction(async (tx) => {
      const row = await tx.get(C.appointments, appointmentId);
      if (!row || principal.subject !== row[`${principal.role}_id`]) deny('无权提交该预约反馈');
      if (new Date(row.end_at).getTime() > current.getTime()) fail('XPG_APPOINTMENT_NOT_FINISHED', '咨询结束后才能反馈', 409);
      if (!ACTIVE.has(row.status) || row.status === 'awaiting_counselor_confirmation') fail('XPG_APPOINTMENT_STATE', '该预约不需要反馈', 409);
      const submission = { amount, feedback: text, submitted_at: current.toISOString() };
      const next = { ...row, [`${principal.role}_feedback`]: submission, updated_at: current.toISOString() };
      next.status = stateOf(next, current);
      await tx.put(C.appointments, appointmentId, next);
      return visible(next, principal, current);
    });
  }

  async function override(principal, appointmentId, input) {
    if (principal.role !== 'admin') deny('仅管理员可纠正预约状态');
    const status = input.status;
    if (!['confirmed', 'feedback_pending', 'completed', 'cancelled'].includes(status) || typeof input.reason !== 'string' || !input.reason.trim()) {
      fail('XPG_BAD_PARAM', '需要填写合法状态和纠正原因', 400);
    }
    const current = now();
    return source.transaction(async (tx) => {
      const row = await tx.get(C.appointments, appointmentId);
      if (!row) fail('XPG_NOT_FOUND', '预约不存在', 404);
      if (row.status === 'cancelled' && status !== 'cancelled') fail('XPG_APPOINTMENT_STATE', '时段已释放，请重新预约');
      if (row.status === 'awaiting_counselor_confirmation' && status !== 'cancelled') fail('XPG_APPOINTMENT_STATE', '请由咨询师本人确认预约');
      let next = row;
      if (status === 'cancelled' && row.status !== 'cancelled') {
        const intake = await tx.get('assessments', row.assessment_id);
        if (intake?.appointment_id === appointmentId) {
          clearReference(intake);
          await tx.put('assessments', row.assessment_id, { ...intake, updated_at: current.toISOString() });
        }
        next = await release(tx, row, principal.role, current);
      }
      next = { ...next, status, override: { status, reason: input.reason.trim().slice(0, 500), by: principal.subject, at: current.toISOString() }, updated_at: current.toISOString() };
      await tx.put(C.appointments, appointmentId, next);
      return visible(next, principal, current);
    });
  }

  async function list(principal, { assessment_id } = {}) {
    const filter = principal.role === 'visitor' ? { visitor_id: principal.subject } : principal.role === 'counselor' ? { counselor_id: principal.subject } : {};
    const rows = await scan(C.appointments, filter);
    return rows.filter((row) => !assessment_id || row.assessment_id === assessment_id)
      .sort((a, b) => a.start_at.localeCompare(b.start_at)).map((row) => visible(row, principal, now()));
  }

  return { releasePending, clearReference, setAvailability, availability, request, confirm, cancel, feedback, override, list, overdueFeedbackCount, isCounselorBlocked };
}

module.exports = { createAppointments, stateOf };
