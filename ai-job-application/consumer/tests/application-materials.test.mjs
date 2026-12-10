import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { officialDestination } from '../extension/autofill-contract.js';
import { applicationMaterials } from '../extension/application-materials.js';

const urls = {
  feishu: 'https://fixture.jobs.feishu.cn/campus/resume/7700000000000000000/apply',
  moka: 'https://app.mokahr.com/campus_apply/fixture/1#/job/289073ec-eefa-46cf-9211-68ded48f0103/apply',
  beisen: 'https://fixture.zhiye.com/form?fromPage=job&jobAdId=289073ec-eefa-46cf-9211-68ded48f0103',
};
let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => browser?.close());

async function open(t, platform, html) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(urls[platform]);
  const base = { target: officialDestination(urls[platform]), taskId: 'synthetic', jobId: 'synthetic-job', expiresAt: Date.now() + 60_000 };
  const run = (args = {}) => page.evaluate(applicationMaterials, { ...base, mode: 'inspect', ...args });
  const fill = (kind, materials, args = {}) => run({ ...args, mode: 'fill', kind, materials });
  return { page, run, fill };
}
const feishu = `
<form class="resumeEditForm-wrapper">
<div class="applyFormModuleWrapper__abc" id="works"><span class="applyFormModuleWrapper-text">作品</span><button type="button">＋ 添加</button></div>
<div class="applyFormModuleWrapper__abc" id="award"><span class="applyFormModuleWrapper-text">荣誉获奖</span><button type="button">+添加</button></div>
<section><h3>简历附件</h3><input type="file" aria-label="简历附件"><button type="submit">提交申请</button></section></form>
<script>
 window.addCount = { works: 0, award: 0 }; window.submits = 0;
 document.forms[0].onsubmit = event => { event.preventDefault(); submits++; };
 for (const id of ['works','award']) {
   const root = document.getElementById(id);
   root.querySelector('button').onclick = () => {
     addCount[id]++;
     setTimeout(() => {
       const row = document.createElement('div');
       row.className = 'apply-form-array-card__demo';
       row.innerHTML = id === 'works'
         ? '<label>作品链接<input></label><div class="ud-formily-item"><div class="ud-formily-item-label-content"><label>作品附件</label></div><input type="file" accept=".pdf,image/*" style="display:none"></div><label>描述<textarea></textarea></label>'
         : '<label>获奖名称<input></label><label>描述<textarea></textarea></label>';
       root.appendChild(row);
     }, 80);
   };
 }
</script>`;
const portfolio = { id: 'one', title: '海报', url: 'https://example.test/design', description: '设计说明',
  attachment: { name: 'poster.png', type: 'image/png', base64: 'iVBORw0KGgo=' } };

test('omitting an unopened optional section does not create a record; a required upload stays outstanding', async t => {
  const { page, run } = await open(t, 'feishu', feishu);
  await page.locator('#award').evaluate(el => el.insertAdjacentHTML('beforeend', '<label>证明附件<input required type="file"></label>'));
  assert.deepEqual((await run()).requiredKinds, ['award']);
  assert.match((await run({ mode: 'omit', kind: 'portfolio' })).message, /已留空/);
  const award = await run({ mode: 'omit', kind: 'award' });
  assert.equal(award.completed, false);
  assert.match(award.message, /必填/);
  assert.deepEqual(await page.evaluate(() => [addCount, submits]), [{works: 0, award: 0}, 0]);
});

test('absence uses the official option or a literal instruction and preserves existing material', async t => {
  const { page, run } = await open(t, 'feishu', '<section><h3>作品（必填）</h3><label><input type="checkbox">无作品</label></section>' +
    '<section><h3>获奖情况</h3><textarea required placeholder="若无请填写「无」"></textarea></section>');
  assert.deepEqual((await run()).requiredKinds, ['portfolio','award']);
  assert.equal((await run({ mode: 'omit', kind: 'portfolio' })).completed, true);
  assert.equal(await page.getByRole('checkbox').isChecked(), true);
  await page.locator('section').first().evaluate(el => el.insertAdjacentHTML('beforeend', '<label>必填附件<input type="file" required></label>'));
  assert.equal((await run({ mode: 'omit', kind: 'portfolio' })).completed, false);
  assert.equal((await run({ mode: 'omit', kind: 'award' })).completed, true);
  assert.equal(await page.locator('textarea').inputValue(), '无');
  await page.locator('textarea').fill('已有获奖说明');
  assert.equal((await run({ mode: 'omit', kind: 'award' })).completed, false);
  assert.equal(await page.locator('textarea').inputValue(), '已有获奖说明');
});

test('detects collapsed Feishu sections, fills selected records and files once, and excludes application submission', async t => {
  const { page, run, fill } = await open(t, 'feishu', feishu);
  assert.deepEqual(await run(), { kinds: ['portfolio','award'], requiredKinds: [] });
  assert.deepEqual(await page.evaluate(() => addCount), { works: 0, award: 0 });
  const selections = [portfolio, { id: 'two', title: '文档', description: '项目文档', attachment: { name: 'mock.pdf', type: 'application/pdf', base64: 'JVBERi0=' } }];
  const result = await fill('portfolio', selections);
  assert.equal(result.completed, true, result.message);
  assert.deepEqual(await page.locator('#works textarea').evaluateAll(nodes => nodes.map(el => el.value)), ['设计说明','项目文档']);
  assert.deepEqual(await page.locator('#works input[type=file]').evaluateAll(nodes => nodes.map(el => [el.files[0].name,el.files[0].type,el.files[0].size])),
    [['poster.png','image/png',8],['mock.pdf','application/pdf',5]]);
  assert.equal((await fill('portfolio', selections)).completed, true);
  assert.deepEqual(await page.evaluate(() => [addCount, submits, document.querySelector('section input').files.length]), [{ works: 2, award: 0 }, 0, 0]);
  assert.deepEqual(await page.evaluate(() => ['#works textarea','#award button','section input'].map(selector => __knowviaMaterialSections.contains(document.querySelector(selector)))), [true,true,false]);
});

test('preserves populated rows and later user changes, and reports conflicting duplicate controls', async t => {
  const { page, fill } = await open(t, 'moka', `
    <div data-nav-id="block-award"><h3>获奖情况</h3><fieldset><input aria-label="获奖名称" value="已有奖项"></fieldset>
      <fieldset><input aria-label="获奖名称"><textarea aria-label="获奖描述"></textarea></fieldset></div>`);
  const award = { id: 'award', title: '合成奖项', description: '合成说明' };
  assert.equal((await fill('award', [award])).completed, true);
  const inputs = page.locator('fieldset input');
  assert.equal(await inputs.first().inputValue(), '已有奖项');
  await inputs.last().fill('用户修改');
  assert.equal((await fill('award', [award])).completed, false);
  assert.equal(await inputs.last().inputValue(), '用户修改');
  await page.locator('fieldset').last().evaluate(el => el.insertAdjacentHTML('beforeend','<textarea aria-label="获奖描述"></textarea>'));
  assert.match((await fill('award', [award])).message, /多个/);
});

test('recognizes Beisen certificate fields without a heading and keeps neighboring fields untouched', async t => {
  const { page, run, fill } = await open(t, 'beisen', `<div class="ux-standard-form"><div class="form" name="cert">
    <div class="form-item"><div class="form-item__title"><label>证书名称</label></div><input placeholder="请输入"></div>
    <div class="form-item"><div class="form-item__title"><label>获得时间</label></div><input placeholder="请输入"></div>
    </div><div class="form" name="profile"><label>姓名<input></label></div></div>`);
  assert.deepEqual(await run(), { kinds: ['certificate'], requiredKinds: [] });
  const result = await fill('certificate', [{ id: 'cert', title: '测试证书' }]);
  assert.equal(result.completed, true, result.message);
  assert.deepEqual(await page.locator('input').evaluateAll(nodes => nodes.map(el => el.value)), ['测试证书','','']);
});

test('binds writes to the active job and current document, including asynchronous mounts', async t => {
  const { page, run, fill } = await open(t, 'feishu', feishu);
  assert.deepEqual(await run({ expiresAt: Date.now() - 1 }), { kinds: [] });
  assert.equal((await fill('portfolio', [portfolio], { target: officialDestination(urls.beisen) })).completed, false);
  await page.locator('#works button').evaluate(el => el.addEventListener('click', () => setTimeout(() => { window.__knowviaAutofillCancelled = 'synthetic'; }, 10)));
  const result = await fill('portfolio', [portfolio]);
  assert.equal(result.completed, false);
  await page.locator('#works textarea').waitFor();
  assert.equal(await page.locator('#works textarea').inputValue(), '');
  await page.evaluate(() => { delete window.__knowviaAutofillCancelled; history.replaceState({}, '', location.pathname.replace('7700','7701')); });
  assert.deepEqual(await run(), { kinds: [] });
});

test('pending additions survive a timeout, and duplicate destinations and submit controls require manual action', async t => {
  const { page, fill } = await open(t, 'feishu', '<form><section><h3>作品</h3><button type="button" onclick="window.clicks=(window.clicks||0)+1">添加</button></section></form>');
  const material = { id: 'link', title: '作品 A', url: 'https://example.test/a' };
  assert.match((await fill('portfolio', [material])).message, /加载/);
  await page.locator('section').evaluate(el => el.insertAdjacentHTML('beforeend','<label>作品链接<input></label>'));
  assert.equal((await fill('portfolio', [material])).completed, true);
  assert.equal(await page.evaluate(() => window.clicks), 1);
  await page.locator('form').evaluate(el => el.insertAdjacentHTML('beforeend','<section><h3>作品</h3><input aria-label="作品链接"></section>'));
  assert.match((await fill('portfolio', [material])).message, /多个/);
  await page.locator('form').evaluate(el => { el.innerHTML = '<section><h3>获奖</h3><button>添加</button></section>'; el.onsubmit = e => { e.preventDefault(); window.submitted = true; }; });
  assert.equal((await fill('award', [{ id: 'a', title: '合成奖项' }])).completed, false);
  assert.equal(await page.evaluate(() => !!window.submitted), false);
});

test('an unsupported or site-rejected attachment is reported without adding a duplicate', async t => {
  const { page, fill } = await open(t, 'feishu', feishu);
  const invalid = await fill('portfolio', [{ ...portfolio, attachment: { ...portfolio.attachment, name: 'x.exe' } }]);
  assert.equal(invalid.completed, false);
  assert.equal(await page.evaluate(() => addCount.works), 0);
  await page.locator('#works').evaluate(el => el.addEventListener('input', e => { if (e.target.type === 'file') e.target.value = ''; }));
  assert.equal((await fill('portfolio', [portfolio])).completed, false);
  assert.equal((await fill('portfolio', [portfolio])).completed, false);
  assert.equal(await page.evaluate(() => addCount.works), 1);
});

test('distinct selected records may share a title, and a late file widget gets the selected bytes', async t => {
  const { page, fill } = await open(t, 'feishu', feishu);
  const same = [{ id: 'first', title: '挑战赛', description: '校级' }, { id: 'second', title: '挑战赛', description: '省级' }];
  const awards = await fill('award', same);
  assert.equal(awards.completed, true, awards.message);
  assert.deepEqual(await page.locator('#award textarea').evaluateAll(nodes => nodes.map(el => el.value)), ['校级','省级']);
  await page.locator('#works button').evaluate(el => {
    el.onclick = () => {
      const root = el.parentElement;
      root.insertAdjacentHTML('beforeend', '<fieldset><input aria-label="作品链接"><textarea aria-label="描述"></textarea></fieldset>');
      setTimeout(() => root.querySelector('fieldset').insertAdjacentHTML('beforeend', '<input type=file aria-label="作品附件">'), 180);
    };
  });
  const work = await fill('portfolio', [portfolio]);
  assert.equal(work.completed, true, work.message);
  assert.equal(await page.locator('#works input[type=file]').evaluate(el => el.files[0].name), 'poster.png');
});

test('the generic field exclusion follows section replacements and leaves unrelated sections eligible', async t => {
  const { page, run } = await open(t, 'moka', '<section id="scope"><h3>获奖记录</h3><input aria-label="获奖名称"></section><section><h3>教育经历</h3><input aria-label="作品链接"></section>');
  assert.deepEqual(await run(), { kinds: ['award'], requiredKinds: [] });
  await page.locator('#scope').evaluate(el => { el.outerHTML = '<section id="scope"><h3>资格证书</h3><input aria-label="证书名称"></section>'; });
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input')].map(el => __knowviaMaterialSections.contains(el))), [true,false]);
});

test('recognizes a Feishu upload receipt after the widget replaces the file input', async t => {
  const { page, fill } = await open(t, 'feishu', feishu);
  await page.locator('#works').evaluate(root => root.addEventListener('change', e => {
    if (e.target.type !== 'file') return;
    const name = document.createElement('span');
    name.className = 'uploadFile-loadedFilename sofiaBold';
    name.textContent = e.target.files[0].name;
    e.target.replaceWith(name);
  }));
  const work = await fill('portfolio', [portfolio]);
  assert.equal(work.completed, true, work.message);
  assert.equal(await page.locator('.uploadFile-loadedFilename').textContent(), 'poster.png');
  assert.equal((await fill('portfolio', [portfolio])).completed, true);
  assert.equal(await page.evaluate(() => addCount.works), 1);
});
