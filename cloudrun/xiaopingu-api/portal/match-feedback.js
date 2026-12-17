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
    if (principal.role === 'visitor') {
      return { visitor: visitor ? { match_fit: visitor.match_fit, will_continue: visitor.will_continue, note: visitor.note, submitted_at: visitor.submitted_at } : null };
    }
    if (principal.role === 'counselor') {
      // 咨询师只见自己个案的来访侧汇总，不见原始答案；咨询师侧反馈仅内部，不回看。
      return { visitor_summary: summarizeSide(visitor), counselor_submitted: !!counselor };
    }
    if (principal.role === 'admin') {
      return { visitor, counselor };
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
        counselor: pair.counselor || null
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
    return { visitor_stats: visitorStats, counselor_stats: counselorStats, items: list };
  }

  return { submit, read, summary, getByMatch };
}

module.exports = { createMatchFeedback };
