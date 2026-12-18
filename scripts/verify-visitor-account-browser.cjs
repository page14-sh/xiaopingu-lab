// Run against synthetic in-memory data only. Unrelated outbound requests are blocked.
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');
const {fixture} = require('./fixtures/v2-portal.cjs');
const {createRequestHandler} = require('../cloudrun/xiaopingu-api/app');

async function run() {
  const f = await fixture(), root = path.resolve(__dirname,'../legacy-web');
  const api = createRequestHandler({store:f.store,portalEnabled:true,sessionSecret:randomUUID()});
  let origin;
  const server = http.createServer((req,res)=>{
    const u = new URL(req.url,origin);
    if (u.pathname.startsWith('/api/')) { req.url=req.url.slice(4); return api(req,res); }
    const file = path.resolve(root,'.'+(u.pathname==='/'?'/index.html':u.pathname));
    if (!file.startsWith(root+'/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);res.end();return;
    }
    const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.jpg':'image/jpeg'};
    const type=mime[path.extname(file)];
    let body=fs.readFileSync(file);
    if(type!=='image/jpeg')body=body.toString().replaceAll('https://xiaopingu-assessment-308810-6-1300577165.sh.run.tcloudbase.com',origin+'/api');
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});res.end(body);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  const password='synthetic-only-password',username='演示来访者01',errors=[];
  let browser;
  async function page(width) {
    const context=await browser.newContext({viewport:{width,height:845}});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const tab=await context.newPage();
    tab.setDefaultTimeout(5500);
    tab.on('pageerror',e=>errors.push(e.message));
    await tab.goto(origin+'/');
    return tab;
  }
  async function fill(tab,user,pass) {
    await tab.locator('#visitor-name').fill(user);
    await tab.locator('#visitor-password').fill(pass);
  }
  async function screen(tab,label) {
    assert.equal(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if (process.env.XPG_VISITOR_SCREEN_DIR) await tab.screenshot({path:path.join(process.env.XPG_VISITOR_SCREEN_DIR,label+'.png')});
  }
  try {
    browser=await chromium.launch({headless:true,...(process.env.XPG_CHROMIUM_PATH?{executablePath:process.env.XPG_CHROMIUM_PATH}:{})});
    // Hold the login script while parsing HTML. The CTA must never appear interactive
    // until the form handlers are ready, even over a slow connection.
    const slow=await page(390);
    let release;
    const waiting=new Promise(resolve=>{release=resolve;});
    await slow.route('**/assets/visitor-account.js*',async route=>{await waiting;await route.continue();});
    const navigation=slow.reload();
    await slow.waitForEvent('request',{predicate:req=>req.url().includes('/assets/visitor-account.js')});
    assert.equal(await slow.locator('.visitor-start').isDisabled(),true);
    assert.equal(await slow.locator('[data-visitor=register]').isDisabled(),true);
    release();
    await navigation;
    await slow.locator('.visitor-start').click();
    await slow.getByRole('heading',{name:'来访者登录'}).waitFor();
    await slow.context().close();
    const mobile=await page(390);
    await screen(mobile,'home');
    await mobile.getByRole('button',{name:/开始匹配评估/}).click();
    const modal=mobile.getByRole('dialog');
    await modal.getByRole('heading',{name:'来访者登录'}).waitFor();
    assert.equal(await mobile.locator('#main-app').isVisible(),false);
    await modal.getByRole('button',{name:'注册',exact:true}).click();
    await screen(mobile,'registration');
    await fill(mobile,username,password);
    await mobile.locator('#visitor-repeat').fill('different');
    await modal.locator('[type=submit]').click();
    await modal.getByText('两次输入的密码不一致。').waitFor();
    await mobile.locator('#visitor-repeat').fill(password);
    await modal.locator('[type=submit]').click();
    await mobile.locator('#gate_question_card').waitFor();
    assert.equal(await mobile.locator('#showcase').isVisible(),false);
    const id=await mobile.evaluate(async()=>{
      const data=await saveAssessment({id:crypto.randomUUID(),visitor_name:'仅本账号可见',crisis_level:'safe'});
      if(!data) throw new Error('intake failed');
      return data.id;
    });
    assert.equal((await f.source.get('assessments',id)).migration_access,'account');
    await mobile.goto(origin+'/');
    await mobile.locator('#visitor-signed a').click();
    await mobile.locator('#visitor-list a').click();
    await mobile.locator('#basic').getByText('仅本账号可见').waitFor();
    const address=mobile.url();
    await mobile.getByText('全部记录',{exact:true}).click();
    await mobile.getByRole('button',{name:'退出登录'}).click();
    await mobile.locator('[data-visitor=register]').waitFor();
    await mobile.goto(address);
    await mobile.locator('#gate').waitFor();
    assert.ok(!(await mobile.locator('body').innerText()).includes('仅本账号可见'));
    const pc=await page(1280);
    await pc.locator('[data-visitor=login]').click();
    await screen(pc,'login');
    await fill(pc,username,'wrong-password');
    await pc.locator('.visitor-submit').click();
    await pc.getByText('用户名或密码不正确。',{exact:true}).waitFor();
    await fill(pc,username,password);
    await pc.locator('.visitor-submit').click();
    await pc.locator('#visitor-signed a').click();
    await pc.locator('#visitor-list a').click();
    await pc.locator('#basic').getByText('仅本账号可见').waitFor();
    await pc.getByRole('button',{name:'查看我的咨询档案 →'}).click();
    await pc.getByRole('heading',{name:'我的咨询档案'}).waitFor();
    await pc.getByText('退出登录',{exact:true}).click();
    await pc.locator('[data-visitor=register]').click();
    await fill(pc,'不同来访者',password);
    await pc.locator('#visitor-repeat').fill(password);
    await pc.locator('.visitor-submit').click();
    await pc.locator('#visitor-signed a').click();
    await pc.getByText(/还没有评估记录/).waitFor();
    await pc.goto(address);
    await pc.locator('#gate').waitFor();
    assert.ok(!(await pc.locator('body').innerText()).includes('仅本账号可见'));
    assert.deepEqual(errors,[]);
    console.log('PASS: homepage, mobile signup, password confirmation, start, save, logout, desktop login, history, portal, account isolation');
  } finally {
    if(browser)await browser.close();
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
}
run().catch(err=>{console.error(err.message);process.exitCode=1;});
