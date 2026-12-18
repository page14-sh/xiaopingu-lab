/* Native four-assessment UI. Scores and access are filtered by the server. */
(async function(){
'use strict';
const main=document.querySelector('main'),q=new URLSearchParams(location.search),page=location.pathname.split('/').pop();
let role=q.get('role')||(/^c\d/.test(page)?'counselor':/^a\d/.test(page)?'admin':'visitor'),token='',activeCase=null;
let xunzhengPhase='phase2'; // 循证追踪阶段，由 /v1/xg/me 返回
const isDemo=()=>localStorage.getItem('xpg_demo_active')==='1'||token.startsWith('xpgdemo.');
// 一阶段（phase1）：真实来访/咨询师对循证过程按钮置灰，demo 与 admin 保留完整功能
function xunzhengDisabled(){return xunzhengPhase!=='phase2'&&!isDemo()&&role!=='admin';}
const names={xg_m0_baseline:'咨询前状态',xg_m1_state:'本节状态',xg_m2_feel:'本节感受',xg_m3_pro:'专业判断',xg_m4_end:'结束状态',xg_m4_eval:'咨询评价',xg_m4_follow:'随访',xg_risk_recheck:'风险复查'};
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
function humanize(k){if(!k)return k;return k.replace(/_/g,' ').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase());}
function button(text,fn,parent=main,hint,disabled=false){const b=el('button',text);b.type='button';if(disabled){b.disabled=true;b.title='循证追踪功能暂未开放，第二阶段上线后可用';}b.onclick=async()=>{if(disabled)return;b.disabled=true;try{await fn();}catch(e){error(e.message);}finally{b.disabled=false;}};if(hint){b.title=hint;b.setAttribute('aria-label',text+'：'+hint);}parent.append(b);return b;}
function link(text,href,parent=main){const a=el('a',text);a.href=href;parent.append(a);return a;}
function clear(title){main.replaceChildren(el('h1',title));document.getElementById('error').textContent='';}
function error(text){const n=document.getElementById('error');n.textContent=text;n.focus();}
function card(title){const c=el('section',undefined,'card');if(title)c.append(el('h2',title));main.append(c);return c;}
function field(label,type='text',parent=main){const l=el('label',label),i=el(type==='textarea'?'textarea':'input');if(type!=='textarea')i.type=type;l.append(i);parent.append(l);return i;}
async function api(path,body,method){const r=await fetch(SUPABASE_CONFIG.url+path,{method:method||(body?'POST':'GET'),headers:{'Content-Type':'application/json',Authorization:token?'Bearer '+token:''},...(body?{body:JSON.stringify(body)}:{})});let data;try{data=await r.json();}catch{throw new Error('服务返回异常，请稍后重试');}if(!r.ok)throw new Error(data.error?.message||data.message||'请求失败，请重新登录或稍后重试');return data;}
const key=()=>role==='admin'?'xiaopingu_admin_token':role==='counselor'?'xiaopingu_counselor_token':'xpg_v2_visitor_token';
function saveToken(t){if(role==='visitor'){sessionStorage.removeItem('xpg_official_token');sessionStorage.removeItem('xpg_official_subject');}token=t;(role==='admin'?sessionStorage:localStorage).setItem(key(),t);}
function renderData(data,parent){const dl=el('dl');for(const [k,v]of Object.entries(data||{})){if(v==null||['_id','id','match_id','event_id','visitor_id','counselor_id','source_hash'].includes(k))continue;dl.append(el('dt',labels[k]||names[k]||humanize(k)));const dd=el('dd');if(Array.isArray(v)&&v.some(x=>x&&typeof x==='object')){for(const row of v){const article=el('article');renderData(row,article);dd.append(article);}}else if(v&&typeof v==='object'&&!Array.isArray(v))renderData(v,dd);else dd.textContent=Array.isArray(v)?v.map(String).join('、'):valueText(k,v);dl.append(dd);}parent.append(dl);}
function valueText(k,v){if(typeof v==='boolean')return v?'是':'否';if(typeof v==='number'){const choice=choiceLabels[k]&&choiceLabels[k][String(v)];return choice||String(v);}if(typeof v!=='string')return String(v);if(v==='')return '—';const choice=choiceLabels[k]&&choiceLabels[k][v];if(choice)return choice;const mapped=names[v]||statusNames[v]||versionNames[v];if(mapped)return mapped;return /^[a-z][a-z0-9]*(_[a-z0-9]+)+$|^[a-z]+([A-Z][a-z0-9]*)+$/.test(v)?humanize(v):v;}
const statusNames={submitted:'已提交',started:'填写中',rejected:'待重新提交',pending:'待审核',approved:'已通过',closed:'已结案',active:'进行中',open:'待处理',acked:'已确认',abandoned:'已放弃',expired:'已过期',draft:'草稿',scored:'已计分',void:'已作废',superseded:'已被替代',validated:'已校验',linked:'归属已连接',not_captured:'未捕获依据','1m':'一个月随访','3m':'三个月随访',low:'偏低',mid:'中等',high:'偏高'};
const choiceLabels={d1:{0:'从不',1:'偶尔',2:'经常'},p6:{0:'变差',5:'持平',10:'好转'},k1:{0:'没有',5:'偶尔闪过',10:'经常出现'},match_fit:{fit:'对得上',partial:'一般',mismatch:'对不上'},demand_fit:{fit:'对得上',partial:'一般',mismatch:'对不上'},will_continue:{yes:'愿意',unsure:'不确定',no:'不愿意'},willing_accept:{yes:'愿意',unsure:'不确定',no:'不愿意'}};
const versionNames={'items-compat-v1':'兼容题库 v1','rules-compat-v1':'兼容规则 v1','items-v3-2':'题库 v3.2','rules-t03-v1':'规则 T03 v1','llm-t19-v1':'大模型结果 T19 v1','stats-t19-v1':'统计 T19 v1'};
const labels={
  // 事件与档案
  scale_code:'卡片',session_no:'节次',follow_round:'随访轮次',status:'状态',created_at:'创建时间',submitted_at:'提交时间',
  raw_answers:'原始作答',
  total:'总分',pct:'百分比',total_score:'原始总分',severity:'原始等级',visitor_name:'来访者',assessment_id:'评估编号',
  match_request_status:'申请状态',scope:'用途',version:'版本',agreed_at:'同意时间',revoked_at:'撤回时间',
  source_collection:'记录来源',source_hash:'原始记录校验值',legacy_only:'历史记录',due_at:'到期时间',message:'提示',
  follow_1m_due_at:'原定一月随访',follow_3m_due_at:'原定三月随访',revision:'修订号',reason:'原因',
  focus_text:'人工维护的关注点',optional_enabled:'选修题',quality_flag:'质量标记',notes:'记录',session_number:'节次',session_date:'日期',
  // 计分依据引用
  basis_ref:'计分依据',item_version:'题库版本',rule_version:'规则版本',basis_hash:'依据校验值',
  config_revision:'个案配置修订',focus_revision:'关注点修订',
  // 分数字段（与后端 SCORE_FIELDS 对齐）
  ors_total:'ORS 结果评定量表组合分（核心状态）',add_total:'目标附加分（我的目标）',supp_total:'补充适应分',
  resource_total:'资源可及分',dissoc_level:'解离提示级别',stability_total:'稳定度分',
  // 趋势与阶段对照
  baseline:'咨询前基线',recheck:'复测',end:'结案状态',follow_1m:'一个月随访',follow_3m:'三个月随访',
  reference_baseline:'参照基线',source:'来源',points:'各节记录',
  // 规则与阈值
  thresholds:'预警阈值',parameters:'信号参数',published_at:'发布时间',published_by:'发布人',change_reason:'变更原因',
  previous_rule_version:'上一规则版本',engine_id:'计分引擎',answer_range:'作答范围',primary_groups:'核心题分组',
  ors:'ORS 结果评定量表组合规则',additional:'附加题规则',supplement_groups:'补充适应分组',resource_group:'资源分组',
  dissociation:'解离提示规则',first_session:'首节规则',percent:'百分比规则',quality:'质量规则',timing:'时间间隔',
  alert_semantics:'预警语义',risk_recheck:'风险复查规则',
  outcome_drop_abs:'降分绝对值预警线',outcome_drop_consecutive:'连续降分预警次数',outcome_flat_delta:'持平波动幅度',
  outcome_flat_consecutive:'连续持平次数',stability_item_max:'稳定度单项上限',stability_consecutive:'稳定度连续次数',
  alliance_total_max:'联盟总分上限',alliance_dim_max:'联盟单项上限',alliance_consecutive:'联盟连续次数',
  diff_post_warn:'前后分差预警线',l3_consecutive:'三级预警连续次数',l3_low_pct:'三级预警低百分比线',
  // 依据快照内部结构
  schema_version:'结构版本',item_hash:'题库校验值',rule_hash:'规则校验值',release_revision:'发布修订号',
  rules:'计分规则',card:'卡片信息',items:'题目快照',context:'归属与配置',captured_at:'依据捕获时间',
  source_text:'原始题干',text:'题干',label:'简称',dim:'维度',item_type:'题型',options:'选项',
  is_dynamic:'动态题',is_optional:'选修题',sort_order:'排序',applicable:'本次适用',required:'必答',
  not_applicable_reason:'不适用原因',code:'题号',enabled_optional_codes:'启用的选修题',
  not_applicable_codes:'本次不适用的题',primary_max:'核心题量程',optional_max:'选修量程',focus_source:'关注点来源',
  phase:'阶段',fill_role:'填写角色',timing:'时机',intro_text:'引导语',
  mean_items:'均分题',sum_items:'求和题',rounding:'取整方式',max:'上限',items:'题目',mode:'模式',
  included_in_primary:'计入核心分',disabled_value:'停用值',positive_min:'阳性下限',urgent_min:'紧急下限',
  cooldown_sessions:'冷却节数',precision:'精度',zero_variance:'零方差处理',invalid_answers:'无效作答处理',
  duration_ms_per_answer:'每题合理时长（毫秒）',late_recheck_days:'重测间隔天数',dynamic_refresh_sessions:'动态题面刷新节数',
  missing_session_breaks_window:'缺节断开窗口',missing_alliance_never_downgrades:'缺联盟不降级',
  absolute_low_is_independent:'绝对低分独立判定',preserve_l3:'保留三级判定',flat_is_distance_from_baseline:'持平按基线距离',
  recheck_is_not_regular_session:'复测不算常规节次',value:'取值',values:'取值集合',
  // 旧历史与其他
  issues:'困扰议题',answers:'作答',note:'备注',counselor_name:'咨询师',name:'名称',title:'标题',body:'内容',
  read_at:'已读时间',alert_id:'提醒编号',cst:'复核步骤',cst_step:'复核进度',phone_followup_done:'电话跟进完成',
  action_revision:'操作修订号',enabled:'已启用',disabled:'已停用',
  // 作答题号（与题库定义 label·dim 对齐）
  s1:'状1·情绪',s2:'状2·睡眠',s3:'状3·饮食与躯体不适',s4:'状4·关系与支持',s5:'状5·日常功能',s6:'状6·整体',
  s7:'状7·我的目标',s8:'状8·情绪容得下（选修）',s9:'状9·稳得住自己（选修）',s10:'状10·在当下（选修）',
  b1:'补1·人际适应',b2:'补2·社会适应',b3:'补3·自我适应',r1:'资1·安心处',r2:'资2·搁置力',d1:'解1·解离提示',
  f1:'感1·被听见',f2:'感2·谈到位',f3:'感3·方式合',f4:'感4·整体',
  p1:'师1·捕捉核心感受',p2:'师2·方向一致',p3:'师3·方式匹配',p4:'师4·稳定度',p5:'师5·工作质量',p6:'师6·较上节',
  e1:'结1·整体',e2:'结2·身心',e3:'结3·人际适应',e4:'结4·应对',e5:'结5·自我成长',e6:'结6·目标达成',
  v1:'评1·关系联结',v2:'评2·方法适配',v3:'评3·推荐意愿',o1:'开1·开放反馈',
  u1:'追1·身心',u2:'追2·人际适应',u3:'追3·应对',u4:'追4·自我适应',u5:'追5·目标与困扰',u6:'追6·资源可及',
  k1:'风1·风险复查',
  // 匹配反馈（第一阶段最小信号）
  match_fit:'匹配是否对得上',demand_fit:'来访诉求与擅长是否匹配',will_continue:'是否愿意继续',willing_accept:'是否愿意接案',
  has_note:'有文字反馈',submitted_by:'提交人',side:'反馈侧',visitor:'来访侧反馈',counselor:'咨询师侧反馈（内部观察）',
  visitor_summary:'来访侧汇总',counselor_submitted:'咨询师侧已提交',fit:'对得上',partial:'一般',mismatch:'对不上',
  will_continue_yes:'愿意继续',will_continue_unsure:'不确定',will_continue_no:'不愿继续',
  accept_yes:'愿意接案',accept_unsure:'不确定',accept_no:'不愿接案',total:'提交数',visitor_stats:'来访侧统计',counselor_stats:'咨询师侧统计',items:'反馈明细',
  // 重新匹配协商（第一阶段）
  counselor_conclusion:'咨询师接案意愿',other_mismatch:'对方认为不匹配',rematch:'重新匹配协商',my_action:'我的意向',other_action:'对方意向',
  both_requested:'双方均同意重新匹配',requested:'希望重新匹配',declined:'拒绝重新匹配',mismatch_count:'存在不匹配的个案数',
  mismatch:'本人认为不匹配',visitor_mismatch:'来访认为不匹配',counselor_mismatch:'咨询师认为不匹配'
};
async function login(){clear('进入咨询记录');main.append(el('p','新旧记录统一保存在这里。旧完整链接可查历史；填写新卡片需使用独立填写凭证。'));const tabs=card('选择身份');for(const [r,n]of [['visitor','来访者'],['counselor','咨询师'],['admin','管理员']])button(n,()=>{role=r;login();},tabs);
 const box=card({visitor:'来访者填写凭证',counselor:'咨询师编辑码',admin:'管理员密码'}[role]);const accountMode=SUPABASE_CONFIG.accountLogin===true;const input=field(accountMode?'账号':'凭证',accountMode?'text':'password',box);input.autocomplete=accountMode?'username':'off';const password=accountMode?field('密码','password',box):null;
 button('登录',async()=>{const d=accountMode?await window.XPG_PLATFORM_ACCOUNT.login(role,input.value.trim(),password.value):await api(role==='visitor'?'/auth/visitor-receipt':role==='counselor'?'/auth/counselor':'/auth/admin',role==='admin'?{password:input.value.trim()}:{credential:input.value.trim()});saveToken(d.token);if(role==='visitor'&&!accountMode)localStorage.setItem('xpg_v2_visitor_credential',input.value.trim());await home();},box);
 if(role==='visitor'){link('来访者账号登录 / 注册','index.html?login=1&next=records',box);box.append(el('p','旧用户请联系平台，核对身份后领取新版填写凭证。'));const receipt=field('旧完整评估链接或完整编号','text',box);receipt.value=q.get('asid')||q.get('aid')||'';button('仅查看旧历史',async()=>{let value=receipt.value.trim();if(value.includes('://')){const u=new URL(value);value=u.searchParams.get('view')||u.searchParams.get('aid')||u.searchParams.get('asid')||'';}const d=await api('/auth/history',{credential:value});token=d.token;await history(d.assessment_id,true);},box);}
 link('返回初评与咨询师匹配','index.html');
}
async function home(){const me=await api('/v1/xg/me');role=me.role;if(me.xunzheng_phase)xunzhengPhase=me.xunzheng_phase;const data=await api('/v1/xg/portal/cases');clear(role==='visitor'?'我的咨询档案':role==='counselor'?'咨询师工作台':'管理工作台');main.append(el('p','旧记录保留原始结果；新咨询按新周期记录。'));const logout=button('退出登录',()=>{if(role==='visitor' && visitorAccount())return logoutVisitorAccount();if(role==='visitor' && officialVisitorToken()){sessionStorage.removeItem('xpg_official_token');sessionStorage.removeItem('xpg_official_subject');}else{(role==='admin'?sessionStorage:localStorage).removeItem(key());}token='';login();},main);logout.classList.add('ghost');
 if(role!=='admin')button('站内消息',messages);
 if(role==='counselor')link('个人资料与申请审批','counselor.html');if(role==='admin'){link('初评、咨询师审核与匹配管理','admin.html');button('匹配反馈（测试阶段数据）',matchFeedbackSummary,'查看第一阶段双向匹配反馈，用于评估匹配准确性');button('全局采集与提醒设置',()=>switches(null));button('运营统计',stats);button('当前计分规则',async()=>{clear('当前计分规则');button('返回档案',home);main.append(el('p','题面与计分依据按版本保存；历史答卷不会被新规则覆盖。'));renderData(await api('/v1/xg/admin/rule-thresholds'),card('已发布规则'));});button('迁移核对区',async()=>{clear('迁移核对区');renderData(await api('/v1/xg/portal/migration'),card('迁移核验'));await history(null,false,true);});}
 if(role==='visitor'&&!officialVisitorToken()&&!visitorAccount())button('保存我的填写凭证',()=>{const c=localStorage.getItem('xpg_v2_visitor_credential');if(!c)throw new Error('此设备未保存凭证，请使用平台交付的原凭证。');const b=card('请私下保存，不要发给他人');const i=field('独立填写凭证','text',b);i.value=c;i.readOnly=true;});
 const selected=data.matches.find(m=>m.match_id===q.get('match_id'));if(selected){q.delete('match_id');await cycle(selected);return;}
 if(!data.intakes.length)main.append(el('p','暂无可查看的档案。'));for(const i of data.intakes){const c=card(i.name||'咨询档案');c.append(el('p','评估编号：'+i.assessment_id));const rs=i.request_status||'';const badge=el('span',({pending:'待来访者选时',visitor_confirmed:'待咨询师确认预约',approved:'已通过',rejected:'未通过',contacted:'已联系'}[rs]||'未申请'),'badge '+({pending:'pending',visitor_confirmed:'contacted',approved:'approved',rejected:'rejected',contacted:'contacted'}[rs]||'closed'));const statRow=el('p');statRow.append(el('span','申请状态 ','meta'),badge);c.append(statRow);if(i.requires_identity_review)c.append(el('p','归属待核对，暂不开放本人填写。'));
 if(role==='counselor'&&i.request_status==='pending'&&i.request_counselor_id===me.id){
 const note=field('审批备注（可选）','textarea',c);
 for(const [status,label] of [['approved','通过匹配申请'],['rejected','拒绝匹配申请']])button(label,async()=>{if(!await window.XPG_CONFIRM('确认'+label+'？',status==='approved'?'确认通过':'确认拒绝'))return;await api('/rest/v1/assessments?id=eq.'+encodeURIComponent(i.assessment_id),{match_request_status:status,match_request_reviewed_note:note.value},'PATCH');await home();},c);
 }
 if(i.history_count)button('查看旧历史（'+i.history_count+'）',()=>history(i.assessment_id),c);
 if(role==='visitor')link(i.request_counselor_id?'查看初评与预约':'查看初评 / 申请咨询','my-assessment.html?aid='+encodeURIComponent(i.assessment_id)+(i.request_counselor_id?'#booking':''),c);
 if(role==='counselor'&&i.request_status==='visitor_confirmed'&&i.request_counselor_id===me.id)link('查看时间并确认预约','counselor.html?panel=1',c);
 for(const m of data.matches.filter(m=>m.assessment_id===i.assessment_id)){const active=m.status!=='closed';const b=button((active?'进行中':'已结案')+' · '+(m.opened_at||'').slice(0,10),()=>cycle(m),c);if(active)b.classList.add('sub');}
 if(!data.matches.some(m=>m.assessment_id===i.assessment_id))c.append(el('p','尚未开启新版周期。重新申请并获批后开始。'));
 }
}
async function history(asid,readonly=false,append=false){if(!append)clear('历史记录');main.append(el('p','以下为旧版原始记录，不重新计分，也不计入新版基线或连续判定。'));if(!readonly)button('返回档案',home);else button('使用新凭证登录',()=>{token='';login();});let after='';const holder=card('旧记录');async function more(){const r=await api('/v1/xg/portal/history?'+new URLSearchParams({...asid?{assessment_id:asid}:{},...after?{after}:{},limit:'50'}));for(const row of r.items){const c=el('article',undefined,'history');c.append(el('h3',names[row.data.scale_code]||sourceNames[row.source_collection]||row.source_collection));renderData(row.data,c);c.append(el('small','来源：'+row.source_collection+' · '+(row.link_status==='linked'?'归属已连接':'待核对')));holder.append(c);}if(!r.items.length)holder.append(el('p','此范围暂无可展示的历史记录。'));after=r.next_cursor;load.hidden=!after;}const load=button('加载更多历史',more);await more();}
const sourceNames={assessments:'旧初评',sessions:'旧咨询记录',pcoms_ratings:'旧过程评价',xg_consent:'旧同意记录',xg_baseline_profile:'旧基线',xg_end_profile:'旧结案与随访',xg_alerts:'旧关注记录'};
// 第一阶段最小过程信号：匹配反馈（独立于四评事件流）。
// 来访侧 3 题：对得上/愿意继续/一句话；咨询师侧 3 题：诉求匹配/愿意接/一句话（内部观察，仅管理端可见）。
async function matchFeedback(m){const d=await api('/v1/xg/portal/match-feedback?match_id='+encodeURIComponent(m.match_id));clear(role==='counselor'?'匹配反馈（内部观察）':'匹配反馈');button('返回周期',()=>cycle(m));
 const rematchBox=()=>renderRematch(m,d);
 if(role==='visitor'){
  if(d.visitor){const c=card('你已提交的匹配反馈');renderData(d.visitor,c);await renderRematch(m,d);return;}
  main.append(el('p','第一次匹配完成后，请简短反馈一下：这位咨询师是否与你想解决的问题对得上。此反馈用于优化平台匹配准确性。'));
  const fit=field('这位咨询师和你（来访）想解决的问题对得上吗？','select');fit.append(new Option('请选择',''));for(const [v,t]of [['fit','对得上'],['partial','一般'],['mismatch','对不上']])fit.append(new Option(t,v));
  const cont=field('你愿意继续和 TA 咨询吗？','select');cont.append(new Option('请选择',''));for(const [v,t]of [['yes','愿意'],['unsure','不确定'],['no','不愿意']])cont.append(new Option(t,v));
  const note=field('一句话：哪里对得上、哪里不对？（可选）','textarea');note.maxLength=500;
  button('提交反馈',async()=>{if(!fit.value||!cont.value){error('请选择匹配程度和是否继续');return;}await api('/v1/xg/portal/match-feedback',{match_id:m.match_id,match_fit:fit.value,will_continue:cont.value,note:note.value.trim()});await matchFeedback(m);},main,'提交后不可重复修改');
 }else if(role==='counselor'){
  if(d.counselor_submitted){main.append(el('p','你已提交本条个案的匹配反馈（内部观察数据，仅平台管理端可见）。'));if(d.visitor_summary){const c=card('来访侧反馈汇总（简洁呈现）');renderData(d.visitor_summary,c);}await renderRematch(m,d);return;}
  main.append(el('p','第一次匹配确认后，请简短反馈来访诉求与你的擅长是否匹配。此反馈为内部观察数据，仅平台管理端可见，来访不会看到。'));
  const fit=field('这个来访的诉求，和你的擅长方向对得上吗？','select');fit.append(new Option('请选择',''));for(const [v,t]of [['fit','对得上'],['partial','一般'],['mismatch','对不上']])fit.append(new Option(t,v));
  const cont=field('你愿意接这个个案吗？','select');cont.append(new Option('请选择',''));for(const [v,t]of [['yes','愿意'],['unsure','不确定'],['no','不愿意']])cont.append(new Option(t,v));
  const note=field('一句话：哪里对得上、哪里不对？（可选）','textarea');note.maxLength=500;
  button('提交反馈',async()=>{if(!fit.value||!cont.value){error('请选择匹配程度和是否接案');return;}await api('/v1/xg/portal/match-feedback',{match_id:m.match_id,demand_fit:fit.value,willing_accept:cont.value,note:note.value.trim()});await matchFeedback(m);},main,'提交后不可重复修改');
 }else{main.append(el('p','仅来访者与咨询师可提交匹配反馈。'));}
}
// 重新匹配协商：告知彼此对方结论，双方可发起/拒绝重新匹配。
async function renderRematch(m,d){
 const rm=d.rematch||{};
 const box=card('重新匹配协商');
 const mine=d.mismatch||false, other=d.other_mismatch||false;
 if(other){
  const warn=el('p', role==='visitor'?'咨询师认为此匹配不合适，或不愿接案。双方可自由选择重新匹配。':'来访认为此匹配不合适，或不愿继续。双方可自由选择重新匹配。');
  warn.className='rematch-hint';box.append(warn);
 }
 if(rm.both_requested){box.append(el('p','双方均已同意重新匹配。来访可返回「我的咨询档案」重新选择咨询师发起申请。','rematch-hint'));return;}
 const myAct=rm.my_action;
 if(myAct){
  box.append(el('p','你已'+(myAct==='request'?'发起重新匹配':'拒绝重新匹配')+(rm.my_at?'（'+rm.my_at.slice(0,16).replace('T',' ')+'）':'')));
  if(rm.other_action){box.append(el('p','对方已'+(rm.other_action==='request'?'同意重新匹配':'拒绝重新匹配')));}
  else box.append(el('p','等待对方回应。'));
  return;
 }
 // 未表态：提供发起/拒绝按钮（仅当存在不匹配信号时）
 if(!other && !mine){box.append(el('p','当前匹配双方均未表达不匹配，无需重新匹配。'));return;}
 button('希望重新匹配',async()=>{await api('/v1/xg/portal/match-feedback/rematch',{match_id:m.match_id,action:'request',note:''});await matchFeedback(m);},box,'告知对方你希望重新匹配');
 button('拒绝重新匹配（维持当前匹配）',async()=>{if(!await window.XPG_CONFIRM('确认拒绝重新匹配，维持当前匹配关系？','确认拒绝'))return;await api('/v1/xg/portal/match-feedback/rematch',{match_id:m.match_id,action:'decline',note:''});await matchFeedback(m);},box,'拒绝重新匹配，保持当前匹配');
}
async function matchFeedbackSummary(){clear('匹配反馈（测试阶段数据）');button('返回档案',home);const d=await api('/v1/xg/portal/match-feedback/summary');const vs=card('来访侧汇总');renderData(d.visitor_stats,vs);const cs=card('咨询师侧汇总');renderData(d.counselor_stats,cs);if(typeof d.mismatch_count==='number'){const mc=card('重新匹配关注');mc.append(el('p','存在不匹配信号的个案数：'+d.mismatch_count+'（任一方「对不上/不愿继续/不愿接案」即计入）。'));}if(!d.items.length)main.append(el('p','暂无匹配反馈数据。'));for(const it of d.items){const c=card('个案 '+it.match_id.slice(0,12));if(it.visitor_mismatch||it.counselor_mismatch){const f=el('p',(it.visitor_mismatch?'来访':'')+(it.visitor_mismatch&&it.counselor_mismatch?'、':'')+(it.counselor_mismatch?'咨询师':'')+' 表达不匹配，需关注重新匹配。');f.className='rematch-hint';c.append(f);}if(it.visitor){const v=el('article');v.append(el('h3','来访侧'));renderData(it.visitor,v);c.append(v);}else c.append(el('p','来访侧：未提交'));if(it.counselor){const v=el('article');v.append(el('h3','咨询师侧（内部观察，完整可见）'));renderData(it.counselor,v);c.append(v);}else c.append(el('p','咨询师侧：未提交'));}}
async function cycle(m){activeCase=m;clear(m.status==='closed'?'结案与随访':'咨询周期');button('返回档案',home,main,'回到工作台首页');const cycBadge=el('span',m.status==='closed'?'已结案':'进行中','badge '+(m.status==='closed'?'closed':'active'));const cycRow=el('p');cycRow.append(el('span','状态 ','meta'),cycBadge,el('span','　周期编号：'+m.match_id.slice(0,12),'meta'));main.append(cycRow);if(role!=='admin'&&m.status==='active')button(role==='counselor'?'匹配反馈（内部观察）':'匹配反馈',()=>matchFeedback(m),main,role==='counselor'?'反馈来访诉求与擅长是否匹配，仅平台管理端可见':'反馈匹配是否准确，用于优化平台匹配');
 if(role!=='admin'&&m.status==='active'){(async()=>{try{const fd=await api('/v1/xg/portal/match-feedback?match_id='+encodeURIComponent(m.match_id));const rm=fd.rematch||{};if(fd.other_mismatch){const hint=el('p',(role==='visitor'?'咨询师认为此匹配不合适或不愿接案':'来访认为此匹配不合适或不愿继续')+'，可进入「匹配反馈」协商重新匹配。');hint.className='rematch-hint';main.insertBefore(hint,main.children[1]||null);}else if(rm.both_requested){const hint=el('p','双方已同意重新匹配，来访可返回「我的咨询档案」重新选择咨询师。');hint.className='rematch-hint';main.insertBefore(hint,main.children[1]||null);}}catch{}})();}
 const box=card('本次记录');const n=field('咨询节次','number',box);n.min='0';n.step='1';n.value=m.status==='closed'?m.closing_session_no:Math.max(1,m.last_session_no||0);n.disabled=m.status==='closed';
 if(role==='visitor'){button('评估知情说明',()=>consent('assessment'),box,'查看并签署评估用途的知情说明');button('结束与随访知情说明',()=>consent('followup'),box,'查看并签署结束随访用途的知情说明');}
 const choices=el('div');box.append(choices);async function prompts(scope){choices.replaceChildren();const r=await api('/v1/xg/prompts/next?'+new URLSearchParams({match_id:m.match_id,session_no:n.value,scope}));if(r.out_of_scope){choices.append(el('p','当前不开放作答，请联系咨询师核对后续安排。'));return;}for(const p of r.prompts||[])button(names[p.scale_code]||p.scale_code,()=>form(p),choices);if(!r.prompts?.length)choices.append(el('p','暂无可填写卡片。可能尚未同意、已填写、未到随访时间，或平台暂未开放。'));}
const dz=xunzhengDisabled();if(dz){main.append(el('p','循证追踪（四评填写与趋势对照）功能暂未开放，第二阶段上线后可用；当前阶段仅提供匹配供需与基础服务。','xunzheng-note'));}
if(role!=='admin'){button('查看本节待填卡片',()=>prompts(m.status==='closed'?'followup':'assessment'),box,'查看本轮需要填写的量表卡片',dz);if(role==='visitor'&&m.status!=='closed')button('结束咨询时填写',()=>prompts('followup'),box,'结案时填写随访卡片',dz);}
button('查看新版填写记录',async()=>{let d;try{d=await api('/v1/xg/events?match_id='+encodeURIComponent(m.match_id));}catch(e){const b=card('新版记录');b.append(el('p','该周期的四评记录暂时读取失败：'+(e.message||'服务异常')+'。作答记录仍完整保存在后台，请联系平台管理员核对数据后重试。'));return;}const b=card('新版记录');if(!d.events.length)b.append(el('p','尚无记录'));for(const e of d.events)renderData(e,b);},main,'查看本周期已填写的四评作答原始记录（只读）',dz);
if(role!=='visitor'){button('查看状态趋势',async()=>{const b=card('新版状态趋势');renderData(await api('/v1/xg/trend?match_id='+encodeURIComponent(m.match_id)),b);},main,'查看状态分随节次的变化趋势',dz);button('阶段对照',async()=>renderData(await api('/v1/xg/person-compare?match_id='+encodeURIComponent(m.match_id)),card('阶段对照')),main,'对照同一来访不同阶段的得分',dz);button('关注点与选修题',()=>caseConfig(m),main,'编辑本个案关注点文案、是否启用选修题',dz);button('提醒与复核',()=>inbox(m),main,'查看本个案提醒与复核任务',dz);if(role==='counselor')button('个案提醒设置',()=>switches(m),main,'开关本个案的过程提醒与复核步骤',dz);if(m.status==='active')button('确认结案',async()=>{if(!await window.XPG_CONFIRM('确认在第 '+n.value+' 节结束这个周期？结案后将保留历史，并按原周期安排随访。','确认结案'))return;await api('/v1/xg/portal/close',{match_id:m.match_id,session_no:Number(n.value)});await home();},main,'结束本周期并按原周期安排随访',dz);}
 const cycleKey='xpg_v2_cycle_guide_seen';
 if(!sessionStorage.getItem(cycleKey)){const g=card('初次使用提示');g.append(el('p','这里是「咨询周期」页，管理你和来访者的一段完整咨询过程。'));const how=el('ul');how.append(el('li','填卡片：点「查看本节待填卡片」，按提示完成本轮量表。'));how.append(el('li','看变化：用「查看状态趋势」「阶段对照」查看分数变化。'));how.append(el('li','收尾：全部完成后，用「确认结案」结束本周期。'));if(role==='visitor'){how.replaceChildren(el('li','填卡片：点「查看本节待填卡片」，完成本轮量表。'),el('li','结束后按提示填写随访卡片。'));}g.append(how);const close=el('button','知道了');close.type='button';close.onclick=()=>{sessionStorage.setItem(cycleKey,'1');g.remove();};g.append(close);main.append(g);}
}
async function consent(scope){const d=await api('/v1/xg/me/consent?scope='+scope);clear('知情说明');button('返回周期',()=>cycle(activeCase));if(!d.required_document)throw new Error('说明尚未发布');main.append(el('h2',d.required_document.title),el('p',d.required_document.content,'consent'));const check=field('我已阅读并同意','checkbox');check.checked=false;const request=crypto.randomUUID();button('确认同意',async()=>{if(!check.checked)throw new Error('请阅读说明并主动勾选同意');await api('/v1/xg/me/consent',{scope,version:d.required_version,document_hash:d.required_document.content_hash,agreed:true,channel:'web',client_event_id:request,expected_revision:d.revision});await cycle(activeCase);});if(d.agreed)button('撤回此用途的同意',async()=>{if(!await window.XPG_CONFIRM('确认撤回？相关新作答将暂停，历史记录仍保留。','确认撤回'))return;await api('/v1/xg/me/consent',{scope,version:d.required_version,document_hash:d.required_document.content_hash,agreed:false,channel:'web',client_event_id:crypto.randomUUID(),expected_revision:d.revision});await cycle(activeCase);});}
async function form(prompt){const draftKey='xpg_v2_draft_'+(visitorAccount()?visitorAccount().visitor_id+'_':'')+[prompt.match_id,prompt.scale_code,prompt.session_no,prompt.follow_round||''].join('_');let draft;try{draft=JSON.parse(sessionStorage.getItem(draftKey)||'null');}catch{}if(!draft){draft={client_event_id:crypto.randomUUID(),request_id:crypto.randomUUID(),answers:{}};sessionStorage.setItem(draftKey,JSON.stringify(draft));}const {client_event_id,request_id}=draft;const d=await api('/v1/xg/events/start',{...prompt,due_at:undefined,client_event_id,request_id});if(!d.form){sessionStorage.removeItem(draftKey);throw new Error('此卡片已处理或过期，请刷新记录后重试');}clear(d.form.name);main.append(el('p',d.form.intro_text||''));const f=el('form'),inputs=[];main.append(f);const start=Date.parse(d.started_at)||Date.now();for(const item of d.form.items){const section=el('fieldset');section.append(el('legend',item.text||item.label||item.code));f.append(section);if(!item.applicable){section.append(el('p',item.not_applicable_reason||'本次不适用'));continue;}let input;if(item.item_type==='single_choice'){input=el('select');input.append(new Option('请选择',''));for(const o of item.options)input.append(new Option(o.label||o.text||String(o.value),String(o.value)));}else if(item.item_type==='text'){input=el('textarea');input.maxLength=item.validation.max_length;}else{input=el('input');input.type='number';input.min=item.validation.min;input.max=item.validation.max;input.step='1';input.placeholder='请选择 '+input.min+'–'+input.max;section.append(el('p',(item.anchor_low||'')+' — '+(item.anchor_high||'')));}input.required=item.required;if(Object.hasOwn(draft.answers,item.code))input.value=String(draft.answers[item.code]);input.oninput=()=>{draft.answers[item.code]=input.value;sessionStorage.setItem(draftKey,JSON.stringify(draft));};input.setAttribute('aria-label',item.label||item.text||item.code);section.append(input);inputs.push({item,input});}
 let pending=draft.pending||null,submitId=null;const submit=el('button','提交记录');submit.type='submit';f.append(submit);f.onsubmit=async e=>{e.preventDefault();if(!f.reportValidity())return;submit.disabled=true;try{const answers=Object.fromEntries(inputs.map(({item,input})=>[item.code,item.item_type==='text'?input.value:item.item_type==='single_choice'?item.options.find(o=>String(o.value)===input.value).value:Number(input.value)]));const serialized=JSON.stringify(answers);if(!pending||pending.serialized!==serialized){submitId=crypto.randomUUID();pending={serialized,body:{...prompt,due_at:undefined,event_id:d.event_id,client_event_id,answers,duration_ms:Date.now()-start,request_id:submitId}};draft.pending=pending;sessionStorage.setItem(draftKey,JSON.stringify(draft));}const r=await api('/v1/xg/events',pending.body);if(r.error)throw new Error(r.error.message);sessionStorage.removeItem(draftKey);clear('已保存');main.append(el('p',r.visitor_view?.message||'记录已保存。'));button('返回周期',()=>cycle(activeCase));}catch(err){error(err.message);}finally{submit.disabled=false;}};
 button('放弃本次填写',async()=>{if(!await window.XPG_CONFIRM('确认放弃本次填写？尚未提交的答案不会保存。','确认放弃'))return;await api('/v1/xg/events/abandon',{match_id:prompt.match_id,event_id:d.event_id,reason:'user_exit',request_id:crypto.randomUUID()});sessionStorage.removeItem(draftKey);await cycle(activeCase);});
}
async function caseConfig(m){const d=await api('/v1/xg/portal/case-config?match_id='+encodeURIComponent(m.match_id));clear('关注点与选修题');button('返回周期',()=>cycle(m));main.append(el('p','由咨询师人工维护，修改只影响之后开始的新卡片。'));const focus=field('当前关注点（可留空）','textarea');focus.value=d.focus_text||'';const optional=field('启用选修题','checkbox');optional.checked=d.optional_enabled;button('保存配置',async()=>{await api('/v1/xg/portal/case-config',{match_id:m.match_id,focus_text:focus.value.trim()||null,optional_enabled:optional.checked,expected_revision:d.revision});await cycle(m);});}
async function messages(){clear('站内消息');button('返回档案',home);const data=await api('/v1/xg/messages');if(!data.messages.length)main.append(el('p','暂无站内消息。'));for(const m of data.messages){const c=card(m.title);c.append(el('p',m.body));if(!m.read_at)button('标为已读',async()=>{await api('/v1/xg/messages/'+m.message_id+'/read',{});await messages();},c);}}
async function inbox(m){clear('提醒与复核');button('返回周期',()=>cycle(m));const d=await api('/v1/xg/counselor/inbox?match_id='+encodeURIComponent(m.match_id)+'&status=all');if(!d.items.length)main.append(el('p','暂无当前可见的提醒。'));for(const item of d.items){const c=card(item.title||'复核提示');renderData(item,c);if(role!=='counselor'||item.status==='closed')continue;const note=field('复核记录','textarea',c);button('确认已查看',async()=>{await api('/v1/xg/alerts/'+item.alert_id+'/ack',{match_id:m.match_id,expected_revision:item.action_revision,note:note.value});await inbox(m);},c);if(item.cst?.enabled){const phone=field('已完成所需电话跟进','checkbox',c);phone.checked=item.phone_followup_done;button(item.cst_step>=3?'完成复核':'完成复核第 '+(item.cst_step+1)+' 步',async()=>{await api('/v1/xg/alerts/'+item.alert_id+'/cst',{match_id:m.match_id,expected_revision:item.action_revision,note:note.value,cst_step:Math.min(3,item.cst_step+1),close:item.cst_step>=3,phone_followup_done:phone.checked});await inbox(m);},c);}}}
async function switches(m){const path=m?'/v1/xg/case-switch':'/v1/xg/admin/rollout',d=await api(path+(m?'?match_id='+encodeURIComponent(m.match_id):''));clear(m?'个案提醒设置':'全局采集与提醒设置');button('返回',()=>m?cycle(m):home());main.append(el('p','外部通知与大模型（LLM）能力仍关闭；这里的提醒开关只控制系统内的展示与复核。'));
if(!m){const pc=card('循证追踪（四评）功能阶段');pc.append(el('p','第一阶段：仅开放匹配供需，循证四评填写与趋势对照对真实来访/咨询师暂不开放（demo 与管理员保留完整功能）。第二阶段：全量开放四评。'));const radios=el('div');for(const [val,label] of [['phase1','第一阶段 · 仅匹配供需'],['phase2','第二阶段 · 全量开放']]){const lab=el('label');const r=el('input');r.type='radio';r.name='xunzheng_phase';r.value=val;r.checked=(d.xunzheng_phase||'phase2')===val;r.style.cssText='display:inline-block;width:auto;margin-right:6px';lab.append(r,label);radios.append(lab);}pc.append(radios);pc.querySelectorAll('input[type=radio]').forEach(r=>r.style.width='auto');}
const flags=m?['enable_reminder','enable_cst']:['enable_reminder','enable_cst','emergency_stop','collection_paused'],inputs={};for(const k of flags){inputs[k]=field({enable_reminder:'显示过程提醒',enable_cst:'开放复核步骤',emergency_stop:'暂停过程提醒（安全线保留）',collection_paused:'暂停开始新的作答'}[k],'checkbox');inputs[k].checked=d[k];}const reason=field('变更原因','textarea');button('保存设置',async()=>{const body={...(m?{match_id:m.match_id}:{}),expected_revision:d.revision,reason:reason.value,...Object.fromEntries(flags.map(k=>[k,inputs[k].checked]))};if(!m){const sel=document.querySelector('input[name=xunzheng_phase]:checked');if(sel)body.xunzheng_phase=sel.value;}await api(path,body);await switches(m);});}
async function stats(){clear('运营统计');button('返回档案',home);const from=field('开始日期','date'),to=field('结束日期','date');from.value=new Date(Date.now()-30*86400000).toISOString().slice(0,10);to.value=new Date().toISOString().slice(0,10);button('查询',async()=>{renderData(await api('/v1/xg/admin/stats?'+new URLSearchParams({from:from.value,to:to.value})),card('统计结果（小样本按权限隐藏）'));});}

if(!q.get('role')&&!(page==='portal.html'&&(visitorAccount()||officialVisitorToken()))){if(sessionStorage.getItem('xiaopingu_admin_token')||localStorage.getItem('xiaopingu_admin_token'))role='admin';else if(localStorage.getItem('xiaopingu_counselor_token'))role='counselor';}
try{token=(role==='visitor' && (officialVisitorToken()||visitorAccount()?.token))||(role==='admin'?sessionStorage:localStorage).getItem(key())||'';if(role==='visitor'&&!token){const credential=localStorage.getItem('xpg_v2_visitor_credential');if(credential){const d=await api('/auth/visitor-receipt',{credential});saveToken(d.token);}}if(token)await home();else await login();}catch(e){token='';await login();error(e.message);}
})();
