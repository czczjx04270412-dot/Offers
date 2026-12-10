import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { installApplicationObserver } from '../extension/application-observer.js';
import { applicationPageInteraction } from '../extension/application-interaction.js';
import { createOfficialAutofill } from '../extension/autofill.js';

const binding = { taskId: 'fixture', jobId: 'selected', address: 'https://synthetic.example.test/login' };
const phone = '13900000000';
let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => browser?.close());

async function fixture(t, targetBinding = binding) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <style>[role=combobox] { min-height: 24px; }</style>
    <main class="mobileLogin-formWrap"><form><div class="atsx-phone">
      <div class="atsx-phone-select"><div role="combobox" data-cy="phonePrefix" aria-controls="menu" aria-expanded="false"><div data-cy="selectedValue"></div></div></div>
      <input placeholder="手机号码" id="phone"></div><input id="code" placeholder="验证码">
      <button type="button" id="send">获取验证码</button></form><button id="login">登录</button>
      <div class="loginAgreement"><label><span><input type="checkbox"></span></label>同意并阅读 《隐私声明》</div></main>
    <ul id="menu" role="listbox" hidden><li data-val="+86" role="option"><b>中国大陆</b><span>+86</span></li></ul>
    <script>
      const combo = document.querySelector('[role=combobox]');
      const menu = document.querySelector('#menu');
      combo.onclick = () => { menu.hidden = false; combo.setAttribute('aria-expanded','true'); };
      menu.onclick = () => { combo.firstElementChild.textContent = '+86'; menu.hidden = true; combo.setAttribute('aria-expanded','false'); };
      for (const id of ['send', 'login']) document.getElementById(id).onclick = () => document.body.dataset.clicked = id;
    </script>` }));
  await page.goto(targetBinding.address);
  await page.evaluate(() => { window.chrome.runtime = { sendMessage() { return Promise.resolve(); } }; });
  await page.evaluate(installApplicationObserver, targetBinding);
  const probe = args => page.evaluate(applicationPageInteraction, { ...targetBinding, phase: 'login', ...args });
  const prepare = async () => probe({ expected: await probe({}), action: 'prepare_contact', phone });
  return { page, probe, prepare };
}

test('reads back the actual Feishu prefix and retained phone; privacy, sending and login remain user-controlled', async t => {
  const { page, probe, prepare } = await fixture(t);
  const started = performance.now();
  const card = await probe({});
  assert.equal(card.countryCode, true);
  assert.equal(card.needsConsent, true);
  assert.equal(card.canVerify, true);
  assert.equal(await prepare(), 'verified');
  assert.equal(await page.locator('[data-cy=selectedValue]').textContent(), '+86');
  assert.equal(await page.locator('#phone').inputValue(), phone);
  t.diagnostic('Ready bound page to verified prefix and retained phone: ' + Math.round(performance.now() - started) + ' ms');
  assert.equal(await page.locator('input[type=checkbox]').isChecked(), false);
  assert.equal(await probe({ expected: await probe({}), action: 'request_code', phone }), 'consent_required');
  assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
});

test('rejects a discarded value, retries a transient rerender and respects a later trusted clearing', async t => {
  const { page, prepare } = await fixture(t);
  await page.locator('#phone').evaluate(el => {
    el.addEventListener('input', () => setTimeout(() => el.replaceWith(el.cloneNode()), 25), { once: true });
    el.addEventListener('input', () => setTimeout(() => { el.value = ''; }, 10), { once: true });
  });
  await prepare();
  assert.equal(await prepare(), 'verified');
  assert.equal(await page.locator('#phone').inputValue(), phone);
  await page.locator('#phone').fill('');
  assert.equal(await prepare(), 'user_edit');
  assert.equal(await page.locator('#phone').inputValue(), '');
});

test('preserves foreign selection and existing different phone; discarded values cannot produce verification', async t => {
  const { page, prepare } = await fixture(t);
  await page.locator('[data-cy=selectedValue]').evaluate(el => { el.textContent = '中国香港 (+852)'; });
  assert.equal(await prepare(), 'country_required');
  assert.equal(await page.locator('#phone').inputValue(), '');
  await page.locator('[data-cy=selectedValue]').evaluate(el => { el.textContent = '+86'; });
  await page.locator('#phone').evaluate(el => { el.value = '13800000000'; });
  assert.equal(await prepare(), 'user_edit');
  assert.equal(await page.locator('#phone').inputValue(), '13800000000');
  await page.locator('#phone').evaluate(el => { el.value = ''; el.oninput = () => setTimeout(() => { el.value = ''; }, 30); });
  assert.equal(await prepare(), 'unconfirmed');
  assert.equal(await page.locator('#phone').inputValue(), '');
});

test('ignores CAPTCHA and stale page bindings', async t => {
  const { page, probe, prepare } = await fixture(t);
  await page.locator('body').evaluate(el => el.insertAdjacentHTML('beforeend', '<div role="dialog"><h2>人机验证</h2></div>'));
  const challenge = await probe({});
  assert.equal(challenge.stage, 'challenge');
  assert.equal(await prepare(), false);
  assert.equal(await page.locator('#phone').inputValue(), '');
  assert.equal(await probe({ action: 'prepare_contact', expected: challenge, phone, jobId: 'wrong' }), false);
  assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
});

test('a country picker mounted after the phone is retried; loss of the selected prefix invalidates readback', async t => {
  const { page, prepare } = await fixture(t);
  await page.locator('.atsx-phone-select').evaluate(el => { window.detachedPicker = el; el.remove(); });
  assert.equal(await prepare(), 'unconfirmed');
  assert.equal(await page.locator('#phone').inputValue(), '');
  await page.locator('.atsx-phone').evaluate(el => el.prepend(window.detachedPicker));
  await page.locator('#phone').evaluate(el => { el.oninput = () => setTimeout(() => {
    document.querySelector('[data-cy=selectedValue]').textContent = '+852';
  }, 25); });
  assert.equal(await prepare(), 'unconfirmed');
  assert.equal(await prepare(), 'country_required');
});

test('leaves the country picker to the user once they open it, and verifies a separate email login', async t => {
  const { page, probe, prepare } = await fixture(t);
  await probe({});
  await page.locator('[role=combobox]').click();
  assert.equal(await prepare(), 'country_required');
  assert.equal(await page.locator('#phone').inputValue(), '');
  await page.locator('.atsx-phone').evaluate(el => { el.outerHTML = '<input type="email" id="email">'; });
  const expected = await probe({});
  assert.equal(expected.channel, 'email');
  assert.equal(await probe({ expected, action: 'prepare_contact', email: 'synthetic@example.test' }), 'verified');
  assert.equal(await page.locator('#email').inputValue(), 'synthetic@example.test');
  assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
});

test('starting the job authorizes contact only after the main decision, with no second decision or contact values in progress', async t => {
  const jobId = 'selected-job';
  const origin = 'https://synthetic.jobs.feishu.cn';
  const jobUrl = origin + '/Campus/position/7700813619571362098/detail';
  const address = origin + '/Campus/login?redirect_path=%2Fresume%2F7700813619571362098%2Fapply';
  const taskId = crypto.randomUUID(), sessionId = crypto.randomUUID();
  const { page } = await fixture(t, { taskId, jobId, address });
  const session = {};
  const decisions = [], progress = [];
  let authorize;
  const approval = new Promise(resolve => { authorize = resolve; });
  const owner = { id: 1, windowId: 1, url: 'http://127.0.0.1:5197/agent-learning/chat/' + sessionId };
  const sender = { url: owner.url, tab: owner, documentId: 'owner' };
  const targetTab = { id: 2, windowId: 1, url: address, status: 'complete' };
  const api = {
    tabs: {
      async get(id) { return id === 1 ? owner : targetTab; },
      async create() { return targetTab; },
      async sendMessage() {},
    },
    storage: { session: {
      async get(key) { return { [key]: structuredClone(session[key]) }; },
      async set(data) { Object.assign(session, structuredClone(data)); },
    } },
    scripting: { async executeScript({ target, func, args }) {
      if (target.tabId === targetTab.id) {
        if (target.documentIds) assert.deepEqual(target.documentIds, ['official']);
        return [{ documentId: 'official', result: await page.evaluate(func, args[0]) }];
      }
      if (args.length === 1) return [{ result: args[0].request ? { progress: null } : true }];
      const [, , , path, , body] = args;
      if (path === '/progress') { progress.push(body); return [{ result: { status: 200, data: body.version } }]; }
      decisions.push(path);
      await approval;
      return [{ result: { status: 200, data: { source: 'main', action: decisions.length === 1 ? 'open_job' : 'await_user' } } }];
    } },
  };
  const worker = createOfficialAutofill(api);
  const data = { sessionId, operationId: taskId, ownerId: 'owner', resumeId: 'resume', revision: '1',
    jobs: [{ jobId, title: '合成岗位', company: '合成企业', jobUrl }],
    profile: { name: '', phone, email: 'private@example.test', age: '', birthDate: '', education: [] },
    agentEnabled: true, backgroundAgent: true };
  try {
    await worker.handle('AUTOFILL_START', sender, data);
    await worker.tick();
    assert.deepEqual(decisions, ['/jobs/' + jobId + '/decision']);
    assert.equal(await page.locator('#phone').inputValue(), '');
    authorize();
    await page.waitForFunction(() => document.querySelector('#phone').value !== '', undefined, { timeout: 8000 });
    await worker.tick();
    const status = await worker.handle('AUTOFILL_STATUS', sender, { sessionId, taskId });
    assert.equal(status.jobs[0].contactStatus, 'verified');
    assert.ok(status.jobs[0].contactVerifiedAt > 0);
    assert.equal(status.jobs[0].agent, undefined);
    assert.equal(await page.locator('#phone').inputValue(), phone);
    assert.equal(await page.locator('[data-cy=selectedValue]').textContent(), '+86');
    assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
    assert.equal(JSON.stringify([status, progress]).includes(phone), false);
    assert.equal(JSON.stringify([status, progress]).includes('private@example.test'), false);
    assert.equal(decisions.length, 1);

    // Restore the actual older worker's gate shape, which missed this site's country and consent.
    const stored = session['knowvia-official-autofill'][0].jobs[0];
    delete stored.contactAuthorized;
    delete stored.contactStatus;
    delete stored.contactVerifiedAt;
    delete stored.contactDocument;
    const original = { phase: 'verification', channel: 'phone', stage: 'ready' };
    stored.agentGate = { id: crypto.randomUUID(), evidence: { ...original, live: true },
      key: JSON.stringify(['official', original]), result: { source: 'main', action: 'prepare_verification' } };
    await page.locator('#phone').evaluate(el => { el.value = ''; });
    await worker.tick();
    const restored = await worker.handle('AUTOFILL_STATUS', sender, { sessionId, taskId });
    assert.equal(restored.jobs[0].contactStatus, 'verified');
    assert.equal(await page.locator('#phone').inputValue(), phone);
    assert.equal(decisions.length, 1);
    session['knowvia-official-autofill'][0].jobs[0].contactAuthorized = true;
    await page.locator('.atsx-phone').evaluate(el => el.remove());
    await worker.tick();
    const verifyOnly = await worker.handle('AUTOFILL_STATUS', sender, { sessionId, taskId });
    assert.equal(verifyOnly.jobs[0].prompt.stage, 'ready');
    assert.equal(verifyOnly.jobs[0].contactStatus, undefined);
    assert.match(verifyOnly.jobs[0].message, /请在企业官网完成登录或验证/);
    assert.equal(decisions.length, 1);
  } finally {
    authorize();
    await worker.handle('AUTOFILL_CANCEL', sender, { sessionId, taskId });
  }
});
