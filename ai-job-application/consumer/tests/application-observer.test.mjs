import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { installApplicationObserver } from '../extension/application-observer.js';
import { applicationPageInteraction } from '../extension/application-interaction.js';

const address = 'https://synthetic.example.test/jobs/1';
const task = { taskId: 'synthetic-task', jobId: 'synthetic-job', address };
const login = '<form><input type="tel"><input id="code" autocomplete="one-time-code"><button type="button" id="send">获取验证码</button><button type="button">登录</button></form>';
let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => { await browser?.close(); });
async function open(t, markup) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: markup }));
  await page.goto(address);
  await page.evaluate(() => {
    window.observations = [];
    window.chrome ??= {};
    window.chrome.runtime = { sendMessage(message) { window.observations.push(message); return Promise.resolve(); } };
  });
  const installed = await page.evaluate(installApplicationObserver, task);
  assert.ok(Number.isSafeInteger(installed.editRevision));
  return page;
}
const probe = (page, phase, extra = {}) => page.evaluate(applicationPageInteraction, { ...task, phase, ...extra });
const messages = page => page.evaluate(() => window.observations);
const settle = page => page.waitForTimeout(360);

test('trusted edits invalidate an old action before notification, without reporting input values', async t => {
  const page = await open(t, login);
  const old = await probe(page, 'login');
  const phone = page.locator('input[type="tel"]');
  await phone.evaluate(el => { el.value = 'synthetic'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(page);
  assert.deepEqual(await messages(page), []);
  await phone.fill('12345678900');
  assert.equal(await probe(page, 'login', { expected: old, action: 'request_code' }), false);
  const next = await probe(page, 'login');
  assert.ok(next.editRevision > old.editRevision);
  await settle(page);
  assert.deepEqual(await messages(page), [{ channel: 'knowvia-official-observation', taskId: task.taskId, jobId: task.jobId, reason: 'user_edited' }]);
  assert.equal((await page.evaluate(installApplicationObserver, task)).editRevision, next.editRevision);
  await page.evaluate(installApplicationObserver, { ...task, jobId: 'new-job' });
  assert.equal(await probe(page, 'login', { expected: next, action: 'verify', value: '734001' }), false);
  await page.evaluate(() => history.pushState({}, '', '/wrong'));
  await phone.fill('789');
  await settle(page);
  assert.equal((await messages(page)).length, 1);
  assert.equal(await page.evaluate(installApplicationObserver, task), null);
});

test('challenge dismissal, send confirmation and code error stay distinct without reading the OTP', async t => {
  const page = await open(t, login);
  await page.evaluate(() => Object.defineProperty(document.querySelector('#code'), 'value', {
    get() { throw new Error('the OTP must remain unread'); }
  }));
  assert.equal((await probe(page, 'login')).stage, 'ready');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><h2>人机验证</h2><button type="button">关闭</button></div>'));
  const challenge = await probe(page, 'login');
  assert.equal(challenge.stage, 'challenge');
  assert.equal(challenge.canVerify, false);
  assert.equal(await probe(page, 'login', { expected: challenge, action: 'request_code' }), false);
  await page.locator('[role="dialog"]').evaluate(el => el.remove());
  assert.equal((await probe(page, 'login')).stage, 'challenge_closed');
  await page.locator('#send').evaluate(el => { el.disabled = true; el.textContent = '59秒后重新发送'; });
  const confirmed = await probe(page, 'login');
  assert.equal(confirmed.stage, 'sms_sent');
  assert.equal(confirmed.canRequestCode, false);
  await settle(page);
  const count = (await messages(page)).length;
  assert.ok(count > 0);
  await page.locator('#send').evaluate(el => { el.textContent = '58秒后重新发送'; });
  await settle(page);
  assert.equal((await messages(page)).length, count);
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div role="alert">验证码错误</div>'));
  assert.equal((await probe(page, 'login')).stage, 'code_error');
  await page.locator('body').evaluate(el => { el.innerHTML = '<form><input aria-label="学校" required></form>'; });
  assert.equal(await probe(page, 'login'), null);
  assert.deepEqual(await probe(page, 'inspect'), { hasApplicationEntry: false, hasLogin: false, editableFields: 1, hasDialog: false });
});

test('only an unambiguous application entry is offered during read-only inspection', async t => {
  const page = await open(t, '<a href="/jobs/1/apply">申请职位</a>');
  const entryAddress = address + '/apply';
  assert.deepEqual(await probe(page, 'inspect', { entryAddress }), { hasApplicationEntry: true, hasLogin: false, editableFields: 0, hasDialog: false });
  assert.equal((await probe(page, 'inspect', { entryAddress: address + '/different' })).hasApplicationEntry, false);
  assert.equal(await probe(page, 'inspect', { entryAddress, action: 'submit' }), false);
  await page.evaluate(() => document.body.append(document.querySelector('a').cloneNode(true)));
  assert.equal((await probe(page, 'inspect', { entryAddress })).hasApplicationEntry, false);
  await page.locator('body').evaluate(el => { el.innerHTML = '<form><button>提交申请</button></form>'; });
  assert.equal((await probe(page, 'inspect', { entryAddress })).hasApplicationEntry, false);
  assert.equal(page.url(), address);
});

test('missing consent and an unconfirmed first request cannot trigger another SMS', async t => {
  const page = await open(t, login.replace('</form>', '<label><input type="checkbox">同意隐私政策</label></form>'));
  await page.evaluate(() => {
    window.sent = 0;
    document.querySelector('#send').onclick = () => window.sent++;
  });
  const request = expected => probe(page, 'login', { action: 'request_code', expected, phone: '13900000000' });
  assert.equal(await request(await probe(page, 'login')), 'consent_required');
  assert.equal(await page.locator('input[type="checkbox"]').isChecked(), false);
  assert.equal(await page.evaluate(() => window.sent), 0);
  await page.locator('input[type="checkbox"]').check();
  const approved = await probe(page, 'login');
  assert.equal(await request(approved), true);
  assert.equal(await request(approved), false);
  assert.equal(await page.evaluate(() => window.sent), 1);
  assert.equal((await probe(page, 'login')).stage, 'ready');
});

test('a short-lived challenge is observed even when closed before the next card probe', async t => {
  const page = await open(t, login);
  await page.evaluate(() => { document.body.insertAdjacentHTML('afterbegin', '<iframe title="人机验证"></iframe>'); });
  await page.locator('iframe').evaluate(el => el.remove());
  const closed = await probe(page, 'login');
  assert.equal(closed.stage, 'challenge_closed');
  await page.evaluate(() => { document.body.insertAdjacentHTML('afterbegin', '<p role="status">验证码已发送</p>'); });
  const sent = await probe(page, 'login');
  assert.equal(sent.stage, 'sms_sent');
  assert.equal(sent.canRequestCode, false);
});

test('read_fields discovers explicit unique native required labels and verifies manual and education answers', async t => {
  const page = await open(t, `<form>
    <label for="school">毕业院校</label><input id="school" required>
    <span id="reason">申请理由</span><textarea aria-labelledby="reason" required></textarea>
    <label>学历<select required><option value="">请选择</option><option value="ug">本科</option></select></label>
    <input required aria-label="重复题目"><input required aria-label="重复题目" value="既有答案">
    <input aria-label="已有内容" required value="用户已填"><input required placeholder="没有关联标签">
    <input type="tel" required aria-label="联系方式"><input required aria-label="联系邮箱">
    <input required aria-label="签名确认隐私声明"><input type="checkbox" required aria-label="同意条款">
    <input type="file" required aria-label="上传"><button type="submit">提交申请</button>
    </form>`);
  const fields = extra => probe(page, 'fields', { discoverFields: true, ...extra });
  assert.equal(await probe(page, 'fields'), null);
  const initial = await fields();
  assert.deepEqual(initial.questions.map(q => q.label), ['毕业院校','申请理由','学历']);
  assert.equal(await fields({ expected: initial, action: 'fill_matches', answers: [{ index: 1, value: '模型不应代答' }] }), false);
  assert.equal(await fields({ expected: initial, action: 'fill_matches', answers: [{ index: 0, value: '合成大学' }, { index: 2, value: '本科' }] }), true);
  const next = await fields();
  assert.deepEqual(next.questions.map(q => q.label), ['申请理由']);
  assert.equal(await fields({ expected: next, action: 'answer', value: '合成手动回答' }), true);
  assert.equal(await page.locator('#school').inputValue(), '合成大学');
  assert.equal(await page.locator('select').inputValue(), 'ug');
  assert.equal(await page.locator('textarea').inputValue(), '合成手动回答');
  assert.equal(await page.getByLabel('已有内容').inputValue(), '用户已填');
  assert.equal(await page.getByLabel('同意条款').isChecked(), false);
  assert.equal(await fields(), null);
});

test('discovery reads a required star from the associated label or the same Feishu field only', async t => {
  const page = await open(t, `<form>
    <label for="school">毕业院校 *</label><input id="school">
    <div class="ud-formily-item" data-form-field-name="custom_major"><div class="ud-formily-item-label-content">
      <label>专业</label><i class="ud-formily-item-asterisk">*</i></div><input id="major"></div>
    <label for="optional">作品</label><input id="optional">
    <div class="ud-formily-item" data-form-field-name="ambiguous"><div class="ud-formily-item-label-content">
      <label>起止时间</label><i class="ud-formily-item-asterisk">*</i></div><input><input></div>
    </form>`);
  const fields = extra => probe(page, 'fields', { discoverFields: true, ...extra });
  const initial = await fields();
  assert.deepEqual(initial?.questions.map(item => item.label), ['毕业院校','专业']);
  assert.equal(await fields({ expected: initial, action: 'fill_matches', answers: [{ index: 1, value: '合成专业' }] }), true);
  assert.equal(await page.locator('#major').inputValue(), '合成专业');
  assert.equal(await page.locator('#optional').inputValue(), '');
});

test('a current structural revision rejects stale approvals before the observer message; trusted edits invalidate field cards', async t => {
  const page = await open(t, '<form><span id="caption">专业名称</span><input aria-labelledby="caption" required></form>');
  const fields = extra => probe(page, 'fields', { discoverFields: true, ...extra });
  const initial = await fields();
  const before = await page.evaluate(installApplicationObserver, task);
  await page.locator('#caption').evaluate(el => { el.textContent = '学校名称'; });
  const after = await page.evaluate(installApplicationObserver, task);
  assert.equal(before.editRevision, after.editRevision);
  assert.ok(after.structureKey > before.structureKey);
  assert.equal(await fields({ expected: initial, action: 'answer', value: '过期答案' }), false);
  const current = await fields();
  await page.locator('input').fill('用户输入');
  assert.equal(await fields({ expected: current, action: 'answer', value: '覆盖' }), false);
  assert.equal(await page.locator('input').inputValue(), '用户输入');
  assert.deepEqual(Object.keys(after).sort(), ['editRevision','structureKey']);
});

test('generic discovery rejects login, ambiguous forms, and site-discarded writes', async t => {
  const page = await open(t, '<form><input aria-label="学校" required></form><form><input aria-label="专业" required></form>');
  const fields = extra => probe(page, 'fields', { discoverFields: true, ...extra });
  assert.equal(await fields(), null);
  await page.locator('form').last().evaluate(el => el.remove());
  await page.locator('form').evaluate(el => el.insertAdjacentHTML('beforeend', '<input type="password">'));
  assert.equal(await fields(), null);
  await page.locator('[type="password"]').evaluate(el => el.remove());
  await page.locator('input').evaluate(el => {
    el.addEventListener('input', () => setTimeout(() => { el.value = ''; }, 30));
  });
  assert.equal(await fields({ expected: await fields(), action: 'answer', value: '未能保留的答案' }), false);
  assert.equal(await page.locator('input').inputValue(), '');
});

test('native review reports only a fully valid known form, never clicks submit', async t => {
  const page = await open(t, '<form><input aria-label="学校" required><button type="submit">提交申请</button></form>');
  const review = () => probe(page, 'native_review');
  assert.equal(await review(), null);
  await page.locator('form').evaluate(form => form.addEventListener('submit', event => { event.preventDefault(); document.body.dataset.sent = '1'; }));
  await page.locator('input').fill('合成大学');
  assert.deepEqual(await review(), { verified: 1 });
  assert.equal(await probe(page, 'native_review', { action: 'submit' }), false);
  assert.equal(await page.locator('body').getAttribute('data-sent'), null);
  for (const markup of ['<input hidden required aria-label="隐藏题目">','<div role="combobox" aria-required="true"></div>',
    '<input type="checkbox" required checked aria-label="同意条款">','<span role="alert">请检查输入</span>','<span class="error">有一项未完成</span>',
    '<div data-required="true"><span>自定义必填</span></div>','<button type="button">提交申请</button>']) {
    await page.locator('form').evaluate((form, html) => form.insertAdjacentHTML('beforeend', html), markup);
    assert.equal(await review(), null);
    await page.locator('form > :last-child').evaluate(el => el.remove());
  }
  await page.locator('button').evaluate(button => { button.disabled = true; });
  assert.equal(await review(), null);
});

test('native discovery offers at most eight questions at once', async t => {
  const inputs = Array.from({ length: 12 }, (_, i) => '<input required aria-label="问题' + i + '">').join('');
  const page = await open(t, '<form>' + inputs + '</form>');
  const card = await probe(page, 'fields', { discoverFields: true });
  assert.equal(card.questions.length, 8);
});
