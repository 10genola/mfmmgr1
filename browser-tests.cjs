// Optional full-page tests: requires Playwright and its Chromium browser.
// Every browser request is intercepted. Google and PayPal are simulated;
// no registrations, credentials, or payments reach an external service.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const harness = fs.readFileSync(path.join(__dirname, 'payment-tests.cjs'), 'utf8').split('let passed = 0;')[0];
const box = {exports:{}};
vm.runInNewContext(harness + '\nmodule.exports = {fixture, C, token};', {require, __dirname, module:box, console});
const {fixture, C, token} = box.exports;
const origin = 'https://mfm-registration.test/';
const screenshotPhone = '347-636-1866';

async function openForm(browser, options = {}) {
  const f = options.fixture || fixture();
  const context = await browser.newContext({viewport:{width:390, height:844}, serviceWorkers:'block'});
  const requests = [], errors = [], dialogs = [], paypalRequests = [];
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(origin).origin && url.pathname === '/') return route.fulfill({contentType:'text/html', body:html});
    if (url.hostname === 'paypal.com' || url.hostname.endsWith('.paypal.com')) {
      paypalRequests.push(url.href);
      return route.abort();
    }
    if (url.hostname === 'script.google.com' && route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      requests.push(payload);
      const result = f.ctx.doPost({postData:{contents:JSON.stringify(payload)}});
      if (options.legacyBackend && result.ok) {
        Object.assign(result, {paymentVersion:2, registrationAmount:'200.00', checkoutAmount:'204.47'});
        delete result.zelleScreenshotPhone;
      }
      if (options.mismatchedZelleQuote && payload.action === 'selectZelle' && result.ok) {
        result.registrationAmount = '200.00';
      }
      if (options.loseZelleSelection && payload.action==='selectZelle') {options.loseZelleSelection=false;return route.abort();}
      if (options.loseZelleReport && payload.action==='zellePayment') {options.loseZelleReport=false;return route.abort();}
      if (options.loseSave && payload.action === 'register') { options.loseSave = false; return route.abort(); }
      return route.fulfill({contentType:'application/json', headers:{'Access-Control-Allow-Origin':'*'}, body:JSON.stringify(result)});
    }
    // Fonts and all other external URLs are disabled in this test.
    return route.fulfill({status:200, body:''});
  });
  await page.goto(origin);
  return {page, context, f, requests, errors, dialogs, paypalRequests};
}
async function fillForm(page, email = 'parent@example.com', activity = 'Climbing Towers') {
  await page.locator('#firstName').fill('One');
  await page.locator('#lastName').fill('Camper');
  await page.locator('#email').fill(email);
  await page.locator('#phone').fill('+1 (212) 555-1234');
  for (const id of ['gFemale','sM','coordYes','wYes']) await page.locator('label[for="' + id + '"]').click();
  if (activity) await page.getByRole('radio',{name:activity,exact:true}).check();
  await page.locator('#grade').selectOption('8th');
  await page.locator('#state').selectOption('New York');
  await page.locator('#pastor').selectOption({index:1});
}
async function save(page) {
  await page.locator('#regForm button[type="submit"]').click();
  await page.locator('#success-msg').waitFor({state:'visible'});
}
async function resumeSaved(page, registration = 1) {
  const id = registration.toString(16).padStart(32,'0');
  await page.evaluate(({id,token}) => sessionStorage.setItem('mfm-registration:' + id, token),
    {id, token:token(registration)});
  await page.goto(origin + '?registration=' + id);
}
async function row(f) { return f.rows.find((r, i) => i > 0 && r[C.hash]); }
async function run() {
  const browser = await chromium.launch({headless:true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {})});
  let passed = 0;
  async function test(name, fn) {
    const contexts = [];
    const open = async options => { const form = await openForm(browser, options); contexts.push(form); return form; };
    try {
      await fn(open);
      for (const form of contexts) {
        assert.deepEqual(form.errors, [], 'no uncaught page errors');
        assert.deepEqual(form.paypalRequests, [], 'the public page must not load PayPal');
      }
      passed++; console.log('PASS browser: ' + name);
    } finally { for (const form of contexts) await form.context.close(); }
  }
  try {
    await test('page structure, local logo, mobile layout, and empty-form validation', async open => {
      const {page, requests} = await open();
      const layout = await page.evaluate(() => ({
        uniqueIds:new Set([...document.querySelectorAll('[id]')].map(e => e.id)).size,
        ids:document.querySelectorAll('[id]').length,
        missingLabels:[...document.querySelectorAll('label[for]')].filter(e => !document.getElementById(e.htmlFor)).length,
        logo:document.querySelector('.hero-logo').naturalWidth,
        overflow:document.documentElement.scrollWidth > innerWidth
      }));
      assert.equal(layout.uniqueIds, layout.ids); assert.equal(layout.missingLabels, 0);
      assert(layout.logo > 0); assert.equal(layout.overflow, false);
      assert.equal(await page.locator('.waiver-block').count(), 1);
      assert.equal(await page.locator('input[name="release"]').count(), 0);
      await page.locator('#regForm button[type="submit"]').click();
      assert.equal(requests.length, 0);
      assert.equal(await page.locator('#val-summary').isVisible(), true);
      assert.equal(await page.locator('#success-msg').isVisible(), false);
    });
    await test('waiver No cannot proceed; changing it to Yes saves an explicit confirmation', async open => {
      const {page, f, requests} = await open(); await fillForm(page);
      await page.locator('label[for="wNo"]').click();
      await page.locator('#regForm button[type="submit"]').click();
      assert.equal(requests.length, 0);
      assert.equal(await page.locator('#err-waiver').isVisible(), true);
      assert.equal(await page.locator('#success-msg').isVisible(), false);
      await page.locator('label[for="wYes"]').click();
      assert.equal(await page.locator('#err-waiver').isVisible(), false);
      await save(page);
      assert.equal((await row(f))[11], 'Yes'); assert.equal((await row(f))[12], 'Yes');
    });
    await test('all required radio groups can be selected with a keyboard', async open => {
      const {page} = await open();
      await page.locator('#phone').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.name), 'gender');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.locator('input[name="gender"]:checked').count(), 1);
      for (const name of ['shirt','coordinator','activity','waiver']) {
        await page.locator('input[name="' + name + '"]').first().focus();
        assert.equal(await page.evaluate(() => document.activeElement.name), name);
        await page.keyboard.press('Space');
        assert.equal(await page.locator('input[name="' + name + '"]:checked').count(), 1);
      }
    });
    await test('outdoor activities require exactly one selection and accept Not Interested', async open => {
      const {page,f,requests}=await open();await fillForm(page,undefined,'');
      const options = ['Climbing Towers','Pedal Carts','Archery','Giant Swing','Rappelling','Giant Ladder','Axe Throwing','Not Interested'];
      const activities = page.getByRole('group',{name:'Outdoor Activities',exact:true});
      const radios = activities.getByRole('radio');
      assert.equal(await radios.count(),options.length);
      for (const option of options) {
        assert.equal(await activities.getByRole('radio',{name:option,exact:true}).count(),1);
      }
      assert.equal(await activities.evaluate(el => getComputedStyle(el).borderTopWidth),'0px');
      assert.equal(await activities.locator('.activities-options').evaluate(el => getComputedStyle(el).display),'grid');
      await page.locator('#regForm button[type="submit"]').click();
      assert.equal(requests.length,0);
      assert.equal(await page.locator('#err-activity').isVisible(),true);
      assert.equal(await page.evaluate(() => document.activeElement.value),'Climbing Towers');
      await activities.getByText('Climbing Towers',{exact:true}).click();
      await page.keyboard.press('ArrowRight');
      assert.equal(await activities.getByRole('radio',{name:'Pedal Carts',exact:true}).isChecked(),true);
      assert.equal(await activities.getByRole('radio',{checked:true}).count(),1);
      assert.equal(await page.locator('#err-activity').isVisible(),false);
      await save(page);
      assert.equal(requests[0].activity,'Pedal Carts');
      assert.equal(Object.hasOwn(requests[0],'activities'),false);
      assert.equal(Object.hasOwn(requests[0],'sports'),false);
      assert.equal((await row(f))[13],'Pedal Carts');
      await page.goto(origin);await fillForm(page,undefined,'Not Interested');
      await save(page);
      assert.equal(requests.at(-1).activity,'Not Interested');
      assert.equal(f.rows[2][13],'Not Interested');
    });
    await test('phone input limits typing and pasted numbers to ten digits, preserving US autofill', async open => {
      const {page} = await open();
      await page.locator('#phone').fill('+1 (212) 555-1234');
      assert.equal((await page.locator('#phone').inputValue()).replace(/\D/g, ''), '2125551234');
      await page.locator('#phone').fill('212555123456');
      assert.equal((await page.locator('#phone').inputValue()).replace(/\D/g, ''), '2125551234');
      await page.locator('#phone').fill('');
      await page.locator('#phone').pressSequentially('212555123456');
      assert.equal(await page.locator('#phone').inputValue(), '(212) 555-1234');
    });
    await test('an existing approved PayPal order is reconciled once when resuming', async open => {
      const f = fixture();
      f.register(); f.create(); f.order().status = 'APPROVED';
      const {page,requests} = await open({fixture:f});
      await resumeSaved(page);
      await page.getByRole('heading',{name:'Registration confirmed',exact:true}).waitFor();
      assert.equal(f.row()[C.status], 'Paid');
      assert.match(await page.locator('#payment-status').textContent(), /Payment verified: \$204\.47/);
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).isVisible(), false);
      await page.reload();
      await page.getByRole('heading',{name:'Registration confirmed',exact:true}).waitFor();
      assert.equal(f.rows.length, 2); assert.equal(f.count('capture'), 1);
      assert.deepEqual(requests.map(r => r.action), ['status','status']);
    });
    await test('an existing coordinator report still displays as awaiting verification', async open => {
      const f = fixture();
      f.register(); f.row()[C.status] = 'Coordinator';
      const {page} = await open({fixture:f});
      await resumeSaved(page);
      await page.getByText('Awaiting coordinator verification', {exact:true}).waitFor();
      await page.reload(); await page.getByText('Awaiting coordinator verification', {exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).isVisible(), false);
      assert.equal(f.row()[C.status], 'Coordinator');
      assert.equal(f.count('capture'), 0);
    });
    await test('save-response loss retries the same registration and accepts a corrected email', async open => {
      const form = await open({loseSave:true}); const {page, f} = form;
      await fillForm(page, 'typo@example.com');
      await page.locator('#regForm button[type="submit"]').click();
      await page.waitForFunction(() => !document.querySelector('#regForm button[type="submit"]').disabled);
      assert.equal(form.dialogs.length, 1); assert.equal(f.rows.length, 2);
      const id = (await row(f))[C.id];
      await page.locator('#email').fill('correct@example.com'); await save(page);
      assert.equal(f.rows.length, 2); assert.equal((await row(f))[C.id], id);
      assert.equal((await row(f))[3], 'correct@example.com');
    });
    await test('separate registration sessions can share an email without sharing a payment', async open => {
      const f = fixture();
      for (let i = 0; i < 2; i++) { const {page} = await open({fixture:f}); await fillForm(page); await save(page); }
      assert.equal(f.rows.length, 3); assert.notEqual(f.rows[1][C.id], f.rows[2][C.id]);
      assert.notEqual(f.rows[1][C.hash], f.rows[2][C.hash]); assert.equal(f.orders.size, 0);
    });
    await test('opening the main URL starts a fresh form without checking or capturing the earlier submission', async open => {
      const f = fixture();
      const first = f.register(); f.create();
      const {page,requests}=await open({fixture:f});
      await resumeSaved(page);
      await page.getByText('Registration reference: '+first.registrationId,{exact:true}).waitFor();
      const firstURL=page.url(), firstToken=requests[0].token;
      f.order().status='APPROVED';
      const count=requests.length;
      await page.goto(origin);
      assert.equal(await page.locator('#regForm').isVisible(),true);
      assert.equal(await page.locator('#success-msg').isVisible(),false);
      assert.equal(await page.locator('#firstName').inputValue(),'');
      assert.equal(requests.length,count);assert.equal(f.count('capture'),0);
      await fillForm(page);await save(page);
      assert.notEqual(page.url(),firstURL);assert.notEqual(requests.at(-1).token,firstToken);
      assert.equal(f.rows.length,3);assert.equal(f.rows[1][C.status],'Pending');
      assert.equal(f.count('capture'),0);
    });
    await test('history and refresh restore the specific submission, not the most recent tab token', async open => {
      const {page,f,requests}=await open();await fillForm(page);await save(page);
      const firstURL=page.url(),firstID=f.rows[1][C.id],firstToken=requests[0].token;
      await page.goto(origin);await fillForm(page);await save(page);
      const secondURL=page.url(),secondID=f.rows[2][C.id];
      await page.goBack();
      await page.getByText('Registration reference: '+firstID,{exact:true}).waitFor();
      assert.equal(page.url(),firstURL);
      await page.reload();await page.getByText('Registration reference: '+firstID,{exact:true}).waitFor();
      assert.equal(requests.at(-1).token,firstToken);
      await page.goForward();await page.getByText('Registration reference: '+secondID,{exact:true}).waitFor();
      assert.equal(page.url(),secondURL);assert.equal(f.rows.length,3);assert.equal(f.count('capture'),0);
    });
    await test('refresh after a lost save response recovers the same registration', async open => {
      const form=await open({loseSave:true});const {page,f,requests}=form;await fillForm(page);
      await page.locator('#regForm button[type="submit"]').click();
      await page.waitForFunction(()=>!document.querySelector('#regForm button[type="submit"]').disabled);
      assert.equal(form.dialogs.length,1);assert.equal(f.rows.length,2);
      assert(new URL(page.url()).searchParams.has('registration'));
      await page.reload();await page.getByText('Registration reference: '+f.rows[1][C.id],{exact:true}).waitFor();
      assert.equal(f.rows.length,2);assert.equal(new Set(requests.map(r=>r.token)).size,1);
      assert.equal(requests.at(-1).action,'status');assert.equal(f.count('capture'),0);
    });
    await test('new registrations display and retain the $225 Zelle amount through verification', async open => {
      const {page,f,requests}=await open();await fillForm(page);
      await page.getByRole('heading',{name:'Registration Fee: $225.00',exact:true}).waitFor();
      await save(page);
      assert.equal(requests[0].paymentVersion,3);
      assert.equal(f.rows[1][3], 'parent@example.com');
      assert.equal(f.rows[1][4], '(212) 555-1234');
      assert.equal(f.rows[1][C.status], 'Pending');
      assert.equal(f.orders.size, 0, 'saving alone cannot start payment');
      assert.equal(await page.locator('#success-msg').getByText('$225.00',{exact:true}).isVisible(),true);
      assert.equal(await page.getByRole('button',{name:/PayPal|card|coordinator/i}).count(),0);
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      const screenshotLink = page.getByRole('link',{name:screenshotPhone,exact:true});
      assert.equal(await screenshotLink.isVisible(),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      if(process.env.SCREENSHOT_DIR) {
        await page.setViewportSize({width:1100,height:1150});
        await page.locator('#success-msg').screenshot({path:path.join(process.env.SCREENSHOT_DIR,'payment-options.png')});
        await page.setViewportSize({width:390,height:844});
      }
      await page.getByRole('button',{name:'Pay with Zelle',exact:true}).click();
      await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      assert.equal((await row(f))[C.status],'Zelle Pending');
      assert.equal(await page.getByText('giving@mfmnewyork.org',{exact:true}).isVisible(),true);
      assert.equal(await page.getByRole('heading',{name:'Send $225.00 with Zelle',exact:true}).isVisible(),true);
      assert.equal(await screenshotLink.isVisible(),true);
      assert.equal(await screenshotLink.getAttribute('href'),'sms:+13476361866');
      assert.match(await screenshotLink.locator('..').textContent(),/Text a screenshot of your completed Zelle payment/i);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      if(process.env.SCREENSHOT_DIR) await page.locator('#success-msg').screenshot({path:path.join(process.env.SCREENSHOT_DIR,'zelle-mobile.png')});
      await page.reload();await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      assert.equal(await page.getByRole('heading',{name:'Send $225.00 with Zelle',exact:true}).isVisible(),true);
      assert.equal(await screenshotLink.isVisible(),true);
      await page.getByRole('button',{name:'I paid and texted the screenshot',exact:true}).click();
      await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.equal((await row(f))[C.status],'Zelle');assert.equal(f.orders.size,0);
      await page.reload();await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.match(await page.locator('#payment-status').textContent(),/pending while the church verifies receipt/);
      f.ctx.recoverPendingPayments();assert.equal(f.count('capture'),0);
      (await row(f))[C.status]='Paid';(await row(f))[17]='225.00';
      await page.reload();await page.getByRole('heading',{name:'Registration confirmed',exact:true}).waitFor();
      assert.match(await page.locator('#payment-status').textContent(),/Payment verified: \$225\.00/);
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).isVisible(),false);
    });
    await test('lost Zelle responses recover the saved selection and report after refresh', async open => {
      const {page,f}=await open({loseZelleSelection:true,loseZelleReport:true});await fillForm(page);await save(page);
      await page.getByRole('button',{name:'Pay with Zelle',exact:true}).click();
      await page.waitForFunction(()=>document.getElementById('payment-status').textContent.includes('could not confirm this update'));
      assert.equal((await row(f))[C.status],'Zelle Pending');
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      await page.reload();await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      await page.getByRole('button',{name:'I paid and texted the screenshot',exact:true}).click();
      await page.waitForFunction(()=>document.getElementById('payment-status').textContent.includes('could not confirm this update'));
      assert.equal((await row(f))[C.status],'Zelle');
      await page.reload();await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.equal(f.rows.length,2);assert.equal(f.count('capture'),0);
    });
    await test('unresolved PayPal payment blocks Zelle instructions', async open => {
      const f = fixture();
      f.register(); f.create();
      f.order().status = 'APPROVED';
      f.order().purchase_units[0].payments = {captures:[{status:'PENDING'}]};
      const {page}=await open({fixture:f});
      await resumeSaved(page);
      await page.waitForFunction(()=>document.getElementById('payment-status').textContent.includes('still processing'));
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).isVisible(),false);
      assert.equal((await row(f))[C.status],'Pending');assert.equal(f.count('capture'),0);
    });
    await test('a stale backend response cannot display transfer instructions or enable payment', async open => {
      const {page,f}=await open({legacyBackend:true});await fillForm(page);await save(page);
      assert.match(await page.locator('#payment-status').textContent(),/temporarily unavailable/i);
      const enabledChoices = page.locator('#payment-container button:visible:enabled');
      assert.equal(await enabledChoices.count(),0);
      assert.equal(await page.getByText('$204.47',{exact:true}).isVisible(),false);
      assert.equal(await page.getByText('$200.00',{exact:true}).isVisible(),false);
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      assert.equal(f.orders.size,0);
    });
    await test('a changed Zelle quote cannot expose transfer instructions until refreshed', async open => {
      const {page,f}=await open({mismatchedZelleQuote:true});await fillForm(page);await save(page);
      await page.getByRole('button',{name:'Pay with Zelle',exact:true}).click();
      await page.waitForFunction(()=>document.getElementById('payment-status').textContent.includes('payment instructions have changed'));
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.locator('#payment-container button:visible:enabled').count(),0);
      assert.equal((await row(f))[C.status],'Zelle Pending');
      await page.reload();
      await page.getByRole('heading',{name:'Send $225.00 with Zelle',exact:true}).waitFor();
    });
    await test('an existing $200 Zelle selection retains its amount', async open => {
      const f = fixture();
      f.register(); f.row()[C.status] = 'Zelle Pending';
      const {page}=await open({fixture:f});
      await resumeSaved(page);
      await page.getByRole('heading',{name:'Send $200.00 with Zelle',exact:true}).waitFor();
      await page.getByRole('button',{name:'I paid and texted the screenshot',exact:true}).click();
      await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.equal(f.row()[C.status],'Zelle');
      assert.equal(f.orders.size,0);
    });
    await test('an existing registration without a payment selection uses $225 Zelle', async open => {
      const f = fixture();
      f.register();
      const {page}=await open({fixture:f});
      await resumeSaved(page);
      await page.getByRole('button',{name:'Pay with Zelle',exact:true}).click();
      await page.getByRole('heading',{name:'Send $225.00 with Zelle',exact:true}).waitFor();
      assert.equal(f.row()[C.status],'Zelle Pending');
      assert.equal(f.orders.size,0);
    });
    console.log('\n' + passed + ' browser groups passed with simulated Google and PayPal services.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
