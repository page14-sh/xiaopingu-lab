const { randomUUID } = require('node:crypto');
const { AssessmentError, requireId, documentKey, COLLECTIONS } = require('../assessment/model');
const { requirePrincipal, deny, authorizeMatch } = require('../assessment/authorization');

// 第一阶段「最小过程信号」：匹配反馈。
// 独立于四评事件流。来访侧 3 题、咨询师侧 3 题，第一次匹配后各填一次。
// 权限：
//  - 来访：写来访侧 + 读自己个案（自己那一条）
//  - 咨询师：写咨询师侧 + 读自己个案来访侧（仅汇总，不逐字）
//  - admin：读两侧完整原始答案（咨询师侧不脱敏，便于后续沟通）
const VISITOR_QUESTIONS = ['match_fit', 'will_continue', 'note'];
const COUNSELOR_QUESTIONS = ['demand_fit', 'willing_accept', 'note'];

function createMatchFeedback({ db, source, assessment }) {
  const collection = COLLECTIONS.matchFeedback;
  const rematchCollection = COLLECTIONS.matchRematches;

  // 重新匹配协商（第一阶段）：任一方表达不匹配后，双方可发起/拒绝重新匹配。
  // 每侧一票，记录 request（希望重新匹配）或 decline（拒绝重新匹配）。
  // 双方都 request 即达成一致，来访可重新选择咨询师发起申请。
  // 不自动关闭周期：最终重新匹配由来访通过既有申请-审批流程完成。
  const REMATCH_ACTIONS = ['request', 'decline'];

  function rematchSide(principal) {
    return principal.role === 'visitor' ? 'visitor' : principal.role === 'counselor' ? 'counselor' : null;
  }

  async function getRematch(matchId) {
    const row = await source.get(rematchCollection, matchId);
    return row || null;
  }

  function rematchView(row, principal) {
    if (!row) return { requested: false, declined: false, both_requested: false };
    const otherSide = principal.role === 'visitor' ? 'counselor' : principal.role === 'counselor' ? 'visitor' : null;
    const me = row[principal.role] || null;
    const other = otherSide ? row[otherSide] : null;
    return {
      my_action: me?.action || null,
      my_at: me?.at || null,
      other_action: other?.action || null,
      other_at: other?.at || null,
      both_requested: !!(row.visitor?.action === 'request' && row.counselor?.action === 'request'),
      visitor_requested: row.visitor?.action === 'request',
      counselor_requested: row.counselor?.action === 'request',
      visitor_declined: row.visitor?.action === 'decline',
      counselor_declined: row.counselor?.action === 'decline'
    };
  }

  async function rematch(principal, body) {
    requirePrincipal(principal);
    const side = rematchSide(principal);
    if (!side) deny('仅来访者或咨询师可发起重新匹配');
    const matchId = requireId(body.match_id, 'match_id');
    const action = body.action;
    if (!REMATCH_ACTIONS.includes(action)) {
      throw new AssessmentError('XG_BAD_PARAM', '重新匹配动作不合法', 400);
    }
    const note = typeof body.note === 'string' ? body.note.slice(0, 500) : '';
    const match = await assessment.getMatch(matchId);
    authorizeMatch(principal, match);
    // 仅在不匹配信号出现后开放重新匹配协商，避免正常周期被误操作。
    const { visitor, counselor } = await getByMatch(matchId);
    if (!mismatchSignal('visitor', visitor) && !mismatchSignal('counselor', counselor)) {
      throw new AssessmentError('XG_NO_MISMATCH', '当前匹配双方均未表达不匹配，无需重新匹配', 409);
    }
    return source.transaction(async (tx) => {
      const existing = await tx.get(rematchCollection, matchId) || {};
      const next = {
        ...existing,
        match_id: matchId,
        [side]: { action, at: new Date().toISOString(), note, by: principal.subject }
      };
      await tx.put(rematchCollection, matchId, next);
      return rematchView(next, principal);
    });
  }

  async function scan(filter, max = 2000) {
    const rows = [];
    let after;
    for (;;) {
      const query = { ...filter, ...(after ? { _id: db.command.gt(after) } : {}) };
      let q = db.collection(collection).where(query).orderBy('_id', 'asc').limit(100);
      const r = await q.get();
      if (r.code || !Array.isArray(r.data)) throw new AssessmentError('XG_STORAGE_ERROR', '读取暂不可用', 503);
      rows.push(...r.data);
      if (rows.length > max) throw new AssessmentError('XG_QUERY_LIMIT', '结果较多，请缩小查询范围', 503);
      if (r.data.length < 100) return rows;
      after = r.data.at(-1)._id;
    }
  }

  // 汇总来访侧：把自由文本归一为「有/无」计数，不外泄原文。
  function summarizeSide(row) {
    if (!row) return null;
    return {
      side: row.side,
      match_fit: row.match_fit ?? null,
      will_continue: row.will_continue ?? null,
      has_note: typeof row.note === 'string' && row.note.trim().length > 0,
      submitted_at: row.submitted_at ?? null
    };
  }

  // 结论级「不匹配」信号：任一方认为对不上 / 不愿继续 / 不愿接案，即为需要协商重新匹配的信号。
  // 该信号只对结论级开放（来访见咨询师是否愿意接案、咨询师见来访是否愿继续），不泄露原文。
  function mismatchSignal(side, row) {
    if (!row) return null;
    if (side === 'visitor') {
      return row.match_fit === 'mismatch' || row.will_continue === 'no';
    }
    return row.demand_fit === 'mismatch' || row.willing_accept === 'no';
  }

  async function getByMatch(matchId) {
    const rows = await scan({ match_id: matchId }, 10);
    const visitor = rows.find((r) => r.side === 'visitor') || null;
    const counselor = rows.find((r) => r.side === 'counselor') || null;
    return { visitor, counselor };
  }

  async function submit(principal, body) {
    requirePrincipal(principal);
    const matchId = requireId(body.match_id, 'match_id');
    const side = principal.role === 'visitor' ? 'visitor' : principal.role === 'counselor' ? 'counselor' : null;
    if (!side) deny('仅来访者或咨询师可提交匹配反馈');

    const match = await assessment.getMatch(matchId);
    authorizeMatch(principal, match);

    const questions = side === 'visitor' ? VISITOR_QUESTIONS : COUNSELOR_QUESTIONS;
    const choice = side === 'visitor' ? body.match_fit : body.demand_fit;
    const cont = side === 'visitor' ? body.will_continue : body.willing_accept;

    if (choice === undefined || !['fit', 'partial', 'mismatch'].includes(choice)) {
      throw new AssessmentError('XG_BAD_PARAM', '请选择匹配程度', 400);
    }
    if (cont === undefined || !['yes', 'unsure', 'no'].includes(cont)) {
      throw new AssessmentError('XG_BAD_PARAM', '请选择是否继续/接案', 400);
    }
    const note = typeof body.note === 'string' ? body.note.slice(0, 500) : '';

    // 每侧仅允许提交一次（第一次匹配后的最小信号，不频繁填）。
    const docId = documentKey(matchId, side);
    return source.transaction(async (tx) => {
      const existing = await tx.get(collection, docId);
      if (existing) throw new AssessmentError('XG_ALREADY_EXISTS', '该侧匹配反馈已提交，无需重复填写', 409);
      const row = {
        feedback_id: randomUUID(),
        match_id: matchId,
        side,
        submitted_by: principal.subject,
        submitted_at: new Date().toISOString(),
        ...(side === 'visitor'
          ? { match_fit: choice, will_continue: cont, note }
          : { demand_fit: choice, willing_accept: cont, note })
      };
      await tx.put(collection, docId, row);
      return row;
    });
  }

  async function read(principal, matchId) {
    requirePrincipal(principal);
    const match = await assessment.getMatch(requireId(matchId, 'match_id'));
    authorizeMatch(principal, match);
    const { visitor, counselor } = await getByMatch(matchId);
    const rematchState = await getRematch(matchId);
    // 双方结论级信号：用于告知彼此「对方认为不匹配/不愿继续」，触发可重新匹配的协商。
    const otherMismatch = principal.role === 'visitor'
      ? mismatchSignal('counselor', counselor)
      : principal.role === 'counselor'
        ? mismatchSignal('visitor', visitor)
        : null;
    const mismatch = principal.role === 'visitor'
      ? mismatchSignal('visitor', visitor)
      : principal.role === 'counselor'
        ? mismatchSignal('counselor', counselor)
        : null;
    const rematch = rematchView(rematchState, principal);
    if (principal.role === 'visitor') {
      // 来访可见：自己的反馈 + 咨询师结论级接案意愿（不脱敏结论，便于协商重新匹配）。
      return {
        visitor: visitor ? { match_fit: visitor.match_fit, will_continue: visitor.will_continue, note: visitor.note, submitted_at: visitor.submitted_at } : null,
        counselor_conclusion: counselor ? { demand_fit: counselor.demand_fit, willing_accept: counselor.willing_accept } : null,
        mismatch: !!mismatch,
        other_mismatch: !!otherMismatch,
        rematch
      };
    }
    if (principal.role === 'counselor') {
      // 咨询师只见自己个案的来访侧汇总，不见原始答案；咨询师侧反馈仅内部，不回看。
      return {
        visitor_summary: summarizeSide(visitor),
        counselor_submitted: !!counselor,
        mismatch: !!mismatch,
        other_mismatch: !!otherMismatch,
        rematch
      };
    }
    if (principal.role === 'admin') {
      return {
        visitor, counselor,
        visitor_mismatch: mismatchSignal('visitor', visitor),
        counselor_mismatch: mismatchSignal('counselor', counselor),
        rematch: rematchState
      };
    }
    deny();
  }

  async function summary(principal) {
    requirePrincipal(principal);
    if (principal.role !== 'admin') deny();
    const rows = await scan({}, 2000);
    const byMatch = new Map();
    for (const r of rows) {
      if (!byMatch.has(r.match_id)) byMatch.set(r.match_id, {});
      byMatch.get(r.match_id)[r.side] = r;
    }
    const list = [];
    for (const [matchId, pair] of byMatch) {
      let match = null;
      try { match = await assessment.getMatch(matchId); } catch { /* 匹配可能已清理，保留反馈 */ }
      list.push({
        match_id: matchId,
        visitor_id: match?.visitor_id || pair.visitor?.submitted_by || null,
        counselor_id: match?.counselor_id || null,
        visitor: pair.visitor || null,
        counselor: pair.counselor || null,
        visitor_mismatch: mismatchSignal('visitor', pair.visitor || null),
        counselor_mismatch: mismatchSignal('counselor', pair.counselor || null)
      });
    }
    // 来访侧归类统计（测试阶段看匹配准确率用）
    const visitorStats = { fit: 0, partial: 0, mismatch: 0, will_continue_yes: 0, will_continue_unsure: 0, will_continue_no: 0, total: 0 };
    for (const r of rows.filter((x) => x.side === 'visitor')) {
      visitorStats.total += 1;
      if (r.match_fit === 'fit') visitorStats.fit += 1;
      else if (r.match_fit === 'partial') visitorStats.partial += 1;
      else if (r.match_fit === 'mismatch') visitorStats.mismatch += 1;
      if (r.will_continue === 'yes') visitorStats.will_continue_yes += 1;
      else if (r.will_continue === 'unsure') visitorStats.will_continue_unsure += 1;
      else if (r.will_continue === 'no') visitorStats.will_continue_no += 1;
    }
    const counselorStats = { fit: 0, partial: 0, mismatch: 0, accept_yes: 0, accept_unsure: 0, accept_no: 0, total: 0 };
    for (const r of rows.filter((x) => x.side === 'counselor')) {
      counselorStats.total += 1;
      if (r.demand_fit === 'fit') counselorStats.fit += 1;
      else if (r.demand_fit === 'partial') counselorStats.partial += 1;
      else if (r.demand_fit === 'mismatch') counselorStats.mismatch += 1;
      if (r.willing_accept === 'yes') counselorStats.accept_yes += 1;
      else if (r.willing_accept === 'unsure') counselorStats.accept_unsure += 1;
      else if (r.willing_accept === 'no') counselorStats.accept_no += 1;
    }
    return { visitor_stats: visitorStats, counselor_stats: counselorStats,
      mismatch_count: list.filter((x) => x.visitor_mismatch || x.counselor_mismatch).length,
      items: list };
  }

  return { submit, read, summary, getByMatch, rematch, getRematch };
}

module.exports = { createMatchFeedback };
