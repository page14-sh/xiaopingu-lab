// REST compatibility for existing intake/profile pages. All data uses the injected v2 namespace.
const crypto=require('node:crypto');
const { generateUniqueLoginCode } = require('./login-code');
function createLegacyRest({db,hooks,photos}) {
const _=db.command;
const TABLES=['counselors','assessments','sessions','pcoms_ratings','visitor_users'];
const DEMO_COUNSELOR_CODES={counselor:'00000000-0000-4000-8000-000000000001',counselor2:'00000000-0000-4000-8000-000000000002'};
function uuid() { return crypto.randomUUID(); }
function realCounselor(c) { return c && !c.is_demo && !Object.values(DEMO_COUNSELOR_CODES).includes(c.id); }
function activeCounselor(caller) { return caller.role === 'counselor' && caller.counselor?.is_active === true && caller.counselor?.review_status === 'approved'; }
function exactCapability(filters) { const value=filters.view_token || filters.id || ''; return /^eq\./.test(value) && isUuid(value.slice(3)) ? value.slice(3) : null; }

function isUuid(s) {
  return typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
function nowIso() { return new Date().toISOString(); }

// ---------- 短编号（来访者好记好输的评估号别名，如 K7M2-9X4T） ----------
// 字母表去掉易混淆字符 0/O/1/I/L/U，32 字符 × 8 位 ≈ 1.1 万亿组合
const SHORT_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'; // 30 字符
function genShortCode() {
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += SHORT_ALPHABET[bytes[i] % SHORT_ALPHABET.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}
function normalizeShortCode(s) {
  // 用户输入容错：去空格/横线、转大写、O→0 之类不做（字母表不含）
  return String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}
async function uniqueShortCode() {
  for (let i = 0; i < 12; i++) {
    const c = genShortCode();
    if (!(await findOne('assessments', { short_id: c }))) return c;
  }
  throw new Error('short code collision');
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'authorization,apikey,content-type,prefer,x-assessment-token',
    'Content-Type': 'application/json'
  });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  if (req.__bodyRaw !== undefined) {
    return new Promise((resolve, reject) => {
      if (!req.__bodyRaw) return resolve({});
      try { resolve(JSON.parse(req.__bodyRaw)); } catch (e) { reject(e); }
    });
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// ---------------- 数据访问 ----------------
async function findMany(coll, where, opts = {}) {
  const rows=[];let after;const max=opts.limit?Math.min(opts.limit,1000):2000;
  for(;;){let q=db.collection(coll).where({...where,...(after?{_id:_.gt(after)}:{})}).orderBy('_id','asc').limit(100);const r=await q.get();if(r.code||!Array.isArray(r.data))throw new Error('Legacy compatibility read failed');rows.push(...r.data);if(r.data.length<100||rows.length>=max){if(rows.length>=2000&&!opts.limit)throw new Error('Legacy query requires pagination');return rows.slice(0,max);}after=r.data.at(-1)._id;}
}
async function findOne(coll, where) {
  const rows = await findMany(coll, where, { limit: 1 });
  return rows[0] || null;
}
async function insertOne(coll, doc) {
  await db.collection(coll).add(doc);
  return doc;
}
async function updateWhere(coll, where, patch) {
  await db.collection(coll).where(where).update(patch);
}

// ---------------- 身份 ----------------
// ---------------- 字段策略 ----------------
// counselors 匿名读剥离（与旧线上一致，另加执照号）
const COUNSELOR_SENSITIVE = ['edit_token', 'login_code', 'contact_wechat', 'contact_phone', 'contact_email', 'license_number', 'public_welfare_fee', 'photo_license', 'photo_diploma', 'photo_ethics', 'wx_openid', 'wx_bind_token', 'review_note', 'reviewed_by', 'reviewed_at', 'has_violation', 'violation_detail', 'has_incident', 'incident_detail', 'needs_deep_review', 'approach_evidence'];
function stripCounselor(row) {
  if (!row) return row;
  const out = { ...row };
  COUNSELOR_SENSITIVE.forEach((k) => delete out[k]);
  return out;
}
// 未完成双向确认前，目录只提供匹配所需的履历与资历，不提供可识别资料或联系方式。
function counselorPreview(row) {
  const source = stripCounselor(row);
  return {
    id: source.id, city: source.city || null, credential_level: source.credential_level || null,
    years_experience: source.years_experience || null, education: source.education || null,
    training_background: source.training_background || null, certifications: source.certifications || [],
    approaches: source.approaches || [], approaches_verified: source.approaches_verified || [], specialties: source.specialties || [],
    session_formats: source.session_formats || [], session_duration: source.session_duration || null,
    fee_min: source.fee_min ?? null, bio_short: source.bio_short || null
  };
}
function visitorPreview(row) {
  const age = Number(row.visitor_age);
  const age_range = Number.isFinite(age) ? (age < 18 ? '18 岁以下' : age < 30 ? '18–29 岁' : age < 45 ? '30–44 岁' : age < 60 ? '45–59 岁' : '60 岁及以上') : (row.visitor_age_range || '未提供');
  // 轻预览：咨询师在匹配前可读的「接案判断所需」字段。
  // 保护壁垒原则：只下发「事实与安全信息」，绝不下发可反推匹配算法的输入。
  //   ✅ 给：自填主诉/职业/既往史/持续时间/特殊情况 + 议题(事实) + 程度(承接) + 危机(安全红线) + 脱敏人口学
  //   ❌ 挡：cnip_*（来访风格偏好，C-NIP 18 分输入）、recommended_approaches（推荐取向，14 分中间产物）、
  //          comm_style/gender_pref/age_pref/orientation_pref（偏好计分）、budget/preferred_formats（计分输入）、
  //          total_score/score_*（评分细节）、visitor_age 精确值（只给年龄段）
  return { id: row.id, match_request_status: row.match_request_status || 'pending', description: row.description || '',
    visitor_age_range: age_range, visitor_gender: row.visitor_gender || '未提供', visitor_city: row.visitor_city || '未提供',
    visitor_occupation: row.visitor_occupation || '', prev_counseling: row.prev_counseling || '',
    duration: row.duration || '', specials: row.specials || [],
    issues: row.issues || [], severity: row.severity || '', crisis_level: row.crisis_level || '',
    appointment_id: row.appointment_id || null, appointment_start_at: row.appointment_start_at || null,
    appointment_end_at: row.appointment_end_at || null, created_at: row.created_at || null };
}
function profileOnly(row) {
  const out = { ...row };
  for (const key of ['edit_token', 'login_code', 'wx_openid', 'wx_bind_token', 'reviewed_by']) delete out[key];
  // 门户视角只暴露流派认证状态，不下发受训证明文件引用
  if (Array.isArray(out.approach_evidence)) {
    out.approach_evidence = out.approach_evidence
      .filter(e => e && typeof e === 'object')
      .map(e => ({ approach: e.approach, status: e.status }));
  }
  return out;
}
// 流派标签认证：仅「已通过认证」的流派进入匹配用的 approaches_verified；
// 演示合成数据豁免（is_demo），存量演示/种子数据豁免（approach_evidence_exempt 且从未提交过任何证明），
// 真实咨询师须逐流派上传受训证明并经审核。豁免行一旦开始提交证明，即按认证制逐流派计算，豁免不再兜底。
const APPROACH_EVIDENCE_STATUSES = ['pending', 'verified', 'rejected'];
function verifiedApproaches(row) {
  const declared = Array.isArray(row?.approaches) ? row.approaches.filter(a => typeof a === 'string' && a.trim()) : [];
  if (row?.is_demo === true) return declared;
  const evidence = Array.isArray(row?.approach_evidence) ? row.approach_evidence : [];
  if (evidence.length === 0 && row?.approach_evidence_exempt === true) return declared;
  const ok = new Set(evidence
    .filter(e => e && e.status === 'verified' && typeof e.approach === 'string').map(e => e.approach));
  return declared.filter(a => ok.has(a));
}
// 流派受训证据清洗：本人提交一律 pending（已验证条目无新证据时原样保留，重新上传须再审）；
// 管理员可裁定 verified/rejected 并留痕；未声明流派的旧证据一律裁剪。
function buildApproachEvidence(incoming, previous, finalApproaches, isAdmin, reviewerId, now) {
  const prevList = (Array.isArray(previous) ? previous : []).filter(e => e && typeof e === 'object' && typeof e.approach === 'string');
  const prevByApproach = new Map(prevList.map(e => [e.approach.trim(), e]));
  const declared = (Array.isArray(finalApproaches) ? finalApproaches : []).filter(a => typeof a === 'string' && a.trim()).map(a => a.trim());
  const byApproach = new Map();
  for (const entry of Array.isArray(incoming) ? incoming : []) {
    if (!entry || typeof entry !== 'object' || typeof entry.approach !== 'string' || !entry.approach.trim()) return { error: '流派受训证明格式不正确' };
    const approach = entry.approach.trim();
    if (byApproach.has(approach)) return { error: '同一流派的受训证明重复提交：' + approach };
    byApproach.set(approach, entry);
  }
  const entries = [];
  for (const approach of declared) {
    const entry = byApproach.get(approach);
    const before = prevByApproach.get(approach);
    if (!entry) {
      if (before) entries.push({ approach, status: before.status === 'verified' ? 'verified' : 'pending', photo_ref: before.photo_ref ?? null, reviewed_by: before.reviewed_by ?? null, reviewed_at: before.reviewed_at ?? null, note: before.note ?? null });
      continue;
    }
    const freshUpload = typeof entry.photo === 'string' && entry.photo.length > 0;
    let status;
    if (isAdmin) {
      if (entry.status !== undefined && !APPROACH_EVIDENCE_STATUSES.includes(entry.status)) return { error: '流派审核状态不合法' };
      status = entry.status ?? before?.status ?? 'pending';
    } else {
      // 本人：重新上传一律回到 pending 重新审核；无新证据时原样保留既有状态
      status = freshUpload ? 'pending' : (before?.status ?? 'pending');
    }
    let reviewed_by = null, reviewed_at = null;
    if (isAdmin && (status === 'verified' || status === 'rejected') && status !== before?.status) {
      reviewed_by = reviewerId; reviewed_at = now;
    } else if (status === before?.status) {
      reviewed_by = before?.reviewed_by ?? null; reviewed_at = before?.reviewed_at ?? null;
    }
    const note = typeof entry.note === 'string' ? entry.note.slice(0, 500) : (before?.note ?? null);
    const item = { approach, status, photo_ref: typeof entry.photo_ref === 'string' ? entry.photo_ref : (before?.photo_ref ?? null), reviewed_by, reviewed_at, note };
    if (freshUpload) item.photo = entry.photo;
    entries.push(item);
  }
  return { entries };
}
// ---------- 来访者能力凭证：匹配成功后才可见该咨询师勾选公开的联系方式 ----------
// 来访者凭评估号（view_token）证明「我是谁、我和谁配对」；未匹配或审批中一律看不到。
const VISITOR_MATCHED_STATUSES = ['approved', 'contacted'];
async function visitorMatchedCounselorId(req, caller) {
  const capability = req && req.headers ? req.headers['x-assessment-token'] : '';
  if (!isUuid(capability || '')) return null;
  const row = await findOne('assessments', { view_token: capability });
  if (!row || row.migration_access === 'admin-review') return null;
  if (['wechat','account'].includes(row.migration_access) && !(caller.role === 'visitor' && caller.principal?.subject === row.visitor_user_id)) return null;
  if (!VISITOR_MATCHED_STATUSES.includes(row.match_request_status)) return null;
  return row.match_request_cid || null;
}
// 仅放行咨询师本人勾选「允许对外公布」且已填写的联系方式项
function publicCounselorContacts(row) {
  const out = {};
  if (row.contact_wechat_public === true && row.contact_wechat) out.contact_wechat = row.contact_wechat;
  if (row.contact_phone_public === true && row.contact_phone) out.contact_phone = row.contact_phone;
  if (row.contact_email_public === true && row.contact_email) out.contact_email = row.contact_email;
  return out;
}
// Legacy test/local runtime only. Production uses private storage via photos.save.
function sanitizeCounselorPhotos(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  v.forEach((s) => {
    if (typeof s === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,/.test(s) && s.length <= 260000) out.push(s);
  });
  return out.slice(0, 2);
}
// 本人档案编辑白名单；审核、启用状态与身份字段须管理员。
const COUNSELOR_PATCH_FIELDS = [
  'name', 'credential_level', 'years_experience', 'education', 'city',
  'approaches', 'service_settings', 'specialties', 'populations', 'severity_levels',
  'session_formats', 'session_duration', 'fee_min', 'fee_budget_level', 'available_slots',
  'bio_short', 'bio_full', 'training_background', 'supervision_hours', 'personal_therapy_hours',
  'ethics_training', 'certifications', 'orientation_friendly', 'client_gender_pref',
  'client_age_prefs', 'comm_styles', 'cnip_styles', 'cnip_emotion_focus', 'cnip_time',
  'cnip_stance', 'cnip_homework', 'cnip_relational', 'public_welfare', 'public_welfare_fee',
  'photo_daily', 'photo_license', 'photo_diploma', 'photo_ethics',
  // 资质与认证：咨询师可随时自行更新（平台复核后生效，审核状态不变、不影响现有匹配）
  'gender', 'supervisor_level', 'supervisor_cert', 'license_number', 'extra_credentials', 'extra_credentials_other',
  'certifications_other', 'approaches_other', 'specialties_other', 'populations_other',
  'personal_therapy_status', 'therapy_cert', 'gender_identity_friendly',
  'contact_wechat', 'contact_wechat_public', 'contact_phone', 'contact_phone_public',
  'contact_email', 'contact_email_public', 'has_violation', 'violation_detail', 'has_incident', 'incident_detail',
  'approach_evidence', 'updated_at'
];
function validSupervisorLevel(value) {
  return value == null || value === '' || value === '注册督导师' || value === '其他督导师';
}
// 兼容字段集合；下方按来访能力凭证、所属咨询师、管理员分别授权。
const ASSESSMENT_PATCH_FIELDS = [
  'match_request_name', 'match_request_contact', 'match_request_cid', 'match_request_status',
  'match_request_reviewed_at', 'match_request_reviewed_by', 'match_request_reviewed_note',
  'selected_counselor_id', 'selected_counselor_name', 'selected_at', 'updated_at'
];
const SESSION_FIELDS = ['assessment_id', 'counselor_id', 'visitor_name', 'session_number', 'session_date', 'notes', 'created_at'];
const PCOMS_FIELDS = ['session_id', 'type', 'item_individual', 'item_interpersonal', 'item_social', 'item_overall', 'clinical_change', 'notes', 'created_at'];

function pickAllowed(body, whitelist) {
  const out = {};
  Object.keys(body || {}).forEach((k) => { if (whitelist.includes(k)) out[k] = body[k]; });
  return out;
}

// ---------------- PostgREST 风格过滤 ----------------
function valueMatches(actual, expression) {
  const actualText = String(actual);
  const actualUuidText = actualText.replace(/-/g, '');
  if (expression.startsWith('eq.')) {
    const expected = expression.slice(3);
    return actualText === expected || actualUuidText === expected.replace(/-/g, '');
  }
  if (expression.startsWith('in.(') && expression.endsWith(')')) {
    const values = expression.slice(4, -1).split(',').map((s) => s.trim());
    return values.some((v) => actualText === v || actualUuidText === v.replace(/-/g, ''));
  }
  if (expression.startsWith('is.')) {
    const v = expression.slice(3);
    if (v === 'null') return actual === null || actual === undefined;
    if (v === 'true') return actual === true;
    if (v === 'false') return actual === false;
    return false;
  }
  return false; // 收口：不认识的操作符一律不匹配
}

function parseFilters(params) {
  const filters = {};
  params.forEach((value, key) => {
    if (['select', 'order', 'limit', 'on_conflict', 'apikey'].includes(key)) return;
    filters[key] = value;
  });
  return filters;
}

function applyFilters(rows, filters) {
  let out = rows.slice();
  Object.entries(filters).forEach(([key, expr]) => {
    out = out.filter((row) => valueMatches(row[key], expr));
  });
  return out;
}

function applyOrderLimit(rows, params) {
  const order = params.get('order');
  if (order) {
    const [field, direction] = order.split('.');
    out_sort(direction !== 'desc');
    function out_sort(asc) {
      rows.sort((a, b) => {
        const av = a[field], bv = b[field];
        if (av === bv) return 0;
        if (av === undefined || av === null) return 1;
        if (bv === undefined || bv === null) return -1;
        if (typeof av === 'number' && typeof bv === 'number') return asc ? av - bv : bv - av;
        return asc ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
      });
    }
  }
  const limit = Number(params.get('limit'));
  if (limit > 0) rows = rows.slice(0, limit);
  return rows;
}

// ---------------- REST 核心 ----------------
async function handleRest(req, res, table, params, caller) {
  if (!TABLES.includes(table)) return sendJson(res, 404, { message: 'Unknown table: ' + table });
  const filters = parseFilters(params);
  const filterKeys = Object.keys(filters);
  const isAdmin = caller.role === 'admin';

  // ---------- GET ----------
  if (req.method === 'GET') {
    let rows;
    let visitorMatchedCid = null;
    if (isAdmin) {
      rows = await findMany(table, {});
    } else if (caller.role === 'counselor') {
      // 咨询师令牌：可看对口申请与自己档案
      if (table === 'counselors') {
        rows = await findMany(table, {});
        rows = rows.filter((r) => r.id === caller.counselorId || (r.is_active !== false && r.review_status === 'approved'));
      } else if (table === 'assessments') {
        if (!activeCounselor(caller)) return sendJson(res,403,{message:'咨询师尚未通过审核或已停用'});
        if (filters.match_request_cid && filters.match_request_cid !== 'eq.' + caller.counselorId) {
          return sendJson(res, 403, { message: 'Forbidden: 只能查看自己的匹配申请' });
        }
        rows = (await findMany(table, {})).filter(r => r.migration_access !== 'admin-review' && (r.match_request_cid === caller.counselorId || r.selected_counselor_id === caller.counselorId));
      } else if (['sessions','pcoms_ratings'].includes(table) && activeCounselor(caller)) {
        const own=(await findMany('assessments',{})).filter(r=>r.match_request_cid===caller.counselorId||r.selected_counselor_id===caller.counselorId).map(r=>r.id);
        const sessions=(await findMany('sessions',{})).filter(r=>own.includes(r.assessment_id));
        rows=table==='sessions'?sessions:(await findMany('pcoms_ratings',{})).filter(r=>sessions.some(x=>x.id===r.session_id));
      } else {
        return sendJson(res, 403, { message: 'Forbidden' });
      }
    } else {
      // 匿名：能力键受限读
      if (table === 'counselors') {
        visitorMatchedCid = await visitorMatchedCounselorId(req, caller);
        rows = await findMany(table, {});
        rows = rows.filter(r=>r.is_active===true && r.review_status==='approved' && !r.is_demo);
      } else if (table === 'assessments') {
        const cap=exactCapability(filters);
        if(!cap)return sendJson(res,403,{message:'须使用完整评估凭证，咨询师编号不是来访者凭证'});
        rows=(await findMany(table,{})).filter(r=>r.view_token===cap && (!['wechat','account'].includes(r.migration_access) ||
          (caller.role==='visitor' && caller.principal?.subject===r.visitor_user_id)));
      } else {
        return sendJson(res, 403, { message: 'Forbidden' });
      }
    }
    let out = applyOrderLimit(applyFilters(rows, filters), params);
    if (table === 'counselors') {
      // 匹配用的「已认证流派」集合：任何身份可见，证明原文仍按敏感字段剥离
      out = out.map((r) => ({ ...r, approaches_verified: verifiedApproaches(r) }));
    }
    if (table === 'counselors' && !isAdmin) {
      // 咨询师令牌看自己完整档案；其余（含匿名）一律剥离敏感字段
      out = out.map((r) => {
        if (caller.role === 'counselor' && r.id === caller.counselorId) return r;
        const matched = visitorMatchedCid && r.id === visitorMatchedCid;
        const stripped = matched ? stripCounselor(r) : counselorPreview(r);
        // 匹配成功的来访者：只补回该咨询师勾选公开的联系方式，未勾选项绝不返回
        if (matched) Object.assign(stripped, publicCounselorContacts(r));
        return stripped;
      });
    }
    if (table === 'assessments' && caller.role === 'counselor') {
      out = out.map((row) => ['approved', 'contacted'].includes(row.match_request_status) ? row : visitorPreview(row));
    }
    if (table === 'counselors' && caller.profileOnly) out = out.map(profileOnly);
    if (table === 'counselors' && photos) out = await photos.present(out);
    return sendJson(res, 200, out);
  }

  // ---------- POST ----------
  if (req.method === 'POST') {
    const body = await readBody(req);
    const items = Array.isArray(body) ? body : [body];
    if (!['assessments','counselors'].includes(table)) return sendJson(res,403,{message:'该写入口仅对管理员开放'});
    if(!items.length||items.length>20||items.some(x=>!x||Object.getPrototypeOf(x)!==Object.prototype))return sendJson(res,400,{message:'请求内容不合法'});
    if (photos && table === 'counselors' && items.length !== 1) return sendJson(res,400,{message:'请逐份提交咨询师资料'});

    if (table === 'visitor_users') {
      const results = [];
      for (const item of items) {
        const openid = item.openid || 'dev-openid-xiaopingu';
        let row = await findOne('visitor_users', { openid });
        if (row) {
          await updateWhere('visitor_users', { id: row.id }, { ...pickAllowed(item, ['nickname', 'avatar_url']), openid, updated_at: nowIso() });
        } else {
          row = { id: isUuid(item.id) ? item.id : uuid(), openid, nickname: item.nickname || '微信来访者', created_at: nowIso(), updated_at: nowIso() };
          await insertOne('visitor_users', row);
        }
        results.push(row);
      }
      return sendJson(res, 201, results);
    }

    const results = [];
    for (const item of items) {
      const now = nowIso();
      if (table === 'counselors') {
        const row = pickAllowed(item, COUNSELOR_PATCH_FIELDS.concat(['id', 'created_at']));
        if (!validSupervisorLevel(row.supervisor_level)) return sendJson(res, 400, { message: '督导师资质选项无效' });
        // 流派受训证据：注册时按角色清洗（匿名注册一律 pending，管理员可径直裁定）
        const built = buildApproachEvidence(row.approach_evidence, null, row.approaches, isAdmin, isAdmin ? (caller.counselorId || caller.subject || 'admin') : null, now);
        if (built.error) return sendJson(res, 400, { message: built.error });
        row.approach_evidence = built.entries;
        row.photo_daily = photos ? (item.photo_daily || []) : sanitizeCounselorPhotos(item.photo_daily);
        row.photo_license = photos ? (item.photo_license || []) : sanitizeCounselorPhotos(item.photo_license);
        row.photo_diploma = photos ? (item.photo_diploma || []) : sanitizeCounselorPhotos(item.photo_diploma);
        row.photo_ethics = photos ? (item.photo_ethics || []) : sanitizeCounselorPhotos(item.photo_ethics);
        row.id = isUuid(item.id) ? item.id : uuid();
        if (await findOne('counselors', { id: row.id })) return sendJson(res, 409, { message: '记录已存在' });
        row.edit_token = crypto.randomBytes(24).toString('base64url');
        // 短登录码：6 位数字、全局唯一，咨询师凭它登录工作台（编辑码老用法照常）
        row.login_code = await generateUniqueLoginCode(async (code) => Boolean(await findOne('counselors', { login_code: code })));
        row.created_at = item.created_at || now;
        row.updated_at = now;
        row.is_active = isAdmin && item.is_active === true;
        row.is_demo = false;
        row.needs_deep_review = item.has_violation === '是' || item.has_incident === '是';
        row.review_status = isAdmin ? (item.review_status || 'pending') : 'pending'; // 匿名录入一律待审
        if (photos) {
          const saved = await photos.save(row.id, row, null, next => hooks.createCounselor(next), () => findOne('counselors', { id: row.id }));
          // Registration returns identifiers only: certificate URLs require login.
          results.push({ id: saved.id, edit_token: saved.edit_token, login_code: saved.login_code, review_status: saved.review_status });
          continue;
        }
        await hooks.createCounselor(row);
        // Only the successful registration response returns this new editing credential.
        // 本地运行时无私有存储：受训证明二进制不落库，仅保留条目结构。
        if (Array.isArray(row.approach_evidence)) {
          row.approach_evidence = row.approach_evidence.map(e => ({ approach: e.approach, status: e.status, photo_ref: null, reviewed_by: e.reviewed_by, reviewed_at: e.reviewed_at, note: e.note }));
        }
        results.push(row);
      } else if (table === 'assessments') {
        const row = { ...item };
        delete row.match_request_status; delete row.match_request_reviewed_at; delete row.match_request_reviewed_by;
        delete row.match_request_reviewed_note; delete row.selected_counselor_id; delete row.selected_counselor_name; delete row.selected_at;
        delete row.short_id; // 短编号只能服务端生成，客户端传值一律丢弃
        row.id = isUuid(item.id) ? item.id : uuid();
        row.view_token = row.id;
        for(const key of ['_id','xg_managed','visitor_user_id','visitor_id','match_id','xg_scope_status','role','permissions'])delete row[key];
        if(row.match_request_cid)row.match_request_status='pending';
        row.short_id = await uniqueShortCode();
        
        row.created_at = item.created_at || now;
        row.updated_at = now;
        results.push(await hooks.createIntake(row,caller));
      } else if (table === 'sessions') {
        const row = pickAllowed(item, SESSION_FIELDS);
        row.id = isUuid(item.id) ? item.id : uuid();
        if (await findOne('sessions', { id: row.id })) return sendJson(res, 409, { message: '记录已存在' });
        row.created_at = item.created_at || now;
        await insertOne('sessions', row);
        results.push(row);
      } else if (table === 'pcoms_ratings') {
        const row = pickAllowed(item, PCOMS_FIELDS);
        if (!row.session_id) return sendJson(res, 400, { message: '缺少 session_id' });
        if (!['ORS', 'SRS'].includes(row.type)) return sendJson(res, 400, { message: 'type 须为 ORS/SRS' });
        for (const k of ['item_individual', 'item_interpersonal', 'item_social', 'item_overall']) {
          const v = Number(row[k]);
          if (isNaN(v) || v < 0 || v > 10) return sendJson(res, 400, { message: k + ' 须在 0–10' });
          row[k] = v;
        }
        // P0：总分服务端计算，客户端传值一律覆盖
        row.total_score = Math.round((row.item_individual + row.item_interpersonal + row.item_social + row.item_overall) * 100) / 100;
        row.id = isUuid(item.id) ? item.id : uuid();
        if (await findOne('pcoms_ratings', { id: row.id })) return sendJson(res, 409, { message: '记录已存在' });
        row.created_at = item.created_at || now;
        await insertOne('pcoms_ratings', row);
        results.push(row);
      }
    }
    return sendJson(res, 201, results);
  }

  // ---------- PATCH ----------
  if (req.method === 'PATCH') {
    if(!['assessments','counselors'].includes(table))return sendJson(res,410,{message:'历史记录只读，请使用新版周期'});
    const patch = await readBody(req);
    const single = filters.id || filters.view_token;

    if (table === 'counselors') {
      if (!/^eq\./.test(filters.id||'') || !isUuid(filters.id.slice(3))) return sendJson(res,403,{message:'须按完整 id 单行更新'});
      if (!isAdmin && (caller.role!=='counselor'||filters.id!=='eq.'+caller.counselorId))return sendJson(res,403,{message:'仅本人或管理员可编辑档案'});
      const target = (await findMany('counselors', {})).find((r) => valueMatches(r.id, filters.id));
      if (!target) return sendJson(res, 404, { message: 'Not found' });
      const wantsAdminFields = Object.keys(patch).some((k) => !COUNSELOR_PATCH_FIELDS.includes(k));
      if (wantsAdminFields && !isAdmin) {
        return sendJson(res, 403, { message: 'Forbidden: 审核/状态字段仅管理员可改' });
      }
      const allowed = isAdmin ? patch : pickAllowed(patch, COUNSELOR_PATCH_FIELDS);
      if (!validSupervisorLevel(allowed.supervisor_level)) return sendJson(res, 400, { message: '督导师资质选项无效' });
      if(!isAdmin && target.review_status==='rejected')Object.assign(allowed,{review_status:'pending',is_active:false});
      if(!isAdmin && ('has_violation'in allowed||'has_incident'in allowed))allowed.needs_deep_review=(allowed.has_violation??target.has_violation)==='是'||(allowed.has_incident??target.has_incident)==='是';
      // 流派受训证据：按角色清洗（本人只能 pending；已验证条目无新证据时原样保留）；
      // 重新上传须重新审核；已移除流派的旧证据一律裁剪并清理文件。
      const finalApproaches = allowed.approaches ?? target.approaches;
      const builtEvidence = buildApproachEvidence('approach_evidence' in allowed ? allowed.approach_evidence : target.approach_evidence,
        target.approach_evidence, finalApproaches, isAdmin, isAdmin ? (caller.counselorId || caller.subject || 'admin') : null, nowIso());
      if (builtEvidence.error) return sendJson(res, 400, { message: builtEvidence.error });
      // 本人提交的证据一律以清洗结果为准（原始载荷可能夹带自审状态）；
      // 未提交证据时，仅在裁剪了旧条目时才写回。
      if ('approach_evidence' in allowed || JSON.stringify(builtEvidence.entries) !== JSON.stringify(target.approach_evidence ?? null)) {
        allowed.approach_evidence = builtEvidence.entries;
      }
      if (!photos) {
        if ('photo_daily' in allowed) allowed.photo_daily = sanitizeCounselorPhotos(allowed.photo_daily);
        if ('photo_license' in allowed) allowed.photo_license = sanitizeCounselorPhotos(allowed.photo_license);
        if ('photo_diploma' in allowed) allowed.photo_diploma = sanitizeCounselorPhotos(allowed.photo_diploma);
        if ('photo_ethics' in allowed) allowed.photo_ethics = sanitizeCounselorPhotos(allowed.photo_ethics);
        if (Array.isArray(allowed.approach_evidence)) {
          allowed.approach_evidence = allowed.approach_evidence.map(e => ({ approach: e.approach, status: e.status, photo_ref: e.photo_ref ?? null, reviewed_by: e.reviewed_by, reviewed_at: e.reviewed_at, note: e.note }));
        }
      }
      // 资质 / 认证字段有实质变更 → 记录更新时间，供平台复核
      // （不改变 review_status：修改档案不会让咨询师下架，也不影响已通过的匹配）
      // 仅咨询师本人变更才刷新：平台自己的审核/维护操作不算「资质更新」，
      // 否则管理员每审一次，「待复核」标记又会被自己刷新，永远擦不掉。
      const CRED_KEYS = ['credential_level', 'years_experience', 'license_number', 'supervisor_level', 'supervisor_cert',
        'extra_credentials', 'extra_credentials_other', 'certifications', 'certifications_other',
        'therapy_cert', 'photo_license', 'photo_diploma', 'photo_ethics', 'education', 'training_background', 'approach_evidence'];
      const credChanged = !isAdmin && CRED_KEYS.some(function(k) {
        const comparable = v => (k === 'photo_license' || k === 'photo_diploma' || k === 'photo_ethics') && Array.isArray(v) ? v.map(x => x && typeof x === 'object' ? x.file_id : x) : v;
        return (k in allowed) && JSON.stringify(comparable(allowed[k])) !== JSON.stringify(comparable(target[k]));
      });
      if (credChanged) allowed.credential_updated_at = nowIso();
      allowed.updated_at = nowIso();
      if (photos) await photos.save(target.id, allowed, target, next => hooks.patchCounselor(target, next), () => findOne('counselors', { id: target.id }));
      else await updateWhere('counselors', { id: target.id }, allowed);
      const fresh = await findOne('counselors', { id: target.id });
      // The authenticated owner needs their certificate references when editing again.
      const output = caller.profileOnly ? profileOnly(fresh) : fresh;
      return sendJson(res, 200, photos ? await photos.present([output]) : [caller.profileOnly ? output : isAdmin ? fresh : stripCounselor(fresh)]);
    }

    if (table === 'assessments') {
      if (!single) return sendJson(res, 403, { message: 'Forbidden: 须按 id/view_token 单行更新' });
      const rows = (await findMany('assessments', {})).filter((r) =>
        Object.entries(filters).every(([k, expr]) => valueMatches(r[k], expr)));
      if (!rows.length) return sendJson(res, 404, { message: 'Not found' });
      if (rows.length > 1) return sendJson(res, 403, { message: 'Forbidden: 命中多行' });
      if(!isAdmin){
        if(caller.role==='counselor'){
          if(!activeCounselor(caller)||!(rows[0].match_request_cid===caller.counselorId||rows[0].selected_counselor_id===caller.counselorId))return sendJson(res,403,{message:'无权审批该申请'});
          const fields=['match_request_status','match_request_reviewed_note','match_request_reviewed_at','match_request_reviewed_by','updated_at'];
          if(Object.keys(patch).some(k=>!fields.includes(k)))return sendJson(res,403,{message:'审批不能修改来访者数据或归属'});
          if('match_request_status'in patch&&!['approved','rejected','contacted'].includes(patch.match_request_status))return sendJson(res,400,{message:'审批状态不合法'});
          patch.match_request_reviewed_by=caller.counselorId;patch.match_request_reviewed_at=nowIso();
        }else{
          const cap=exactCapability(filters);if(!cap||rows[0].view_token!==cap)return sendJson(res,403,{message:'无效评估凭证'});
          const fields=['match_request_name','match_request_contact','match_request_cid','selected_counselor_id','selected_counselor_name','selected_at','updated_at'];
          if(Object.keys(patch).some(k=>!fields.includes(k)))return sendJson(res,403,{message:'来访者不能审批或修改历史分数'});
          if('match_request_cid'in patch)Object.assign(patch,{match_request_status:'pending',match_request_reviewed_by:null,match_request_reviewed_at:null,match_request_reviewed_note:null});
        }
        if(['active','action'].includes(rows[0].crisis_level)&&Object.keys(patch).some(k=>k.startsWith('match_request_')||k.startsWith('selected_')))return sendJson(res,403,{message:'当前评估不开放咨询匹配'});
      }
      const banned = ['id', 'view_token', 'created_at', 'total_score', 'crisis_level',
        'score_mood', 'score_anxiety', 'score_sleep', 'score_function', 'score_relation', 'severity'];
      if (!isAdmin && Object.keys(patch).some((k) => banned.includes(k))) {
        return sendJson(res, 403, { message: 'Forbidden: 该字段不可修改' });
      }
      const allowed = isAdmin ? { ...patch } : pickAllowed(patch, ASSESSMENT_PATCH_FIELDS);
      const fresh = await hooks.patchIntake(rows[0], allowed, caller);
      return sendJson(res, 200, [fresh]);
    }

    if (!isAdmin) return sendJson(res, 403, { message: 'Forbidden' });
    // sessions / pcoms_ratings / visitor_users：仅管理员
    const rows = (await findMany(table, {})).filter((r) =>
      Object.entries(filters).every(([k, expr]) => valueMatches(r[k], expr)));
    if (!rows.length) return sendJson(res, 404, { message: 'Not found' });
    patch.updated_at = nowIso();
    await updateWhere(table, { id: _.in(rows.map((r) => r.id)) }, patch);
    return sendJson(res, 200, rows);
  }

  // ---------- DELETE ----------
  if (req.method === 'DELETE') {
    return sendJson(res,405,{message:'迁移历史不允许删除'});
    if (!isAdmin) return sendJson(res, 403, { message: 'Forbidden: 删除仅限管理员' });
    const rows = (await findMany(table, {})).filter((r) =>
      Object.entries(filters).every(([k, expr]) => valueMatches(r[k], expr)));
    for (const r of rows) await db.collection(table).doc(r._id).remove();
    return sendJson(res, 200, []);
  }

  return sendJson(res, 405, { message: 'Method not allowed' });
}


return handleRest;
}
module.exports={createLegacyRest};
