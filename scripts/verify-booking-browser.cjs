// Run with Playwright on NODE_PATH. Synthetic data only; all non-loopback requests are blocked.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { chromium } = require('playwright');
const { fixture } = require('./fixtures/v2-portal.cjs');
const { createRequestHandler } = require('../cloudrun/xiaopingu-api/app');
const { COLLECTIONS: C } = require('../cloudrun/xiaopingu-api/assessment/model');

async function main() {
  const f = await fixture();
  const receipt = 'xpg2_' + randomBytes(32).toString('base64url');
  const aid = randomUUID();
  await f.store.portal.createIntake({ id: aid, view_token: aid, client_claim_secret: receipt, crisis_level: 'safe' });
  const root = path.resolve(__dirname, '../legacy-web');
  const api = createRequestHandler({ store:f.store, portalEnabled:true, sessionSecret:randomUUID() });
  let origin;
  const server = http.createServer((req,res) => {
    const url = new URL(req.url, origin);
    if (url.pathname.startsWith('/api/')) { req.url = req.url.slice(4); return api(req,res); }
    const file = path.resolve(root,'.'+url.pathname);
    if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    const type = {'.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg'}[path.extname(file)] || 'text/html';
    let data = fs.readFileSync(file);
    if (type!=='image/jpeg') data = data.toString().replaceAll('https://xiaopingu-assessment-308810-6-1300577165.sh.run.tcloudbase.com', origin+'/api');
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'}); res.end(data);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  const errors = [];
  let browser;
  try {
    browser = await chromium.launch({headless:true,...(process.env.XPG_CHROMIUM_PATH ? {executablePath:process.env.XPG_CHROMIUM_PATH} : {})});
    async function open(width) {
      const ctx = await browser.newContext({viewport:{width,height:880},timezoneId:'Asia/Shanghai'});
      ctx.setDefaultTimeout(6500);
      await ctx.route('**/*', route => new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
      const page = await ctx.newPage();
      page.on('pageerror', e=>errors.push(e.message));
      return page;
    }
    const visitor = await open(390), counselor = await open(1280);
    const auth = await counselor.request.post(origin+'/api/auth/counselor',{data:{credential:'synthetic-counselor-only'}});
    assert.equal(auth.status(),200);
    await counselor.addInitScript(token=>localStorage.setItem('xiaopingu_counselor_token',token),(await auth.json()).token);
    const visit = await visitor.request.post(origin+'/api/auth/visitor-receipt',{data:{credential:receipt}});
    assert.equal(visit.status(),200);
    await visitor.addInitScript(({receipt,aid})=>{
      localStorage.setItem('xpg_v2_visitor_credential',receipt);
      localStorage.setItem('xiaopingu_assessment_id',aid);
    },{receipt,aid});
    const url=origin+'/my-assessment.html?aid='+aid+'#booking';
    const book=visitor.locator('#booking');
    await visitor.goto(origin+'/index.html');
    await visitor.evaluate(({token,cid})=>{
      localStorage.setItem('xpg_v2_visitor_token',token);
      openMatchApply(cid,'合成咨询师');
    },{ token:(await visit.json()).token,cid:f.cid });
    await visitor.locator('#apply-name').fill('模拟来访者');
    await visitor.locator('#apply-contact').fill('synthetic@example.invalid');
    await visitor.locator('#btn-submit-match').click();
    await visitor.getByRole('button',{name:'选择预约时间',exact:true}).waitFor();
    // Exercise session renewal after the successful application.
    await visitor.evaluate(()=>localStorage.removeItem('xpg_v2_visitor_token'));
    await visitor.getByRole('button',{name:'选择预约时间',exact:true}).click();
    await visitor.waitForURL(url);
    await book.getByText(/未来 7 天暂无/).waitFor();
    console.log('empty calendar passed');
    await counselor.goto(origin+'/counselor.html?panel=1');
    await counselor.getByText('等待来访者选择预约时间').first().waitFor();
    await counselor.locator('#tab-calendar').click();
    const tomorrow = new Date(Date.now()+32*3600000).toISOString().slice(0,10);
    await counselor.locator('#calendar-week').waitFor();
    const update = counselor.waitForResponse(r=>r.url().includes('appointments/availability'));
    await counselor.locator('#calendar-week').fill(tomorrow);
    await update;
    await counselor.locator('#calendar-start').fill(tomorrow+'T13:00');
    await counselor.locator('#calendar-end').fill(tomorrow+'T13:50');
    await counselor.getByText('添加时段',{exact:true}).click();
    const saving = counselor.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('appointments/availability'));
    await counselor.getByText('保存本周日历',{exact:true}).click();
    assert.equal((await saving).status(),200);
    const accept = (page,name)=>page.getByRole('dialog').getByRole('button',{name,exact:true}).click();
    async function choose() {
      await book.locator('.booking-slot').first().click();
      await book.getByRole('button',{name:'提交预约'}).click();
      await accept(visitor,'确认预约');
      await book.getByText('等待咨询师确认',{exact:true}).waitFor();
    }
    await visitor.reload();
    await book.locator('.booking-slot').first().waitFor();
    assert.equal(await book.getByText('提交预约').isDisabled(),true);
    assert.equal(await visitor.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if (process.env.XPG_BOOKING_SCREEN) await book.screenshot({path:process.env.XPG_BOOKING_SCREEN});
    await choose();
    await book.getByText('取消预约',{exact:true}).click();
    await accept(visitor,'确认取消预约');
    await book.locator('.booking-slot').first().waitFor();
    await choose();
    console.log('slot publication, visitor request, cancellation and rebooking passed');
    await counselor.reload();
    await counselor.getByText(/预约时间 · .*13:00–13:50/).waitFor();
    await counselor.getByRole('button',{name:/确认预约与匹配/}).click();
    await accept(counselor,'确认预约');
    await counselor.getByText(/双方已确认预约/).first().waitFor();
    await visitor.reload();
    await book.getByText('双方已确认',{exact:true}).waitFor();
    const current=await f.source.get('assessments',aid);
    assert.equal(current.match_request_status,'approved');
    assert.ok(current.match_id);
    const appt=await f.source.get(C.appointments,current.appointment_id);
    assert.equal(appt.match_id,current.match_id);
    const stranger=await open(390);
    await stranger.goto(url);
    await stranger.getByText('使用填写凭证登录',{exact:true}).waitFor();
    assert.equal(await stranger.locator('.booking-summary').count(),0);
    // Advance only the in-memory appointment into the feedback window.
    await f.source.transaction(tx=>tx.put(C.appointments,appt.appointment_id,{...appt,
      start_at:new Date(Date.now()-7200000).toISOString(),end_at:new Date(Date.now()-3600000).toISOString()}));
    await visitor.reload();
    await book.getByLabel(/实际支付金额/).fill('0.29');
    await book.getByText('提交反馈',{exact:true}).click();
    await accept(visitor,'确认提交');
    await book.getByText(/等待咨询师反馈/).waitFor();
    await counselor.locator('#tab-calendar').click();
    await counselor.locator('#feedback-amount-'+appt.appointment_id).fill('0.29');
    await counselor.getByText('提交反馈',{exact:true}).click();
    await counselor.getByText('反馈已提交',{exact:true}).waitFor();
    await visitor.reload();
    await book.locator('summary').click();
    await book.getByText(/已完成/).waitFor();
    assert.equal((await f.source.get(C.appointments,appt.appointment_id)).status,'completed');
    assert.deepEqual(errors,[]);
    console.log('counselor confirmation, cycle creation, read-only link, bilateral feedback and history passed; zero page errors');
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
