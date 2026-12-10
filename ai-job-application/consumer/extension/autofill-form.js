// This function is serialized by chrome.scripting. Keep every dependency inside it.
export async function fillOfficialApplication(input) {
  const active = globalThis.__knowviaAutofillRun;
  if (active) return active.taskId === input.taskId ? active.promise : { state: 'waiting_form', fields: [] };
  const slot = { taskId: input.taskId, promise: null };
  globalThis.__knowviaAutofillRun = slot;
  slot.promise = Promise.resolve().then(perform).finally(() => {
    if (globalThis.__knowviaAutofillRun === slot) delete globalThis.__knowviaAutofillRun;
  });
  return slot.promise;

  async function perform() {
    const pageDocument = document;
    const pageRoot = document.documentElement;
    const { taskId, target, profile } = input;
    const system = target.system || 'moka';
    const fields = [];
    const checks = [];
    const observed = new Set();
    const handled = new Set();
    const norm = value => String(value ?? '').trim();
    const settleMs = 120;
    const pause = (ms = settleMs) => new Promise(resolve => setTimeout(resolve, ms));
    let verifyAfter = 0;
    function add(field, status, message, technical = false) {
      const result = { field, status, message, ...(technical ? { technical: 'field_readback' } : {}) };
      fields.push(result);
      return result;
    }
    const visible = node => Boolean(node?.isConnected && node.getClientRects().length && !node.closest('[hidden],[inert]')
      && getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).display !== 'none');
    const unavailable = found => found.control.disabled || found.control.getAttribute('aria-disabled') === 'true'
      || found.wrapper?.getAttribute('aria-disabled') === 'true';
    const invalid = found => unavailable(found)
      || found.control.getAttribute('aria-invalid') === 'true' || found.control.validity?.valid === false
      || found.wrapper?.matches('.ud-formily-item-error,.form-item__error') || Boolean(found.wrapper?.querySelector('.atsx-form-item-control.has-error'))
      || Boolean(found.wrapper && [...found.wrapper.querySelectorAll('[aria-invalid="true"],.ud-formily-item-error,.form-item__error')].some(visible))
      || found.wrapper?.getAttribute('aria-invalid') === 'true' || (found.control.tagName === 'SELECT'
        && [...found.control.selectedOptions].some(option => option.disabled || option.closest('optgroup')?.disabled));
    const verificationInput = 'input[autocomplete="one-time-code"],input[placeholder*="验证码"],input[name*="captcha" i]';
    const verificationFrame = 'iframe[title*="captcha" i],iframe[title*="安全验证"]';
    const loginBlocked = () => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[class*="login-"],[class*="Login-"]')]
      .filter(visible)
      .some(node =>
        (/登录|登入|sign.?in|log.?in/i.test(node.textContent) && [...node.querySelectorAll('input')].some(visible))
        || (/安全验证|人机验证|验证码|security (?:check|verification)|captcha/i.test(node.textContent)
          && [...node.querySelectorAll(verificationInput + ',' + verificationFrame)].some(visible)));
    function routeMatches(url) {
      if (url.origin !== target.origin || url.username || url.password
        || url.pathname.replace(/\/$/, '') !== target.pathname.replace(/\/$/, '')) return false;
      if (system === 'moka') return target.origin === 'https://app.mokahr.com'
        && /^\/(campus_apply|apply)\/[\w-]+(?:\/\d+)?\/?$/.test(url.pathname)
        && /^[a-f\d-]{36}$/i.test(target.jobId)
        && [...url.searchParams].every(([key, value]) => key === 'pure' && value === '1')
        && new RegExp(`^#/job/${target.jobId}/apply(?:\\?[^#]*)?$`, 'i').test(url.hash);
      if (system === 'feishu') return /^https:\/\/[a-z0-9-]+\.jobs\.feishu\.cn$/.test(target.origin)
        && /^[\w-]+$/.test(target.site) && /^\d+$/.test(target.jobId)
        && url.pathname.replace(/\/$/, '') === `/${target.site}/resume/${target.jobId}/apply` && !url.search && !url.hash;
      if (system === 'beisen') return /^https:\/\/[a-z0-9-]+\.zhiye\.com$/.test(target.origin)
        && url.pathname.replace(/\/$/, '') === '/form' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(target.jobId)
        && [...url.searchParams.keys()].every(key => ['fromPage', 'jobAdId', 'userId'].includes(key))
        && url.searchParams.getAll('userId').length <= 1
        && (!url.searchParams.has('userId') || /^\d{1,20}$/.test(url.searchParams.get('userId')))
        && url.searchParams.getAll('fromPage').length === 1
        && url.searchParams.get('fromPage') === 'job' && url.searchParams.getAll('jobAdId').length === 1
        && url.searchParams.get('jobAdId')?.toLowerCase() === target.jobId && !url.hash;
      return false;
    }
    function guard() {
      if (globalThis.__knowviaAutofillCancelled === taskId || (Number.isFinite(input.expiresAt) && Date.now() >= input.expiresAt)) throw new Error('cancelled');
      if (input.editRevision !== undefined) {
        const binding = globalThis.__knowviaApplicationObserver;
        if (binding?.taskId !== taskId || binding.jobId !== input.jobId || binding.editRevision !== input.editRevision)
          throw new Error('user_edited');
      }
      if (document !== pageDocument || document.documentElement !== pageRoot || !routeMatches(new URL(location.href))) throw new Error('page');
      if (loginBlocked()) throw new Error('login');
    }
    const titles = {
      name: ['姓名'], phone: ['手机号码', '手机号', '联系电话', '手机'], email: ['邮箱', '电子邮箱', '电子邮件'],
      age: ['年龄'], birthDate: ['出生日期(年龄)', '出生日期（年龄）', '出生日期', '出生年月', '生日'],
      school: ['学校名称', '学校', '毕业院校'], major: ['专业名称', '专业'], degree: ['学历'],
      startDate: ['入学时间', '入学日期', '开始时间'], endDate: ['毕业时间', '毕业日期', '结束时间'], range: ['就读时间', '起止时间'],
      employer: ['公司名称', '实习公司', '公司'], projectName: ['项目名称'], position: ['职位名称','职位','岗位名称'],
      projectRole: ['项目角色','担任角色'], description: ['描述','实习描述','工作描述','项目描述','项目介绍','职责描述'],
      link: ['项目链接'],
    };
    const wrapperSelector = { moka: '[class*="apply-field-"], label[data-field]',
      feishu: '.ud-formily-item[data-form-field-name],form.atsx-form .atsx-form-item', beisen: '.fields-col .form-item' }[system];
    const wrappers = root => root ? [...root.querySelectorAll(wrapperSelector)].filter(visible) : [];
    const title = wrapper => norm(wrapper.querySelector({ moka: '[class^="title-"], [data-field-title]',
      feishu: '.ud-formily-item-label-content label,.atsx-form-item-label label', beisen: '.form-item__title label' }[system])?.textContent).replace(/\s+|[＊*：:]/g, '');
    const required = wrapper => Boolean(wrapper?.querySelector({ moka: '[class*="required-asterisk-"]',
      feishu: '.ud-formily-item-asterisk,.atsx-form-item-label label.atsx-form-item-required', beisen: '.form-item__required' }[system]));
    const feishuKeys = { name: 'name', phone: 'mobile', email: 'email', age: 'age', birthDate: 'birthday',
      school: 'school', major: 'field_of_study', degree: 'degree', range: 'start_end_time' };
    function customContainer(control) {
      return control?.closest('[class*="sd-Select-container-"],.ud__select__selector,.phoenix-select,.atsx-select');
    }
    function locate(root, key) {
      const matches = wrappers(root).filter(wrapper => system === 'feishu'
        ? (wrapper.matches('.atsx-form-item') ? titles[key].includes(title(wrapper)) : feishuKeys[key] ? wrapper.dataset.formFieldName === feishuKeys[key] || key === 'range' && title(wrapper) === '起止时间'
          : titles[key].includes(title(wrapper))) : titles[key].includes(title(wrapper)));
      if (matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'missing' };
      const wrapper = matches[0];
      let controls = [...wrapper.querySelectorAll('input,select,textarea')].filter(visible)
        .filter(node => !/^(hidden|password|checkbox|radio|file|submit|button)$/i.test(node.type)
          && !/密码|验证码|校验码|password|captcha|otp/i.test(`${node.name} ${node.placeholder} ${node.autocomplete}`));
      if (key === 'phone') {
        const exact = controls.filter(node => /^(请输入)?(手机号|手机号码|11位手机号)$/.test(node.placeholder));
        if (exact.length) controls = exact;
      }
      const custom = wrapper.querySelector('.ud__select__selector,.phoenix-select,.atsx-select-selection[role="combobox"]');
      if (custom?.matches('.atsx-select-selection') && visible(custom)) controls = [custom];
      if (!controls.length && custom && visible(custom)) controls = [custom];
      if (controls.length !== 1) return { status: controls.length ? 'ambiguous' : 'unsupported', wrapper };
      return { wrapper, control: controls[0] };
    }
    function valueOf(control) {
      if (control.tagName === 'SELECT') return control.value ? control.selectedOptions[0]?.textContent.trim() || '' : '';
      const container = customContainer(control);
      const selector = system === 'feishu' ? '.ud__select__selector__selectItem,.atsx-select-selection-selected-value'
        : system === 'beisen' ? '.phoenix-select__tagItem' : '[class*="sd-Input-display-value-"]';
      const displays = container ? [...container.querySelectorAll(selector)].filter(visible) : [];
      if (displays.length > 1) throw new Error('structure');
      if (container?.matches('.phoenix-select') && !displays.length) {
        const input = container.querySelector('.phoenix-select__input');
        const display = container.querySelector('.phoenix-select__tipEle');
        if (input && display && norm(input.value) === norm(display.textContent)) return norm(input.value);
      }
      if (container?.matches('.atsx-select-combobox') && !displays.length && control.getAttribute('aria-expanded') !== 'true')
        return norm(container.querySelector('input.atsx-select-search__field')?.value);
      return container ? norm(displays[0]?.textContent) : norm(control.value);
    }
    function sections(kind) {
      if (system === 'moka') return [...document.querySelectorAll(`[data-nav-id="block-${kind === 'basic' ? 'basicInfo' : 'educationInfo'}"]`)].filter(visible);
      if (system === 'feishu') {
        const classic = { basic: 'basicInfoSection', education: 'education', work: 'career', internship: 'internship', project: 'project' }[kind];
        const legacy = [...document.querySelectorAll('form.atsx-form .createFormSection-container > .resumeEditForm-' + classic)].filter(visible);
        return legacy.concat([...document.querySelectorAll('.resumeEditForm-wrapper .applyFormModuleWrapper-text')]
        .filter(node => visible(node) && norm(node.textContent) === ({ basic: '基本信息', education: '教育经历', internship: '实习经历', work: '工作经历', project: '项目经历' })[kind])
        .map(node => node.closest('[class*="applyFormModuleWrapper__"]')).filter(Boolean));
      }
      return [...document.querySelectorAll('.ux-standard-form > div.form[name]')].filter(visible).filter(form => {
        const labels = wrappers(form).map(title);
        return (kind === 'basic' ? ['姓名', '邮箱', '手机号码'] : ['学校名称', '专业名称', '开始时间', '结束时间']).every(label => labels.includes(label));
      });
    }
    function section(kind) {
      const matches = sections(kind);
      if (matches.length > 1) throw new Error('structure');
      return matches[0];
    }
    function blocks() {
      if (system === 'beisen') return sections('education');
      const root = section('education');
      const selector = system === 'feishu' ? '[class^="apply-form-array-card__"],.resumeEditForm-item.resumeEditForm-education' : ':scope > [class*="apply-fields-"]';
      return root ? [...root.querySelectorAll(selector)].filter(visible) : [];
    }
    function dispatch(resolve, types) {
      for (const type of types) {
        guard();
        const found = resolve();
        const current = found.control;
        if (!current || !visible(current) || unavailable(found)) throw new Error('structure');
        current.dispatchEvent(type === 'focusout' ? new FocusEvent(type, { bubbles: true }) : new Event(type, { bubbles: true }));
      }
    }
    function setNative(control, value, resolve, search = false) {
      guard();
      const prototype = control.tagName === 'SELECT' ? HTMLSelectElement.prototype
        : control.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(control, value);
      dispatch(resolve, search ? ['input', 'change'] : ['input', 'change', 'blur', 'focusout']);
    }
    function dateValue(value) {
      if (!/^\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?$/.test(value.trim())
        && !/^\d{4}(?:([./-])\d{1,2}(?:\1\d{1,2})?)?$/.test(value.trim())) return null;
      const source = value.trim().replace(/年|月|[./]/g, '-').replace(/日$/, '').replace(/-$/, '');
      const match = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(source);
      if (!match || Number(match[1]) < 1900 || Number(match[1]) > 2200) return null;
      const [, year, rawMonth, rawDay] = match;
      const month = rawMonth?.padStart(2, '0');
      const day = rawDay?.padStart(2, '0');
      if (month && (+month < 1 || +month > 12)) return null;
      if (day && (+day < 1 || +day > new Date(+year, +month, 0).getDate())) return null;
      return { year, month, day, value: [year, month, day].filter(Boolean).join('-') };
    }
    function dateBounds(parsed) {
      const lastMonth = +(parsed.month || 12);
      return { start: Date.UTC(+parsed.year, +(parsed.month || 1) - 1, +(parsed.day || 1)),
        end: Date.UTC(+parsed.year, lastMonth - 1, +(parsed.day || new Date(+parsed.year, lastMonth, 0).getDate())) };
    }
    async function selectCustom(resolve, wanted, kind, field, stopForExisting) {
      const classic = resolve().control;
      if (classic.matches('.atsx-select-selection[role="combobox"]')) {
        if (!['school', 'degree'].includes(kind)) { add(field, 'unsupported', '此下拉框需要核对。'); return false; }
        guard();
        if (classic.getAttribute('aria-expanded') !== 'true') classic.click();
        if (kind === 'school') {
          const search = classic.querySelector('input.atsx-select-search__field');
          if (!search || search.disabled) { add(field, 'unsupported', '官网学校搜索框未就绪。'); return false; }
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, wanted);
          search.dispatchEvent(new Event('input', { bubbles: true }));
          // This tenant's editable combobox accepts a school entered as free text.
          if (classic.closest('.atsx-select-combobox')) {
            search.focus(); search.blur(); await pause(); guard();
            if (classic === resolve().control && valueOf(classic) === wanted && !invalid(resolve())) return true;
          }
        }
        for (let attempt = 0; attempt < 32; attempt++) {
          guard();
          if (classic !== resolve().control) throw new Error('structure');
          const list = document.getElementById(classic.getAttribute('aria-controls'));
          const choices = list && visible(list) ? [...list.querySelectorAll('.atsx-select-dropdown-menu-item')].filter(el =>
            visible(el) && !el.matches('[aria-disabled="true"],.atsx-select-dropdown-menu-item-disabled') && norm(el.textContent) === wanted) : [];
          if (choices.length === 1) {
            if (stopForExisting(resolve())) return false;
            choices[0].click();
            return true;
          }
          if (choices.length > 1 || classic.getAttribute('aria-expanded') !== 'true') break;
          await pause(90);
        }
        if (classic.getAttribute('aria-expanded') === 'true') classic.click();
        add(field, 'unsupported', '官网下拉框未返回唯一匹配选项。'); return false;
      }
      const monthDate = system === 'beisen' && /Date$/.test(kind);
      const parsed = monthDate ? dateValue(wanted) : null;
      if (kind !== 'degree' && !monthDate) { add(field, 'unsupported', '此自定义控件的交互尚未验证。'); return false; }
      if (monthDate && (!parsed?.month || parsed.day)) { add(field, 'unsupported', '日期控件无法保留简历日期精度。'); return false; }
      const menuSelector = system === 'feishu' ? '.ud__select__dropdown'
        : '.common-unmodeled-layer__layerContent .phoenix-selectList,.common-unmodeled-layer .phoenix-date-picker';
      const menus = () => [...document.querySelectorAll(menuSelector)].filter(visible);
      const before = new Set(menus());
      let found = resolve();
      const container = customContainer(found.control);
      const trigger = system === 'beisen' ? container?.querySelector('.phoenix-select__switchArrow') : container;
      if (!trigger || before.size) { add(field, 'ambiguous', '下拉菜单归属无法确认。'); return false; }
      guard(); trigger.click(); await pause(); guard();
      found = resolve();
      if (!found.control || !visible(found.control) || unavailable(found)) { add(field, 'invalid', '交互后字段发生变化。'); return false; }
      if (stopForExisting(found)) return false;
      const current = customContainer(found.control);
      const opened = menus().filter(menu => !before.has(menu));
      let owned = opened.length === 1 && current?.contains(opened[0]);
      if (opened.length === 1 && !owned) {
        const ids = `${current?.getAttribute('aria-controls') || ''} ${current?.getAttribute('aria-owns') || ''} ${found.control.getAttribute('aria-controls') || ''}`.split(/\s+/).filter(Boolean);
        owned = Boolean(opened[0].id && ids.includes(opened[0].id));
      }
      if (system === 'beisen' && opened.length === 1) {
        const active = [...document.querySelectorAll('.phoenix-select__placeHolder--active')].filter(visible);
        owned = active.length === 1 && current?.contains(active[0]);
      }
      if (!owned || opened.length !== 1) { add(field, 'ambiguous', '下拉菜单归属无法确认。'); return false; }
      if (monthDate) return selectBeisenMonth(resolve, opened[0], parsed, field, stopForExisting);
      const expected = system === 'beisen' ? ({ 硕士: '硕士研究生', 博士: '博士研究生' }[wanted] || wanted) : wanted;
      const optionSelector = system === 'feishu' ? '.ud__select__list__item' : '.phoenix-selectList__listItem';
      const labelSelector = system === 'feishu' ? '.ud__select__list__item__content' : '.phoenix-selectList__singleLabel';
      const options = [...opened[0].querySelectorAll(optionSelector)].filter(visible)
        .filter(node => !node.hasAttribute('disabled') && node.getAttribute('aria-disabled') !== 'true'
          && !/disabled/i.test(node.className))
        .filter(node => norm(node.querySelector(labelSelector)?.textContent ?? node.textContent) === expected);
      if (options.length !== 1) { add(field, options.length ? 'ambiguous' : 'unsupported', '下拉选项无法唯一精确匹配。'); return false; }
      guard();
      if (stopForExisting(resolve())) return false;
      options[0].click(); await pause(); guard();
      dispatch(resolve, ['blur', 'focusout']);
      return true;
    }
    async function selectBeisenMonth(resolve, menu, parsed, field, stopForExisting) {
      if (!menu.matches('.phoenix-date-picker') || !menu.querySelector('.phoenix-calendar-month-calendar')) {
        add(field, 'unsupported', '自定义日期结构尚未验证。'); return false;
      }
      function ready() {
        guard();
        const found = resolve();
        const active = [...document.querySelectorAll('.phoenix-select__placeHolder--active')].filter(visible);
        if (!visible(menu) || !found.control || !visible(found.control) || unavailable(found)
          || active.length !== 1 || !customContainer(found.control)?.contains(active[0])) throw new Error('structure');
        return !stopForExisting(found);
      }
      async function clickUnique(selector, text) {
        if (!ready()) return false;
        const nodes = [...menu.querySelectorAll(selector)].filter(visible)
          .filter(node => !node.hasAttribute('disabled') && node.getAttribute('aria-disabled') !== 'true'
            && !/disabled/i.test(node.className) && !/disabled/i.test(node.parentElement?.className || '') && (text === undefined || norm(node.textContent) === text));
        if (nodes.length !== 1) { add(field, nodes.length ? 'ambiguous' : 'unsupported', '日期选项无法唯一精确匹配。'); return false; }
        guard(); nodes[0].click(); await pause(); guard();
        return true;
      }
      const yearSelector = '.phoenix-calendar-month-panel-year-select';
      const year = () => {
        const nodes = [...menu.querySelectorAll(yearSelector)].filter(visible);
        const value = nodes.length === 1 ? norm(nodes[0].textContent).replace(/[^0-9]/g, '') : '';
        return /^\d{4}$/.test(value) ? value : null;
      };
      if (!year()) { add(field, 'unsupported', '日期面板年份无法确认。'); return false; }
      if (year() !== parsed.year) {
        if (!await clickUnique(yearSelector)) return false;
        for (let attempts = 0; attempts < 32; attempts++) {
          if (!ready()) return false;
          const years = [...menu.querySelectorAll('.phoenix-calendar-year-panel-year')].filter(visible)
            .filter(node => norm(node.textContent) === parsed.year);
          if (years.length) {
            if (!await clickUnique('.phoenix-calendar-year-panel-year', parsed.year)) return false;
            break;
          }
          const ranges = [...menu.querySelectorAll('.phoenix-calendar-year-panel-decade-select-content')].filter(visible);
          const range = ranges.length === 1 ? /^(\d{4})-(\d{4})$/.exec(norm(ranges[0].textContent)) : null;
          if (!range || +range[2] - +range[1] !== 9) { add(field, 'unsupported', '年份菜单范围无法确认。'); return false; }
          const direction = +parsed.year < +range[1] ? 'prev' : 'next';
          if (+parsed.year >= +range[1] && +parsed.year <= +range[2]) { add(field, 'unsupported', '日期选项无法唯一精确匹配。'); return false; }
          if (!await clickUnique(`.phoenix-calendar-year-panel-${direction}-decade-btn`)) return false;
        }
      }
      if (year() !== parsed.year) { add(field, 'invalid', '日期面板年份未保留。'); return false; }
      if (!await clickUnique('.phoenix-calendar-month-panel-cell a.phoenix-calendar-month-panel-month', `${+parsed.month}月`)) return false;
      dispatch(resolve, ['blur', 'focusout']);
      return true;
    }
    const ongoingDate = value => /^(?:至今|现在|迄今|present|ongoing)$/i.test(norm(value));
    async function writeFeishuOngoingEnd(resolve, field) {
      guard();
      const { control, wrapper } = resolve();
      observed.add(control);
      const boxes = () => [...resolve().wrapper.querySelectorAll('input[type="checkbox"]')].filter(box =>
        [...box.labels || []].some(label => visible(label) && /^(?:至今|仍在进行|目前仍在职|present)$/i.test(norm(label.textContent))));
      const verified = status => {
        const result = add(field, status, '已在官网核对「至今」。');
        checks.push({ result, verify: () => {
          const latest = resolve();
          const [box] = boxes();
          return visible(latest.control) && (ongoingDate(valueOf(latest.control)) || (!valueOf(latest.control) && box?.checked))
            && !latest.wrapper.matches('[aria-invalid="true"],.ud-formily-item-error')
            && ![...latest.wrapper.querySelectorAll('[aria-invalid="true"],.throne-biz-date-range-picker-error,.ud-formily-item-error')].some(visible);
        } });
      };
      const existing = valueOf(control);
      if (ongoingDate(existing)) return verified('existing');
      if (existing) return add(field, 'conflict', '简历记录为至今，官网已有结束日期，请核对。');
      const checkboxes = boxes();
      if (checkboxes.length === 1 && checkboxes[0].checked) return verified('existing');
      if (checkboxes.length === 1 && !checkboxes[0].disabled) {
        checkboxes[0].click();
        return verified('filled');
      }
      if (checkboxes.length || unavailable({ control, wrapper })) return add(field, 'unsupported', '官网的结束时间选项当前无法操作。');
      const panels = () => [...document.querySelectorAll('.throne-biz-date-range-picker-panel')].filter(visible);
      const before = panels();
      const linked = panel => (panel.id && control.getAttribute('aria-controls') === panel.id)
        || control.closest('.throne-biz-date-range-picker-input')?.contains(panel);
      let panel = before.length === 1 && linked(before[0]) ? before[0] : null;
      if (!panel) control.click();
      // The date picker may render its footer in a portal after the input click.
      for (let i = 0; !panel && i < 12; i++) {
        await pause(60); guard();
        const open = panels();
        if (open.length === 1 && (!before.includes(open[0]) || linked(open[0]))) {
          panel = open[0]; break;
        }
      }
      const options = panel ? [...panel.querySelectorAll('.throne-biz-date-range-picker-cell')].filter(node =>
        visible(node) && !node.closest('[disabled],[aria-disabled="true"]') && ongoingDate(node.textContent)) : [];
      if (options.length !== 1 || resolve().control !== control || valueOf(control))
        return add(field, 'unsupported', '简历记录为至今，未能在该结束日期面板确认可选的「至今」，请核对官网。');
      guard(); options[0].click(); await pause(); guard();
      verified('filled');
    }
    async function writeFeishuRange(resolveBlock, row, prefix) {
      const classic = () => locate(resolveBlock(), 'range').wrapper?.querySelector('.atsx-date-picker-period-month');
      if (classic()) {
        handled.add(locate(resolveBlock(), 'range').wrapper);
        const ends = () => [...classic().querySelectorAll('.atsx-date-picker-period-month-label')].filter(visible);
        if (ends().length !== 2) { add(prefix + '.dates', 'ambiguous', '无法区分开始和结束月份。'); return; }
        for (const [index, key] of ['startDate', 'endDate'].entries()) {
          const parsed = dateValue(row[key]);
          const ongoing = key === 'endDate' && ongoingDate(row[key]);
          const field = prefix + '.' + key;
          if (!ongoing && (!parsed?.month || parsed.day)) { add(field, 'unsupported', '请核对这段经历的起止月份。'); continue; }
          const wanted = ongoing ? '至今' : parsed.value;
          const read = () => norm(ends()[index]?.textContent).replace(/\s/g, '');
          const verified = () => read() === wanted && !classic().closest('.atsx-form-item')?.querySelector('.has-error,[aria-invalid="true"]');
          const existing = read();
          if (existing === wanted) { checks.push({ result: add(field, 'existing', '官网月份与简历一致。'), verify: verified }); continue; }
          if (existing !== 'YYYY-MM') { add(field, 'conflict', '官网已有不同月份，请核对。'); continue; }
          const panels = () => [...document.querySelectorAll('.atsx-date-picker-period-month-panel')].filter(visible);
          let panel;
          for (const part of ongoing ? ['year'] : ['year', 'month']) {
            guard();
            const end = ends()[index];
            const before = new Set(panels());
            const trigger = end.querySelector('.atsx-date-picker-period-month-label-' + part);
            if (!trigger) break;
            trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            trigger.click();
            await pause(60); guard();
            if (!end.matches('.atsx-date-picker-period-month-label-focus')) break;
            const open = panels();
            const fresh = open.filter(p => !before.has(p));
            panel = fresh.length === 1 ? fresh[0] : open.length === 1 ? open[0] : open.includes(panel) ? panel : null;
            if (!panel) break;
            const options = [...panel.querySelectorAll('.atsx-date-picker-period-month-panel-list-item')].filter(el => {
              const text = norm(el.textContent).replace(/月$/, '');
              return visible(el) && !/disabled/i.test(el.className) && (ongoing ? text === '至今' : /^\d+$/.test(text) && Number(text) === Number(parsed[part]));
            });
            if (options.length !== 1) break;
            options[0].click(); await pause(60); guard();
          }
          if (read() === wanted) checks.push({ result: add(field, 'filled', '官网年月已回读确认。'), verify: verified });
          else add(field, 'unsupported', '官网未确认此月份，请核对日期选择器。');
        }
        return;
      }
      const components = () => {
        const wrapper = locate(resolveBlock(), 'range').wrapper;
        const inputs = wrapper ? [...wrapper.querySelectorAll('.throne-biz-date-range-picker-input input')].filter(visible) : [];
        if (inputs.length !== 2) throw new Error('structure');
        return { wrapper, inputs };
      };
      let range;
      try { range = components(); } catch { add(`${prefix}.dates`, 'unsupported', '自定义日期结构尚未验证。'); return; }
      handled.add(range.wrapper);
      const resolve = index => () => { const current = components(); return { wrapper: current.wrapper, control: current.inputs[index] }; };
      // The site validates both ends together. Resolve an ongoing end before rechecking an existing start.
      const ongoing = ongoingDate(row.endDate);
      if (ongoing) await writeFeishuOngoingEnd(resolve(1), prefix + '.endDate');
      await write(resolve(0), row.startDate, prefix + '.startDate', 'startDate');
      if (!ongoing) await write(resolve(1), row.endDate, prefix + '.endDate', 'endDate');
    }
    async function write(resolve, wanted, field, kind) {
      guard();
      let found = resolve();
      if (found.status) { add(field, found.status, '无法唯一定位可填写字段。'); return; }
      const { control, wrapper } = found;
      observed.add(control);
      handled.add(wrapper);
      const mandatory = control.required || control.getAttribute('aria-required') === 'true' || required(wrapper);
      if (!wanted) { if (mandatory && !valueOf(control)) add(field, 'missing', '简历缺少此必填信息。'); return; }
      if (unavailable(found)) { add(field, 'unsupported', '字段当前不可编辑。'); return; }
      const allowedTypes = { name: ['text'], phone: ['text', 'tel'], email: ['text', 'email'], age: ['text', 'number'],
        employer: ['text','search'], projectName: ['text','search'], position: ['text','search'], projectRole: ['text','search'],
        description: ['textarea','text'], link: ['url','text'],
        birthDate: ['text', 'date', 'month'], school: ['text', 'search'], major: ['text', 'search'], degree: ['text'],
        startDate: ['text', 'date', 'month', 'number'], endDate: ['text', 'date', 'month', 'number'], yearPart: ['text', 'search'], monthPart: ['text', 'search'] };
      const custom = customContainer(control);
      if (!custom && control.tagName !== 'SELECT' && !allowedTypes[kind]?.includes(control.type)) { add(field, 'unsupported', '字段类型与简历信息不一致。'); return; }
      if (/Date$/.test(kind)) {
        const parsed = dateValue(wanted);
        if (!parsed) { add(field, 'invalid', '简历日期格式无效。'); return; }
        if (system === 'feishu' && (!parsed.month || parsed.day)) { add(field, 'unsupported', '日期控件无法保留简历日期精度。'); return; }
        wanted = parsed.value;
      }
      const compare = value => system === 'beisen' && kind === 'degree' ? ({ 硕士研究生: '硕士', 博士研究生: '博士' }[norm(value)] || norm(value)) : kind === 'yearPart' ? String(value).replace(/年$/, '')
        : kind === 'monthPart' && /^(0?[1-9]|1[0-2])月?$/.test(value) ? String(parseInt(value, 10)).padStart(2, '0') : norm(value);
      const comparable = value => compare(/Date$/.test(kind) ? dateValue(value)?.value || value : value);
      const remember = result => {
        if (!['filled', 'existing'].includes(result.status)) return;
        checks.push({ result, verify: () => {
          const latest = resolve();
          if (latest.control) { observed.add(latest.control); handled.add(latest.wrapper); }
          return latest.control && visible(latest.control) && !invalid(latest)
            && (customContainer(latest.control) || latest.control.tagName === 'SELECT' || allowedTypes[kind].includes(latest.control.type))
            && comparable(valueOf(latest.control)) === comparable(wanted);
        } });
      };
      function stopForExisting(current) {
        const existing = valueOf(current.control);
        if (!existing) return false;
        observed.add(current.control); handled.add(current.wrapper);
        const status = invalid(current) ? 'invalid' : comparable(existing) === comparable(wanted) ? 'existing' : 'conflict';
        remember(add(field, status, status === 'invalid' ? '页面校验未通过。' : '已检查字段原有内容。'));
        return true;
      }
      // Feishu dates can display an uncommitted value. Reuse the normal commit and readback path for an exact match.
      const needsDateCommit = system === 'feishu' && /Date$/.test(kind)
        && comparable(valueOf(control)) === comparable(wanted) && !invalid(found);
      if (!needsDateCommit && stopForExisting(found)) return;
      if (!custom && control.readOnly) { add(field, 'unsupported', '字段当前为只读。'); return; }
      if (/Date$/.test(kind)) {
        const parsed = dateValue(wanted);
        if ((control.type === 'date' && !parsed.day) || (control.type === 'month' && (!parsed.month || parsed.day))
          || (control.type === 'number' && parsed.month)) { add(field, 'unsupported', '日期控件无法保留简历日期精度。'); return; }
      }
      let expected = wanted;
      if (custom && system !== 'moka') {
        if (!await selectCustom(resolve, wanted, kind, field, stopForExisting)) return;
      } else if (custom) {
        const ready = current => current.control && visible(current.control) && !current.control.disabled
          && current.control.getAttribute('aria-disabled') !== 'true' && current.control.tagName === 'INPUT'
          && allowedTypes[kind].includes(current.control.type) && current.control.closest('[class*="sd-Select-container-"]');
        guard(); control.click(); await pause(); guard();
        found = resolve();
        if (!ready(found)) { add(field, 'invalid', '交互后字段发生变化。'); return; }
        if (stopForExisting(found)) return;
        if (!found.control.readOnly) { setNative(found.control, wanted, resolve, true); await pause(); guard(); }
        found = resolve();
        if (!ready(found)) { add(field, 'invalid', '交互后字段发生变化。'); return; }
        if (stopForExisting(found)) return;
        const dropdown = found.control?.closest('[class*="sd-Dropdown-container-"]') || found.wrapper;
        const options = [...dropdown.querySelectorAll('[class*="sd-Select-common-item-"]')].filter(visible)
          .filter(node => !node.hasAttribute('disabled') && node.getAttribute('aria-disabled') !== 'true')
          .filter(node => compare((node.querySelector('[class*="option-label-"]')?.textContent ?? node.textContent).trim()) === compare(wanted));
        if (options.length !== 1) { add(field, options.length ? 'ambiguous' : 'unsupported', '下拉选项无法唯一精确匹配。'); return; }
        guard(); options[0].click();
        await pause(); guard();
        dispatch(resolve, ['blur', 'focusout']);
      } else if (control.tagName === 'SELECT') {
        const options = [...control.options].filter(option => !option.disabled && !option.closest('optgroup')?.disabled && norm(option.textContent) === norm(wanted));
        if (options.length !== 1) { add(field, options.length ? 'ambiguous' : 'unsupported', '下拉选项无法唯一精确匹配。'); return; }
        expected = options[0].value; setNative(control, expected, resolve);
      } else {
        setNative(control, wanted, resolve, system === 'feishu' && /Date$/.test(kind));
        if (system === 'feishu' && /Date$/.test(kind)) {
          guard();
          const current = resolve().control;
          current.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          dispatch(resolve, ['blur', 'focusout']);
        }
      }
      // Native inputs often commit in the event handler. Yield to queued edits and
      // renders, then spend the full per-control wait only on an unsettled value.
      // The final sweep still covers both original readback windows for every write.
      verifyAfter = performance.now() + 2 * settleMs;
      const retainedValue = current => comparable(custom ? valueOf(current) : current.value) === comparable(custom ? wanted : expected);
      if (custom) await pause();
      else {
        await (globalThis.scheduler?.yield?.() ?? pause(0));
        guard();
        let settled = false;
        try {
          const latest = resolve();
          settled = latest.control && visible(latest.control) && !invalid(latest) && retainedValue(latest.control);
        } catch { /* A re-render can briefly leave multiple matching sections. */ }
        if (!settled) await pause();
      }
      guard();
      found = resolve();
      if (!found.control || !visible(found.control)) { add(field, 'invalid', '填写后字段已变化，无法回读。', true); return; }
      observed.add(found.control);
      handled.add(found.wrapper);
      const rejected = invalid(found);
      const retained = retainedValue(found.control);
      remember(add(field, retained && !rejected ? 'filled' : 'invalid',
        rejected ? '页面校验未通过。' : retained ? '已填写并回读确认。' : '页面未保留填写结果。', rejected || !retained));
    }
    async function fillExperiences(kind) {
      const root = section(kind);
      if (!root) return;
      const nameKey = kind === 'project' ? 'projectName' : 'employer';
      const roleKey = kind === 'project' ? 'projectRole' : 'position';
      const readCards = () => [...root.querySelectorAll('[class*="apply-form-array-card__"],.resumeEditForm-item')].filter(card => visible(card) && locate(card, nameKey).control);
      let cards = readCards();
      const normalized = value => norm(value).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
      const existing = (card, key) => normalized(locate(card, key).control?.value);
      const records = (profile.experiences ?? []).map(record => {
        if (record.role || record.kind === 'project') return record;
        // Some imported CVs put the job title on its own line immediately before a bold project heading.
        const titleLine = /^(?:职位[：:]\s*)?((?:AI|Agent|前端|后端|全栈|软件|算法)\s*开发(?:工程师|实习生)?|产品经理(?:实习生)?)\s*\r?\n\s*\*\*[^*\n]+\*\*/i.exec(record.description);
        return titleLine ? { ...record, role: titleLine[1] } : record;
      });
      if (root.closest('form.atsx-form') && ['internship', 'project'].includes(kind)) {
        const expected = records.filter(record => record.kind === kind && norm(record.name));
        while (cards.length < expected.length && cards.length === [...root.querySelectorAll('.resumeEditForm-item')].filter(visible).length) {
          guard();
          const buttons = [...root.querySelectorAll('.createFormSection-addBtn,.formOperate-addBtn')].filter(node =>
            visible(node) && norm(node.textContent) === '添加');
          if (buttons.length !== 1) break;
          buttons[0].click(); await pause(); guard();
          const changed = readCards();
          if (changed.length !== cards.length + 1) { add(kind, 'unsupported', '官网未确认新增的经历条目。'); break; }
          cards = changed;
        }
      }
      if (!cards.length && locate(root, nameKey).control) cards.push(root);
      const rows = cards.map(card => ({ card, name: existing(card, nameKey), role: existing(card, roleKey) }));
      if (root.matches('.createFormSection-placeholder') && !records.some(record => record.kind === kind) &&
          rows.every(row => !row.name && !row.role) && !wrappers(root).some(required) &&
          !root.querySelector('.createFormSection-required,[aria-required="true"],[required],.has-error')) return;
      const used = new Set();
      for (const [index, row] of rows.entries()) {
        const prefix = kind + '.' + index;
        const label = ({ internship: '实习经历', project: '项目经历', work: '工作经历' })[kind] + '第 ' + (index + 1) + ' 条';
        const confirmed = kind === 'internship' && profile.experienceMatches?.find(match =>
          match.jobId === input.jobId && normalized(match.siteName) === row.name);
        const matches = records.filter(record => {
          if (confirmed) return !used.has(record) && record.kind !== 'project' && normalized(record.name) === normalized(confirmed.sourceName);
          const sameName = normalized(record.name) === row.name;
          // A company already entered by the applicant can identify the record even if the PDF grouped internships under work.
          const anchored = kind === 'internship' && record.kind === 'work' && sameName && row.role && normalized(record.role) === row.role;
          if (record.kind !== kind && !anchored || used.has(record)) return false;
          if (row.name || row.role) return (!row.name || sameName) && (!row.role || normalized(record.role) === row.role);
          return !rows.some(other => other !== row && ((other.name && other.name === normalized(record.name)) ||
            (!other.name && other.role && other.role === normalized(record.role))));
        });
        if (!matches.length || (row.name || row.role) && matches.length !== 1) {
          const result = add(prefix, matches.length ? 'ambiguous' : 'missing', label + '无法与所选简历唯一对应，请核对这条经历。');
          if (kind === 'internship' && row.name && records.some(record => record.kind !== 'project')) {
            const siteName = norm(locate(row.card, nameKey).control?.value);
            if (siteName.length <= 200) result.siteName = siteName;
          }
          continue;
        }
        const record = matches[0];
        used.add(record);
        const resolve = () => {
          if (!root.isConnected || !row.card.isConnected || !root.contains(row.card)) throw new Error('user_edited');
          return row.card;
        };
        const first = fields.length;
        for (const [key, value] of [[nameKey, record.name], [roleKey, record.role], ['description', record.description], ['link', record.link]]) {
          const resolver = () => locate(resolve(), key);
          if (confirmed && (key === nameKey || key === roleKey) && existing(row.card, key)) continue;
          if (resolver().control) await write(resolver, value, prefix + '.' + key, key);
        }
        if (locate(resolve(), 'range').wrapper) {
          const start = dateValue(record.startDate), end = dateValue(record.endDate);
          if (start && end && dateBounds(start).start > dateBounds(end).end) add(prefix + '.dates', 'conflict', '简历的起止时间顺序有误。');
          else await writeFeishuRange(resolve, record, prefix);
        }
        for (const result of fields.slice(first)) {
          const key = result.field.split('.').pop();
          result.message = label + ' · ' + (({ startDate: '开始时间', endDate: '结束时间', dates: '起止时间' })[key] || titles[key]?.[0] || key) + '：' + result.message;
        }
      }
    }
    try {
      guard();
      if (input.structureKey !== undefined && globalThis.__knowviaApplicationObserver?.snapshot().structureKey !== input.structureKey)
        return { state: 'page_changed', fields };
      const basicSections = sections('basic');
      const educationSections = sections('education');
      if (input.inspectOnly && basicSections.length) return { state: 'inspection',
        experienceSections: system === 'feishu' ? ['internship', 'work', 'project'].filter(kind =>
          sections(kind).some(root => wrappers(root).some(wrapper => titles[kind === 'project' ? 'projectName' : 'employer'].includes(title(wrapper))) ||
            root.closest('form.atsx-form') && [...root.querySelectorAll('.createFormSection-addBtn')].some(visible))) : [],
        evidence: {
        phase: 'form', basic: Math.min(99, basicSections.length), education: Math.min(99, educationSections.length),
        supported: basicSections.length === 1 && (system === 'beisen' || educationSections.length <= 1),
      } };
      if (!basicSections.length) return {
        state: [...document.querySelectorAll('input[type="password"],' + verificationInput + ',' + verificationFrame)].some(visible)
          ? 'waiting_login' : 'waiting_form',
        fields,
      };
      if (basicSections.length !== 1 || (system !== 'beisen' && educationSections.length > 1)) return { state: 'needs_attention', fields: [{ field: 'form', status: 'ambiguous', message: '申请表区域不唯一。' }] };
      const basic = () => section('basic');
      let ageConflict = false;
      if (profile.age && (!/^\d{1,3}$/.test(profile.age) || +profile.age > 120)) { add('age', 'invalid', '简历年龄格式无效。'); ageConflict = true; }
      if (profile.birthDate) {
        const birth = dateValue(profile.birthDate);
        const today = new Date();
        if (!birth || dateBounds(birth).start > Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) {
          add('birthDate', 'invalid', '简历出生日期无效。'); ageConflict = true;
        }
        else if (profile.age && !ageConflict) {
          const now = new Date();
          const ageAt = (month, day) => now.getFullYear() - +birth.year
            - Number(now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day));
          const maxAge = ageAt(+(birth.month || 1), +(birth.day || 1));
          const lastMonth = +(birth.month || 12);
          const minAge = ageAt(lastMonth, +(birth.day || new Date(+birth.year, lastMonth, 0).getDate()));
          if (+profile.age < minAge || +profile.age > maxAge) {
            add('age', 'conflict', '简历年龄与出生日期不一致。'); add('birthDate', 'conflict', '简历年龄与出生日期不一致。'); ageConflict = true;
          }
        }
      }
      for (const key of ['name', 'phone', 'email', 'age', 'birthDate']) {
        if ((key === 'age' || key === 'birthDate') && ageConflict) continue;
        if (key === 'phone') {
          const wrapper = locate(basic(), key).wrapper;
          const display = wrapper?.querySelector('[class^="phoneNumber__"]');
          if (display && visible(display)) {
            const digits = value => norm(value).replace(/[\s()-]/g, '').replace(/^(?:\+86|0086)/, '');
            const correct = () => Boolean(profile.phone) && digits(display.textContent) === digits(profile.phone) && display.isConnected;
            if (correct()) {
              handled.add(wrapper);
              checks.push({ result: add(key, 'existing', '官网绑定手机号与简历一致。'), verify: correct });
            } else add(key, 'conflict', '请核对官网账户绑定的手机号。');
            continue;
          }
        }
        if (['age','birthDate'].includes(key) && locate(basic(), key).status === 'missing') continue;
        if (system === 'beisen' && key === 'phone') {
          const field = locate(basic(), key);
          const region = field.wrapper?.querySelector('.mobile-type-button .phoenix-button__wraper');
          if (region && /^(?:\+86|0086)?1[3-9]\d{9}$/.test(profile.phone)) {
            const national = profile.phone.replace(/^(?:\+86|0086)/, '');
            const current = norm(field.control?.value);
            if (current && current.replace(/^(?:\+86|0086)/, '') !== national) {
              add('phone', 'conflict', '官网已有不同的手机号，请核对。'); continue;
            }
            const regionName = () => norm(region.querySelector('.phoenix-button__content')?.textContent);
            if (regionName() !== '中国大陆') {
              const lists = () => [...document.querySelectorAll('.phoenix-selectList')].filter(visible);
              // A pre-existing popup may belong to another control. Never reuse it.
              if (lists().length) { add('phone', 'unsupported', '请先核对当前打开的下拉选项。'); continue; }
              region.click(); await pause(); guard();
              const menus = lists();
              const mainland = menus.length === 1 ? [...menus[0].querySelectorAll('.phoenix-selectList__listItem')].filter(el =>
                visible(el) && norm(el.textContent) === '中国大陆' && !/disabled/i.test(el.className)) : [];
              if (mainland.length === 1) { mainland[0].click(); await pause(); guard(); }
              if (regionName() !== '中国大陆') { add('phone', 'unsupported', '未能确认官网手机号地区。'); continue; }
            }
            const phone = locate(basic(), key);
            if (phone.control?.value && phone.control.value !== national &&
              phone.control.value.replace(/^(?:\+86|0086)/, '') === national) setNative(phone.control, national, () => locate(basic(), key));
            await write(() => locate(basic(), key), national, key, key);
            continue;
          }
        }
        if (profile[key] || !locate(basic(), key).status) await write(() => locate(basic(), key), profile[key], key, key);
      }
      const degreeValue = value => system === 'beisen' ? ({ 硕士研究生: '硕士', 博士研究生: '博士' }[value] || value) : value;
      const signature = block => Object.fromEntries(['school', 'major', 'degree'].map(key => [key, locate(block, key).control ? degreeValue(norm(valueOf(locate(block, key).control))) : '']));
      const initial = blocks().map((block, index) => ({ index, values: signature(block) }));
      function score(row, values) {
        if (values.school) return norm(row.school) === values.school ? 8 + Number(Boolean(values.major) && norm(row.major) === values.major) * 2 + Number(Boolean(values.degree) && degreeValue(norm(row.degree)) === values.degree) : 0;
        if (values.major) return norm(row.major) === values.major ? 4 + Number(Boolean(values.degree) && degreeValue(norm(row.degree)) === values.degree) : 0;
        return values.degree && degreeValue(norm(row.degree)) === values.degree ? 1 : 0;
      }
      const bindings = new Map();
      const used = new Set();
      for (const [index, row] of profile.education.entries()) {
        const candidates = initial.map(block => ({ ...block, score: score(row, block.values) })).filter(block => block.score);
        const best = Math.max(0, ...candidates.map(block => block.score));
        const matches = candidates.filter(block => block.score === best);
        const peerBest = matches.length === 1 ? Math.max(...profile.education.map(other => score(other, matches[0].values))) : 0;
        if (matches.length === 1 && best === peerBest && profile.education.filter(other => score(other, matches[0].values) === best).length === 1 && !used.has(matches[0].index)) {
          bindings.set(index, matches[0].index); used.add(matches[0].index);
        }
      }
      const remaining = profile.education.map((_, index) => index).filter(index => !bindings.has(index));
      const empty = initial.filter(block => !used.has(block.index) && Object.values(block.values).every(value => !value));
      if (remaining.length === 1 && empty.length === 1) bindings.set(remaining[0], empty[0].index);
      for (const [index, row] of profile.education.entries()) {
        const prefix = `education.${index}`;
        if (!bindings.has(index)) { add(prefix, initial.length ? 'ambiguous' : 'missing', '教育经历无法唯一关联，需要人工确认。'); continue; }
        const blockIndex = bindings.get(index);
        let anchor = initial[blockIndex].values;
        let boundElement = blocks()[blockIndex];
        const resolveBlock = () => {
          const current = blocks();
          if (current.length !== initial.length) throw new Error('structure');
          const anchors = Object.entries(anchor).filter(([, value]) => value);
          const candidates = anchors.length ? current.filter(block => anchors.every(([key, value]) => signature(block)[key] === value)) : [];
          if (candidates.length === 1) return candidates[0];
          if (!anchors.length && current.includes(boundElement)) return boundElement;
          if (!anchors.length && current.length === 1) return current[0];
          throw new Error('structure');
        };
        const range = locate(resolveBlock(), 'range');
        const start = dateValue(row.startDate);
        const end = dateValue(row.endDate);
        const reversed = start && end && dateBounds(start).start > dateBounds(end).end;
        if (reversed) {
          add(`${prefix}.startDate`, 'conflict', '入学日期与毕业日期顺序不一致。');
          add(`${prefix}.endDate`, 'conflict', '入学日期与毕业日期顺序不一致。');
        }
        const keys = range.wrapper || reversed ? ['school', 'major', 'degree'] : ['school', 'major', 'degree', 'startDate', 'endDate'];
        for (const key of keys) {
          const resolver = () => locate(resolveBlock(), key);
          if (row[key] || !resolver().status) await write(resolver, row[key], `${prefix}.${key}`, key);
          boundElement = resolveBlock(); anchor = signature(boundElement);
        }
        if (range.wrapper && !reversed) {
          handled.add(range.wrapper);
          if (system === 'feishu') {
            await writeFeishuRange(resolveBlock, row, prefix);
            continue;
          }
          const readComponents = () => [...locate(resolveBlock(), 'range').wrapper.querySelectorAll('.month-range-select input')].filter(visible);
          const validComponents = controls => controls.length === 4 && controls.every((control, position) => control.placeholder === (position % 2 ? '月' : '年'));
          if (!validComponents(readComponents())) {
            add(`${prefix}.dates`, 'unsupported', '自定义日期结构尚未验证。'); continue;
          }
          const components = () => {
            const controls = readComponents();
            if (!validComponents(controls)) throw new Error('structure');
            return controls;
          };
          for (const [offset, key] of ['startDate', 'endDate'].entries()) {
            if (!row[key]) { if (required(range.wrapper)) add(`${prefix}.${key}`, 'missing', '简历缺少此必填日期。'); continue; }
            const parsed = dateValue(row[key]);
            if (!parsed || parsed.day) { add(`${prefix}.${key}`, parsed ? 'unsupported' : 'invalid', '日期控件无法保留简历日期精度。'); continue; }
            if (!parsed.month && required(range.wrapper)) add(`${prefix}.${key}`, 'unsupported', '必填年月无法从仅年份信息补全。');
            const results = fields.length;
            for (const [part, wanted] of [parsed.year, parsed.month].entries()) {
              const resolver = () => ({ control: components()[offset * 2 + part], wrapper: locate(resolveBlock(), 'range').wrapper });
              if (wanted) await write(resolver, wanted, `${prefix}.${key}.${part ? 'month' : 'year'}`, part ? 'monthPart' : 'yearPart');
              else if (valueOf(resolver().control)) add(`${prefix}.${key}.month`, 'conflict', '页面月份超出简历日期精度。');
            }
            if (fields.length === results) add(`${prefix}.${key}`, 'missing', '简历缺少日期信息。');
          }
        }
      }
      if (system === 'feishu') for (const kind of ['internship', 'work', 'project']) await fillExperiences(kind);
      await pause(Math.max(settleMs, verifyAfter - performance.now())); guard();
      for (const check of checks) {
        let valid = false;
        try { valid = check.verify(); } catch { /* A changed field cannot be verified. */ }
        if (!valid) {
          check.result.status = 'invalid';
          check.result.message = '最终回读发现字段已变化或校验未通过。';
          check.result.technical = 'field_readback';
        }
      }
      let requiredIndex = 0;
      const formRoot = document.body;
      for (const wrapper of wrappers(formRoot).filter(required)) {
        if (handled.has(wrapper)) continue;
        const editable = [...wrapper.querySelectorAll('textarea,select,input')].filter(visible);
        if (editable.length === 1 && /^(?:textarea|select-one|text|email|tel|url|date|number)$/.test(editable[0].type)
          && valueOf(editable[0]) && !invalid({ control: editable[0], wrapper })) continue;
        const caption = title(wrapper);
        if (caption === '意向城市' && wrapper.matches('.atsx-form-item') && !editable.length) {
          const city = wrapper.querySelector('.atsx-form-item-children > div:only-child');
          if (city && !city.childElementCount && /^[\u4e00-\u9fa5]{2,12}$/.test(norm(city.textContent)) &&
            !/请选择|未填写|不限城市/.test(city.textContent) && !wrapper.querySelector('.has-error')) continue;
        }
        const knownLabel = ['意向城市','性别','民族','证件号码','户口所在地','现居住地','招聘信息来源','培养方式','是否有亲属或朋友在本公司工作？'].includes(caption) ||
          Object.values(titles).some(labels => labels.includes(caption));
        add(`required.${requiredIndex++}`, 'missing', knownLabel ? `请核对官网必填项「${caption}」。` : '页面还有未处理的必填项目。');
        wrapper.querySelectorAll('input,select,textarea,[aria-required="true"]').forEach(control => observed.add(control));
      }
      for (const control of formRoot.querySelectorAll('input[required],select[required],textarea[required],[aria-required="true"]')) {
        const unanswered = /^(checkbox|radio)$/.test(control.type) ? !control.checked
          : control.matches('input,select,textarea') ? !valueOf(control) : true;
        if (visible(control) && !control.disabled && !observed.has(control) && unanswered)
          add(`required.${requiredIndex++}`, 'missing', '页面还有未处理的必填项目。');
      }
      guard();
      return { state: fields.some(field => !['filled', 'existing'].includes(field.status)) ? 'needs_attention' : 'filled', fields };
    } catch (error) {
      if (error.message === 'user_edited') return { state: 'page_changed', fields };
      if (error.message === 'cancelled') return { state: 'cancelled', fields };
      if (error.message === 'login') return { state: 'waiting_login', fields };
      add('form', 'invalid', '页面或表单结构发生变化，已停止填写。');
      return { state: 'needs_attention', fields };
    }
  }
}

// Keep the existing direct-call entry compatible with the shared serialized implementation.
export const fillMokaApplication = fillOfficialApplication;
