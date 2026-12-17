// Browser smoke with synthetic data and an intercepted WeChat authorization redirect.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { chromium } = require('playwright');
const { fixture } = require('./fixtures/v2-portal.cjs');
const { createRequestHandler } = require('../cloudrun/xiaopingu-api/app');
const site = 'https://www.xpgpsy.com';
const root = path.resolve(__dirname, '../legacy-web');

async function main() {
  const { store } = await fixture();
  const appid = 'wx0123456789abcdef';
  const server = createRequestHandler({ store, portalEnabled:true, sessionSecret:'local-browser-fixture',
    officialOAuthProvider: { appId:async()=>appid, openid:async()=> 'browser-fixture' } });
  const browser = await chromium.launch({ headless:true, ...(process.env.XPG_CHROMIUM_PATH ? {executablePath:process.env.XPG_CHROMIUM_PATH} : {}) });
  try {
    const page = await browser.newPage({ userAgent:'MicroMessenger/8.0 (local synthetic smoke)' });
    page.setDefaultTimeout(8000);
    let cancel = false;
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === 'https://open.weixin.qq.com' && url.pathname === '/connect/oauth2/authorize') {
        const back = new URL(url.searchParams.get('redirect_uri'));
        back.searchParams.set('state',url.searchParams.get('state'));
        if (!cancel) back.searchParams.set('code','synthetic-code');
        return route.fulfill({status:302,headers:{Location:back.href},body:''});
      }
      if (url.origin !== site) return route.abort();
      if (url.pathname.startsWith('/api/')) {
        const body = request.postDataBuffer();
        const req = Object.assign(Readable.from(body ? [body] : []),{method:request.method(),url:url.pathname.slice(4)+url.search,headers:request.headers()});
        let status, output;
        await server(req,{setHeader(){},writeHead(n){status=n;},end(data){output=data;}});
        return route.fulfill({status,body:output,contentType:'application/json'});
      }
      const file = path.resolve(root, '.' + url.pathname);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.fulfill({status:404,body:''});
      let data = fs.readFileSync(file);
      if (file.endsWith('supabase-config.js')) data = data.toString().replace(/url: '[^']+'/, "url: '"+site+"/api'");
      const mime = {'.js':'application/javascript','.css':'text/css','.jpg':'image/jpeg'};
      return route.fulfill({body:data,contentType:mime[path.extname(file)] || 'text/html'});
    });
    await page.goto(site+'/wechat.html');
    assert.equal(await page.locator('img').evaluate(img=>img.naturalWidth),258);
    await page.getByRole('link',{name:/已在微信中/}).click();
    await page.getByText(/已通过微信登录/).waitFor();
    await page.locator('#official-new').click();
    await page.waitForURL('**/index.html?from=official');
    await page.waitForFunction(()=>document.getElementById('showcase').classList.contains('hidden'));
    const id = await page.evaluate(async()=>{
      const data = await saveAssessment({id:crypto.randomUUID(),visitor_name:'合成网页测试',crisis_level:'safe'});
      if (!data) throw new Error('保存失败');
      return data.id;
    });
    await page.goto(site+'/my-assessment.html');
    await page.locator('#official-list a').click();
    await page.locator('#basic').getByText('合成网页测试').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('aid'),id);
    cancel = true;
    await page.goto(site+'/my-assessment.html');
    await page.getByText(/微信授权已取消/).waitFor();
    assert.equal(new URL(page.url()).search,'');
    await page.getByRole('link',{name:'用原评估号查看旧报告'}).click();
    await page.getByText('凭评估号进入').waitFor();
    assert.deepEqual(pageErrors,[]);
    console.log('PASS: QR entry, OAuth callback, new and returning visitor, report, cancellation and legacy access');
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
