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
const paymentCodePattern = /^(?:Family )?payment code:\s*MFM-[A-Z0-9]{6}$/i;

async function openForm(browser, options = {}) {
  const f = options.fixture || fixture();
  const context = await browser.newContext({viewport:{width:390, height:844}, serviceWorkers:'block'});
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin});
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
      if (options.failZelleSelection && payload.action === 'selectZelle') {
        options.failZelleSelection = false;
        return route.abort();
      }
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
function chooseActivity(page, section, name) {
  return page.locator('#activities'+section+'Group').getByRole('radio',{name,exact:true}).check();
}
async function fillForm(page, {activity1='Climbing Towers',activity2='Basketball',firstName='One'} = {}) {
  await page.locator('#firstName').fill(firstName);
  await page.locator('#lastName').fill('Camper');
  await page.locator('#email').fill('parent@example.com');
  await page.locator('#phone').fill('+1 (212) 555-1234');
  for (const id of ['gFemale','sM','coordYes','wYes']) await page.locator('label[for="' + id + '"]').click();
  if (activity1) await chooseActivity(page,1,activity1);
  if (activity2) await chooseActivity(page,2,activity2);
  await page.locator('#grade').selectOption('8th');
  await page.locator('#state').selectOption('New York');
  await page.locator('#pastor').selectOption({index:1});
}
async function submitRegistration(page) {
  await checkoutButton(page).click();
  await page.locator('#success-msg').waitFor({state:'visible'});
}
function checkoutButton(page) {
  return page.getByRole('button',{name:'See Zelle payment instructions',exact:true});
}
function paymentCode(page) { return page.getByText(paymentCodePattern); }
async function confirmScreenshot(page) {
  await page.getByRole('checkbox',{name:'I texted the Zelle payment screenshot',exact:true}).check();
}
async function save(page) {
  await submitRegistration(page);
  await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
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
      const instagram = page.getByRole('link',{name:/mfmmegaregion1_youth/i});
      assert.equal(await instagram.isVisible(), true);
      assert.equal(await instagram.getAttribute('href'), 'https://www.instagram.com/mfmmegaregion1_youth/');
      assert.equal(await checkoutButton(page).evaluate(el => Boolean(el.compareDocumentPosition(document.querySelector('.registration-footer a'))
        & Node.DOCUMENT_POSITION_FOLLOWING)), true);
      await checkoutButton(page).click();
      assert.equal(requests.length, 0);
      assert.equal(await page.locator('#val-summary').isVisible(), true);
      assert.equal(await page.locator('#success-msg').isVisible(), false);
    });
    await test('waiver No cannot proceed; changing it to Yes saves an explicit confirmation', async open => {
      const {page, f, requests} = await open(); await fillForm(page);
      await page.locator('label[for="wNo"]').click();
      await checkoutButton(page).click();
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
      for (const name of ['shirt','coordinator','waiver']) {
        await page.locator('input[name="' + name + '"]').first().focus();
        assert.equal(await page.evaluate(() => document.activeElement.name), name);
        await page.keyboard.press('Space');
        assert.equal(await page.locator('input[name="' + name + '"]:checked').count(), 1);
      }
    });
    await test('both retreat activity groups require one choice, including Not Interested', async open => {
      const {page,f,requests} = await open();
      await fillForm(page,{activity1:null,activity2:null});
      const first = page.getByRole('group',{name:/^retreat activities 1$/i});
      const second = page.getByRole('group',{name:/^retreat activities 2$/i});
      const selected = group => group.getByRole('radio',{checked:true}).evaluateAll(inputs => inputs.map(input => input.value));
      assert.deepEqual(await first.getByRole('radio').evaluateAll(inputs => inputs.map(input => input.value)),
        ['Climbing Towers','Pedal Carts','Archery','Giant Swing','Rappelling','Giant Ladder','Axe Throwing','Not Interested']);
      assert.deepEqual(await second.getByRole('radio').evaluateAll(inputs => inputs.map(input => input.value)),
        ['Basketball','Soccer','Volleyball','Chess','Checkers','Not Interested']);
      for (const group of [first,second]) {
        assert.equal(await group.evaluate(el => getComputedStyle(el).borderTopWidth),'0px');
        assert.equal(await group.locator('.activities-options').evaluate(el => getComputedStyle(el).display),'grid');
      }
      const submit = checkoutButton(page);
      await submit.click();
      assert.equal(requests.length,0);
      assert.equal(await first.locator('.field-error').isVisible(),true);
      assert.equal(await second.locator('.field-error').isVisible(),true);
      assert.equal(await page.evaluate(() => document.activeElement.value),'Climbing Towers');
      await page.keyboard.press('Space');
      assert.deepEqual(await selected(first),['Climbing Towers']);
      await page.keyboard.press('ArrowRight');
      assert.deepEqual(await selected(first),['Pedal Carts']);
      await submit.click();
      assert.equal(requests.length,0);
      assert.equal(await first.locator('.field-error').isVisible(),false);
      assert.equal(await second.locator('.field-error').isVisible(),true);
      assert.equal(await page.evaluate(() => document.activeElement.value),'Basketball');
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowRight');
      assert.deepEqual(await selected(second),['Soccer']);
      await chooseActivity(page,1,'Not Interested');
      assert.deepEqual(await selected(first),['Not Interested']);
      assert.deepEqual(await selected(second),['Soccer']);
      await chooseActivity(page,1,'Archery');
      assert.deepEqual(await selected(first),['Archery']);
      await chooseActivity(page,2,'Not Interested');
      assert.deepEqual(await selected(second),['Not Interested']);
      assert.deepEqual(await selected(first),['Archery']);
      await chooseActivity(page,2,'Chess');
      assert.deepEqual(await selected(second),['Chess']);
      await save(page);
      assert.deepEqual(requests.map(r=>r.action),['register']);
      assert.equal(requests[0].registrants.length,1);
      assert.deepEqual(requests[0].registrants[0].activities1,['Archery']);
      assert.deepEqual(requests[0].registrants[0].activities2,['Chess']);
      assert.equal(Object.hasOwn(requests[0],'activity'),false);
      assert.equal((await row(f))[13],'Retreat Activities 1: Archery | Retreat Activities 2: Chess');
      await page.goto(origin);
      await fillForm(page,{activity1:'Not Interested',activity2:'Not Interested'});
      await save(page);
      const last = requests.filter(r => r.action === 'register').at(-1);
      assert.deepEqual(last.registrants[0].activities1,['Not Interested']);
      assert.deepEqual(last.registrants[0].activities2,['Not Interested']);
      assert.equal(f.rows[2][13],'Retreat Activities 1: Not Interested | Retreat Activities 2: Not Interested');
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
      const {page,requests} = await open({fixture:f});
      await resumeSaved(page);
      await page.getByText('Awaiting coordinator verification', {exact:true}).waitFor();
      await page.reload(); await page.getByText('Awaiting coordinator verification', {exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).isVisible(), false);
      assert.equal(f.row()[C.status], 'Coordinator');
      assert.equal(f.count('capture'), 0);
      assert.deepEqual(requests.map(r => r.action), ['status','status']);
    });
    await test('save-response loss retries the same registration without creating another payment', async open => {
      const form = await open({loseSave:true}); const {page, f} = form;
      await fillForm(page);
      await checkoutButton(page).click();
      await checkoutButton(page).and(page.locator(':enabled')).waitFor();
      assert.equal(form.dialogs.length, 1); assert.equal(f.rows.length, 2);
      const id = (await row(f))[C.id];
      await save(page);
      assert.equal(f.rows.length, 2); assert.equal((await row(f))[C.id], id);
      assert.equal((await row(f))[3], 'parent@example.com');
      assert.equal((await row(f))[C.status], 'Zelle Pending');
      assert.deepEqual(form.requests.map(r=>r.action),['register','register']);
      assert.equal(new Set(form.requests.map(r=>r.token)).size,1);
    });
    await test('separate registration sessions can share an email without sharing a payment', async open => {
      const f = fixture();
      const codes = [];
      for (let i = 0; i < 2; i++) {
        const {page} = await open({fixture:f});
        await fillForm(page); await save(page);
        codes.push(await paymentCode(page).textContent());
      }
      assert.equal(f.rows.length, 3); assert.notEqual(f.rows[1][C.id], f.rows[2][C.id]);
      assert.notEqual(f.rows[1][C.hash], f.rows[2][C.hash]); assert.equal(f.orders.size, 0);
      assert.notEqual(codes[0],codes[1]);
    });
    await test('opening the main URL starts a fresh form without checking or capturing the earlier submission', async open => {
      const f = fixture();
      const first = f.register(); f.create();
      const {page,requests}=await open({fixture:f});
      await resumeSaved(page);
      await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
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
      assert.equal(f.rows.length,3);assert.equal(f.rows[1][C.status],'Zelle Pending');
      assert.equal(f.count('capture'),0);
    });
    await test('history and refresh restore the specific submission, not the most recent tab token', async open => {
      const {page,f,requests}=await open();await fillForm(page);await save(page);
      const firstURL=page.url(),firstCode=await paymentCode(page).textContent(),firstToken=requests[0].token;
      await page.goto(origin);await fillForm(page);await save(page);
      const secondURL=page.url(),secondCode=await paymentCode(page).textContent();
      await page.goBack();
      await page.getByText(firstCode,{exact:true}).waitFor();
      assert.equal(page.url(),firstURL);
      await page.reload();await page.getByText(firstCode,{exact:true}).waitFor();
      assert.equal(requests.at(-1).token,firstToken);
      await page.goForward();await page.getByText(secondCode,{exact:true}).waitFor();
      assert.equal(page.url(),secondURL);assert.equal(f.rows.length,3);assert.equal(f.count('capture'),0);
    });
    await test('refresh after a lost save response recovers the same registration', async open => {
      const form=await open({loseSave:true});const {page,f,requests}=form;await fillForm(page);
      await checkoutButton(page).click();
      await checkoutButton(page).and(page.locator(':enabled')).waitFor();
      assert.equal(form.dialogs.length,1);assert.equal(f.rows.length,2);
      assert(new URL(page.url()).searchParams.has('registration'));
      await page.reload();await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      await paymentCode(page).waitFor();
      assert.equal(f.rows.length,2);assert.equal(new Set(requests.map(r=>r.token)).size,1);
      assert.deepEqual(requests.map(r=>r.action),['register','status']);
      assert.equal(f.count('capture'),0);
    });
    await test('saving shows the full $225 Zelle instructions before the report button and retains the quote', async open => {
      const {page,f,requests}=await open();await fillForm(page);
      await page.getByRole('heading',{name:'$225.00 per participant',exact:true}).waitFor();
      await save(page);
      assert.equal(requests[0].paymentVersion,3);
      assert.deepEqual(requests.map(r => r.action),['register']);
      assert.equal(requests[0].registrants.length,1);
      assert.equal(requests[0].registrants[0].firstName,'One');
      assert.equal(f.rows[1][3], 'parent@example.com');
      assert.equal(f.rows[1][4], '(212) 555-1234');
      assert.equal(f.rows[1][C.status], 'Zelle Pending');
      assert.equal(f.orders.size, 0, 'saving alone cannot start payment');
      assert.equal(await page.getByRole('button',{name:/PayPal|card|coordinator/i}).count(),0);
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).count(),0);
      const screenshotLink = page.getByRole('link',{name:screenshotPhone,exact:true});
      assert.equal(await page.getByText('giving@mfmnewyork.org',{exact:true}).isVisible(),true);
      assert.equal(await page.getByText('Screenshot required',{exact:true}).isVisible(),true);
      const code = await paymentCode(page).textContent();
      assert.match(code,/^Payment code:\s*MFM-[A-Z0-9]{6}$/i);
      assert.deepEqual(await page.getByRole('list',{name:'Participants in this payment',exact:true})
        .getByRole('listitem').allTextContents(),['One Camper']);
      const instructions = page.locator('.payment-option').filter({has:page.getByRole('heading',{name:'What to do next',exact:true})});
      assert.equal(await instructions.isVisible(),true);
      const steps = instructions.locator('ol > li');
      assert.equal(await steps.count(),3);
      assert.match(await steps.nth(0).textContent(),/memo/i);
      assert.match(await steps.nth(1).textContent(),/\$225\.00/);
      assert.match(await steps.nth(1).textContent(),/giving@mfmnewyork\.org/);
      assert.equal(await screenshotLink.isVisible(),true);
      assert.equal(await screenshotLink.getAttribute('href'),'sms:+13476361866');
      assert.match(await steps.nth(2).textContent(),/text.{0,16}screenshot/i);
      assert.equal(await steps.nth(2).getByRole('link',{name:screenshotPhone,exact:true}).count(),1);
      const reportButton = instructions.getByRole('button',{name:'I paid and texted the screenshot',exact:true});
      assert.equal(await reportButton.isVisible(),true);
      assert.equal(await reportButton.isDisabled(),true);
      assert.equal(await reportButton.evaluate(el=>Boolean(el.closest('section').querySelector('ol')
        .compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      if(process.env.SCREENSHOT_DIR) {
        await page.setViewportSize({width:1100,height:1150});
        await page.locator('#success-msg').screenshot({path:path.join(process.env.SCREENSHOT_DIR,'payment-options.png')});
        await page.setViewportSize({width:390,height:844});
      }
      if(process.env.SCREENSHOT_DIR) await page.locator('#success-msg').screenshot({path:path.join(process.env.SCREENSHOT_DIR,'zelle-mobile.png')});
      await page.reload();await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      assert.equal(await instructions.isVisible(),true);
      assert.match(await steps.nth(1).textContent(),/\$225\.00/);
      assert.equal(await screenshotLink.isVisible(),true);
      assert.equal(await paymentCode(page).textContent(),code);
      assert.deepEqual(requests.map(r => r.action),['register','status']);
      await confirmScreenshot(page);
      assert.equal(await reportButton.isEnabled(),true);
      await reportButton.click();
      await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.equal(requests.at(-1).action,'zellePayment');
      assert.equal(requests.at(-1).screenshotSent,true);
      assert.equal((await row(f))[C.status],'Zelle');assert.equal(f.orders.size,0);
      await page.reload();await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.match(await page.locator('#success-msg > p').first().textContent(),/pending while the church verifies receipt/);
      f.ctx.recoverPendingPayments();assert.equal(f.count('capture'),0);
      (await row(f))[C.status]='Paid';(await row(f))[17]='225.00';
      await page.reload();await page.getByRole('heading',{name:'Registration confirmed',exact:true}).waitFor();
      assert.match(await page.locator('#payment-status').textContent(),/Payment verified: \$225\.00/);
      assert.equal(await page.locator('#payment-container button:visible').count(),0);
    });
    await test('two participants share one Zelle payment and one screenshot report', async open => {
      const {page,f,requests}=await open();
      await fillForm(page,{activity2:null});
      const addParticipant=page.getByRole('button',{name:'Add another adult/child',exact:true});
      await addParticipant.click();
      assert.equal(await page.locator('#err-activities2').isVisible(),true);
      assert.equal(await page.locator('#family-summary').isVisible(),false);
      assert.equal(requests.length,0);
      await chooseActivity(page,2,'Basketball');
      await addParticipant.click();
      await page.getByText('One Camper',{exact:true}).waitFor();
      assert.equal(await page.locator('#firstName').inputValue(),'');
      assert.equal(await page.locator('#email').inputValue(),'parent@example.com');
      assert.equal(await page.getByText('$225.00 for participants added',{exact:true}).isVisible(),true);
      assert.equal(requests.length,0);
      await page.locator('#firstName').fill('Two');
      await checkoutButton(page).click();
      assert.equal(await page.locator('#err-lastName').isVisible(),true);
      assert.equal(await page.locator('#err-activities1').isVisible(),true);
      assert.equal(await page.locator('#err-activities2').isVisible(),true);
      assert.equal(requests.length,0);
      await fillForm(page,{activity1:null,activity2:'Chess',firstName:'Two'});
      await checkoutButton(page).click();
      assert.equal(await page.locator('#err-activities1').isVisible(),true);
      assert.equal(await page.locator('#err-activities2').isVisible(),false);
      assert.equal(requests.length,0);
      await chooseActivity(page,1,'Archery');
      await save(page);
      assert.deepEqual(requests.map(r=>r.action),['register']);
      assert.deepEqual(requests[0].registrants.map(r=>r.firstName),['One','Two']);
      assert.equal(f.rows.length,3);
      assert.deepEqual(f.rows.slice(1).map(r=>r[C.status]),['Zelle Pending','Zelle Pending']);
      assert.equal(f.rows[1][13],'Retreat Activities 1: Climbing Towers | Retreat Activities 2: Basketball');
      assert.equal(f.rows[2][13],'Retreat Activities 1: Archery | Retreat Activities 2: Chess');
      const participants=page.getByRole('list',{name:'Participants in this payment',exact:true}).getByRole('listitem');
      assert.deepEqual(await participants.allTextContents(),['One Camper','Two Camper']);
      const label = await paymentCode(page).textContent();
      assert.match(label,/^Family payment code: MFM-[A-Z0-9]{6}$/i);
      const code = label.match(/MFM-[A-Z0-9]{6}/i)[0];
      const steps = page.locator('.payment-steps > li');
      assert.equal(await steps.count(),3);
      const memo = steps.nth(0);
      assert.equal(await memo.evaluate(el=>el.classList.contains('zelle-memo')),true);
      assert.equal(await memo.getByText(`Enter ${code} in the Zelle memo.`,{exact:true}).isVisible(),true);
      assert.equal(await memo.evaluate(el => getComputedStyle(el).backgroundColor),'rgb(245, 227, 165)');
      const transferStep = steps.nth(1);
      assert.equal(await transferStep.textContent(),
        'Send $450.00 with Zelle in your bank’s app to giving@mfmnewyork.org. Add the code from step 1 to your bank app’s Zelle memo before sending.');
      await memo.getByRole('button',{name:'Copy Zelle memo',exact:true}).click();
      await page.waitForFunction(async paymentCode => (await navigator.clipboard.readText())===paymentCode,code);
      assert.equal(await page.getByText('Screenshot required',{exact:true}).isVisible(),true);
      assert.equal(await page.getByText('One screenshot of the combined payment covers everyone listed above.',
        {exact:true}).isVisible(),true);
      const screenshotStep = steps.nth(2);
      assert.equal(await screenshotStep.getByRole('link',{name:screenshotPhone,exact:true}).getAttribute('href'),'sms:+13476361866');
      assert.equal(await screenshotStep.locator('p').first().textContent(),
        `Text a screenshot of your completed Zelle payment to ${screenshotPhone}. Include ${code} in your text so we can match your payment.`);
      for (const step of [memo,screenshotStep]) {
        const reference = step.locator('strong.zelle-reference');
        assert.equal(await reference.isVisible(),true);
        assert.equal(await reference.textContent(),code);
        const referenceStyle = await reference.evaluate(el => {
          const style = getComputedStyle(el);
          const bodySize = parseFloat(getComputedStyle(el.parentElement).fontSize);
          return {fontWeight:style.fontWeight, decoration:style.textDecorationLine, sizeRatio:parseFloat(style.fontSize)/bodySize};
        });
        assert.equal(referenceStyle.fontWeight,'700');
        assert.equal(referenceStyle.decoration,'underline');
        assert(Math.abs(referenceStyle.sizeRatio-1.35)<0.01);
      }
      await page.reload();
      await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      assert.deepEqual(await participants.allTextContents(),['One Camper','Two Camper']);
      assert.equal(await paymentCode(page).textContent(),label);
      const report=page.getByRole('button',{name:'I paid and texted the screenshot',exact:true});
      assert.equal(await report.isDisabled(),true);
      await confirmScreenshot(page);
      await page.getByRole('checkbox',{name:'I texted the Zelle payment screenshot',exact:true}).uncheck();
      assert.equal(await report.isDisabled(),true);
      await confirmScreenshot(page);
      await report.click();
      await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.deepEqual(requests.map(r=>r.action),['register','status','zellePayment']);
      assert.equal(requests.at(-1).screenshotSent,true);
      assert.equal(f.rows.length,3);
      assert.deepEqual(f.rows.slice(1).map(r=>r[C.status]),['Zelle','Zelle']);
      assert.equal(f.orders.size,0);
      for (const participant of f.rows.slice(1)) {
        participant[C.status]='Paid';
        participant[17]='225.00';
      }
      await page.reload();
      await page.getByRole('heading',{name:'Registration confirmed',exact:true}).waitFor();
      assert.match(await page.locator('#payment-status').textContent(),/Payment verified: \$450\.00/);
    });
    await test('a participant saved to the list can check out without filling another draft', async open => {
      const {page,f,requests}=await open();
      await fillForm(page);
      await page.getByRole('button',{name:'Add another adult/child',exact:true}).click();
      await page.getByText('One Camper',{exact:true}).waitFor();
      assert.equal(await page.locator('#firstName').inputValue(),'');
      assert.equal(requests.length,0);
      await save(page);
      assert.equal(requests[0].registrants.length,1);
      assert.equal(f.rows.length,2);
      assert.match(await paymentCode(page).textContent(),/^Payment code:/i);
      assert.match(await page.locator('.payment-steps > li').nth(1).textContent(),/\$225\.00/);
    });
    await test('a failed legacy payment selection offers a retry before showing any transfer instructions', async open => {
      const f=fixture(); f.register();
      const {page,requests}=await open({fixture:f,failZelleSelection:true});
      await resumeSaved(page);
      const retry=page.getByRole('button',{name:'Retry loading payment instructions',exact:true});
      await retry.waitFor();
      assert.equal((await row(f))[C.status],'Pending');
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.getByRole('button',{name:'I paid and texted the screenshot',exact:true}).isVisible(),false);
      await retry.click();
      await page.getByRole('heading',{name:'What to do next',exact:true}).waitFor();
      assert.equal(await retry.isVisible(),false);
      assert.deepEqual(requests.map(r=>r.action),['status','selectZelle','selectZelle']);
      assert.equal(new Set(requests.map(r=>r.token)).size,1);
      assert.equal(f.rows.length,2);
    });
    await test('lost legacy Zelle responses recover the saved selection and report after refresh', async open => {
      const f=fixture(); f.register();
      const {page,requests}=await open({fixture:f,loseZelleSelection:true,loseZelleReport:true});
      await resumeSaved(page);
      await page.getByRole('button',{name:'Retry loading payment instructions',exact:true}).waitFor();
      assert.equal((await row(f))[C.status],'Zelle Pending');
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      await page.reload();await page.getByRole('heading',{name:'Complete your Zelle payment',exact:true}).waitFor();
      assert.deepEqual(requests.map(r=>r.action),['status','selectZelle','status']);
      await confirmScreenshot(page);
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
      const {page,requests}=await open({fixture:f});
      await resumeSaved(page);
      await page.waitForFunction(()=>document.getElementById('payment-status').textContent.includes('still processing'));
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.getByRole('button',{name:'Pay with Zelle',exact:true}).isVisible(),false);
      assert.equal((await row(f))[C.status],'Pending');assert.equal(f.count('capture'),0);
      assert.deepEqual(requests.map(r=>r.action),['status']);
    });
    await test('a stale backend response cannot display transfer instructions or enable payment', async open => {
      const {page,f,requests}=await open({legacyBackend:true});await fillForm(page);await submitRegistration(page);
      assert.match(await page.locator('#payment-status').textContent(),/temporarily unavailable/i);
      const enabledChoices = page.locator('#payment-container button:visible:enabled');
      assert.equal(await enabledChoices.count(),0);
      assert.equal(await page.getByText('$204.47',{exact:true}).isVisible(),false);
      assert.equal(await page.getByText('$200.00',{exact:true}).isVisible(),false);
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      assert.equal(f.orders.size,0);
      assert.deepEqual(requests.map(r=>r.action),['register']);
    });
    await test('a changed legacy Zelle quote cannot expose transfer instructions until refreshed', async open => {
      const f=fixture(); f.register();
      const {page,requests}=await open({fixture:f,mismatchedZelleQuote:true});
      await resumeSaved(page);
      await page.waitForFunction(()=>document.getElementById('payment-status').textContent.includes('payment instructions have changed'));
      assert.equal(await page.locator('.zelle-recipient').isVisible(),false);
      assert.equal(await page.locator('#payment-container button:visible:enabled').count(),0);
      assert.equal((await row(f))[C.status],'Zelle Pending');
      await page.reload();
      await page.getByRole('heading',{name:'What to do next',exact:true}).waitFor();
      assert.deepEqual(requests.map(r=>r.action),['status','selectZelle','status']);
    });
    await test('an existing $200 Zelle selection retains its amount', async open => {
      const f = fixture();
      f.register(); f.row()[C.status] = 'Zelle Pending';
      const {page,requests}=await open({fixture:f});
      await resumeSaved(page);
      await page.getByRole('heading',{name:'What to do next',exact:true}).waitFor();
      assert.match(await page.locator('.payment-option ol > li').first().textContent(),/\$200\.00/);
      assert.deepEqual(requests.map(r=>r.action),['status']);
      await confirmScreenshot(page);
      await page.getByRole('button',{name:'I paid and texted the screenshot',exact:true}).click();
      await page.getByRole('heading',{name:'Zelle payment reported',exact:true}).waitFor();
      assert.equal(f.row()[C.status],'Zelle');
      assert.equal(f.orders.size,0);
    });
    await test('an existing registration without a payment selection uses $225 Zelle', async open => {
      const f = fixture();
      f.register();
      const {page,requests}=await open({fixture:f});
      await resumeSaved(page);
      await page.getByRole('heading',{name:'What to do next',exact:true}).waitFor();
      assert.match(await page.locator('.payment-option ol > li').first().textContent(),/\$225\.00/);
      assert.deepEqual(requests.map(r=>r.action),['status','selectZelle']);
      assert.equal(f.row()[C.status],'Zelle Pending');
      assert.equal(f.orders.size,0);
    });
    console.log('\n' + passed + ' browser groups passed with simulated Google and PayPal services.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
