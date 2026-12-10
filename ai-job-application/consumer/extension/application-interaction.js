// Serialized by chrome.scripting. The worker supplies the exact tab, document and URL.
export function applicationPageInteraction(input) {
  if (location.href !== input.address || globalThis.__knowviaAutofillCancelled === input.taskId) return null;
  const binding = globalThis.__knowviaApplicationObserver;
  const expectedRevision = input.editRevision ?? input.expected?.editRevision;
  const activePage = () => location.href === input.address && globalThis.__knowviaAutofillCancelled !== input.taskId &&
    binding === globalThis.__knowviaApplicationObserver && (!binding || (binding.taskId === input.taskId &&
      binding.address === input.address && (!input.jobId || binding.jobId === input.jobId))) &&
    (expectedRevision === undefined || binding?.editRevision === expectedRevision);
  if (!activePage()) return input.action ? false : null;
  const visible = el => el.getClientRects().length && !el.closest('[hidden],[inert],[aria-hidden="true"]') && getComputedStyle(el).visibility !== 'hidden';
  const enabled = el => !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true';
  const nodes = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const normalized = text => (text || '').trim().replace(/\s+/g, ' ');
  const label = el => normalized(el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.placeholder || '');
  const questionSignature = question => [question.label, question.type, question.options];
  const button = (root, pattern, includeDisabled = false) => {
    const found = nodes(root, 'button,[role="button"],input[type="submit"]').filter(el => (includeDisabled || enabled(el)) && pattern.test(normalized(el.innerText || el.value)));
    return found.length === 1 ? found[0] : null;
  };
  function write(el, value, readBack = true) {
    if (!activePage() || !el.isConnected || hasChallenge()) return false;
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype :
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    return !readBack || el.value === value;
  }
  async function waitFor(read) {
    if (!activePage()) return null;
    const ready = read();
    if (ready) return ready;
    return new Promise(resolve => {
      const observer = new MutationObserver(() => {
        const value = activePage() && read();
        if (value || !activePage()) finish(value || null);
      });
      const timeout = setTimeout(() => finish(activePage() ? read() || null : null), 500);
      function finish(value) {
        observer.disconnect();
        clearTimeout(timeout);
        resolve(value);
      }
      observer.observe(document.documentElement, { attributes: true, childList: true, characterData: true, subtree: true });
    });
  }
  // Detection reads the outer page's labels only. The challenge stays in the official UI.
  function hasChallenge() {
    if (binding) return binding.readChallenge();
    const widgets = 'iframe[title*="captcha" i],iframe[title*="安全验证"],iframe[title*="人机验证"],iframe[title*="challenge" i],iframe[src*="captcha" i],iframe[src*="challenges.cloudflare.com"],[class*="captcha-verify" i],[id*="captcha-verify" i],[class*="geetest_panel"],[class*="yidun_popup"]';
    if (nodes(document, widgets).length) return true;
    return nodes(document, '[role="dialog"],[role="alertdialog"],dialog,[class*="captcha" i],[id*="captcha" i]').some(el =>
      nodes(el, 'h1,h2,h3,h4,[role="heading"],span,p,div').concat(el).some(copy => !copy.childElementCount && !copy.closest('[contenteditable],textarea') &&
        /滑动.{0,8}(?:滑块|验证)|拖动.{0,8}滑块|完成.{0,8}拼图|人机验证|请完成安全验证|verify (?:that )?you are human|complete the security check/i.test(copy.textContent)));
  }
  const codeControls = () => nodes(document, 'input').filter(el => (el.autocomplete === 'one-time-code' ||
    /(?:短信|邮箱|邮件)?验证码|verification code|one.time code/i.test(label(el))) && !/图形|图片|captcha/i.test(label(el)));
  if (input.phase === 'inspect' || input.phase === 'entry') {
    if (input.action) return false;
    const hasDialog = nodes(document, 'dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]').length > 0;
    const hasLogin = hasChallenge() || codeControls().length > 0 || nodes(document, 'input[type="password"]').length > 0;
    const editableFields = Math.min(50, nodes(document, 'input,textarea,select,[contenteditable="true"],[role="combobox"]').filter(el =>
      enabled(el) && !el.matches('input[type="button"],input[type="submit"],input[type="reset"],input[type="image"],input[type="search"],input[type="password"],input[autocomplete="one-time-code"]') &&
      !el.closest('[role="search"],nav,header') && !/^(?:搜索职位关键词|搜索职位|搜索岗位|search (?:jobs|positions))$/i.test(label(el)) &&
      !/验证码|密码|captcha|passcode|verification code|one.time code/i.test(label(el))).length);
    const entries = nodes(document, 'a[href],button,[role="button"],[class*="STDeliverBtn-"] .phoenix-button__wraper').filter(el => enabled(el) &&
      !el.form && !el.closest('form,[role="form"]') && /^(?:申请职位|申请该职位|申请此职位|申请岗位|立即申请|立即投递|投递职位|投递|apply now|apply for (?:this )?(?:job|position))$/i.test(normalized(el.innerText || el.getAttribute('aria-label'))) &&
      (!el.matches('a[href]') || el.origin === location.origin && (!input.entryAddress || el.href === input.entryAddress)));
    const hasApplicationEntry = !hasLogin && !hasDialog && !editableFields && entries.length === 1;
    if (input.phase === 'entry') {
      if (!hasApplicationEntry || !activePage() || !binding) return false;
      entries[0].click();
      return true;
    }
    return { hasApplicationEntry, hasLogin, editableFields, hasDialog };
  }
  let card, perform;
  if (input.phase !== 'login' && hasChallenge()) return input.action ? false : null;
  if (input.phase === 'login') {
    const jobId = input.jobId ?? binding?.jobId;
    let history = globalThis.__knowviaApplicationLogin;
    if (!history || history.taskId !== input.taskId || history.jobId !== jobId || history.address !== input.address) {
      history?.stopWatching?.();
      history = globalThis.__knowviaApplicationLogin = { taskId: input.taskId, jobId, address: input.address };
    }
    if (hasChallenge()) {
      history.challenge = true;
      history.sentFor = undefined;
      return input.action ? false : { kind: 'verification', label: '请在官网完成人机验证', stage: 'challenge',
        canRequestCode: false, canVerify: false, ...(binding && { editRevision: binding.editRevision }) };
    }
    const codes = codeControls();
    if (codes.length !== 1) {
      if (!codes.length && nodes(document, 'form input:not([type="hidden"]),form textarea').length) {
        history.stopWatching?.();
        delete globalThis.__knowviaApplicationLogin;
        if (binding) binding.challengeDismissed = false;
      }
      return null;
    }
    const code = codes[0];
    const root = code.closest('.mobileLogin-formWrap') || code.closest('form,[role="dialog"],[role="alertdialog"]') || document;
    const sendLabel = /^(?:(?:获取|发送|重新获取|重新发送)(?:短信|邮箱|邮件)?验证码|重新发送|重新获取|(?:re)?send code)$/i;
    const loginLabel = /^(?:登录|登陆|登录并继续|验证并登录|验证|确认登录|log in|sign in|verify)$/i;
    const send = button(root, sendLabel, true);
    const login = button(root, loginLabel, true);
    const statusText = nodes(document, '[role="alert"],[role="status"],[aria-live],[class*="toast" i],[class*="error" i],p,span,small,div').filter(el =>
      (root.contains(el) || el.closest('[role="alert"],[role="status"],[aria-live],[class*="toast" i]')) && !el.childElementCount && !el.closest('[contenteditable],textarea,select'))
      .map(el => el.textContent.trim()).filter(text => text.length <= 160);
    const error = statusText.some(text => /(?:验证码|校验码).{0,10}(?:错误|不正确|有误|过期|失效)|(?:incorrect|invalid|expired) (?:verification )?code|(?:verification )?code (?:has )?expired/i.test(text));
    const countdown = nodes(root, 'button,[role="button"]').some(el =>
      /(?:\d{1,3}\s*(?:s|秒)\s*(?:后)?\s*(?:重新(?:发送|获取)|重发|再试)|(?:重新(?:发送|获取)|重发|resend).{0,8}\d{1,3}\s*(?:s|秒))/i.test(normalized(el.innerText)) ||
      el === history.sendControl && !enabled(el) && /^\(?\d{1,3}\s*(?:s|秒)\)?$/i.test(normalized(el.innerText)));
    if (send) history.sendControl = send;
    const sent = countdown || statusText.some(text => /(?:验证码|校验码)(?:已经?|发送)?发送成功|(?:验证码|校验码)已经?发送|^已发送(?:短信|邮件)?验证码|^(?:verification )?code (?:has been )?sent\b/i.test(text));
    if (sent) {
      history.challenge = false; history.sentFor = code;
      if (binding) binding.challengeDismissed = false;
    }
    const stage = error ? 'code_error' : history.sentFor === code ? 'sms_sent' :
      history.challenge || binding?.challengeDismissed ? 'challenge_closed' : 'ready';
    const findContacts = () => nodes(root, 'input').filter(el => el !== code && enabled(el) &&
      !el.closest('[role="combobox"]') && !/区号|country code|dial code/i.test(label(el)) &&
      (['tel','email'].includes(el.type) || /手机号|邮箱|电子邮件|email|phone/i.test(label(el))));
    const contacts = findContacts();
    const contact = contacts.length === 1 ? contacts[0] : null;
    const channel = contact ? (contact.type === 'email' || /邮箱|邮件|email/i.test(label(contact)) ? 'email' : 'phone') : undefined;
    const needsConsent = () => nodes(root, 'input[type="checkbox"],[role="checkbox"]').some(el => {
      const text = normalized([label(el), el.closest('.loginAgreement')?.textContent, el.closest('label')?.textContent, el.parentElement?.textContent,
        el.parentElement?.parentElement?.textContent].find(value => value && /隐私声明|隐私政策|服务协议|条款|privacy policy|terms of service/i.test(value)));
      return Boolean(text) && (el instanceof HTMLInputElement ? !el.checked : el.getAttribute('aria-checked') !== 'true');
    });
    const countryLabel = /区号|国家.?地区|country code|dial(?:ling|ing)? code/i;
    const countrySelector = '[data-cy="phonePrefix"],.atsx-phone-select [role="combobox"],[class*="country-code" i],[class*="countryCode"],[class*="area-code" i],[class*="areaCode"],[class*="dial-code" i]';
    const countryControls = phone => {
      let group = phone?.parentElement;
      for (let depth = 0; group && depth < 4 && group !== document.body; depth++, group = group.parentElement) {
        const control = nodes(group, ['select','[role="combobox"]','input[placeholder^="+"]',countrySelector].join(','))
          .filter(el => el !== phone && !el.contains(phone) && (el.matches(countrySelector) ||
            countryLabel.test(label(el)) || /^(?:\+\d{1,4})$/.test(normalized(el.innerText || el.placeholder)) ||
            el instanceof HTMLSelectElement && [...el.options].some(option => /\+\d{1,4}/.test(option.textContent))));
        const innermost = control.filter(el => !control.some(other => other !== el && el.contains(other)));
        if (innermost.length) return innermost;
        if (group === root) break;
      }
      return [];
    };
    const country = channel === 'phone' ? countryControls(contact) : [];
    const expectsCountry = country.length > 0 || Boolean(channel === 'phone' && contact.closest('.atsx-phone'));
    const mainland = /^(?:(?:中国大陆|中国内地|中国|China(?: Mainland)?)\s*)?[(（]?\+86[)）]?$/i;
    const countryText = control => normalized(control instanceof HTMLSelectElement ? control.selectedOptions[0]?.textContent :
      control instanceof HTMLInputElement ? control.value : (control.querySelector('[data-cy="selectedValue"]') || control).innerText);
    const selected = control => mainland.test(countryText(control)) ||
      control instanceof HTMLSelectElement && !/\+\d/.test(countryText(control)) && /^\+?86$/.test(control.value);
    const blank = control => !countryText(control) || /^(?:请选择(?:国家.?地区|区号)?|选择国家.?地区|select(?: country| code)?)$/i.test(countryText(control));
    const chooseCountry = async country => {
      if (selected(country)) return true;
      if (history.countryEdited || !blank(country) || !enabled(country) || hasChallenge() || country.form && country.type === 'submit') return false;
      if (country instanceof HTMLSelectElement) {
        const matches = [...country.options].filter(option => !option.disabled && mainland.test(normalized(option.textContent)));
        return matches.length === 1 && write(country, matches[0].value) && selected(country);
      }
      const choicesRoot = () => document.getElementById(country.getAttribute('aria-controls')) || document;
      const options = () => nodes(choicesRoot(), '[role="option"],li,[class*="select-option"],[class*="option-content"],span,div').filter(el => mainland.test(normalized(el.innerText)) &&
        el !== country && !el.contains(country) && !country.contains(el));
      if (!country.matches('[role="combobox"],button,[aria-haspopup]') && !country.matches(countrySelector)) return false;
      const before = new Set(options());
      const opened = country.getAttribute('aria-expanded') === 'true' && choicesRoot() !== document;
      if (!opened) country.click();
      const option = await waitFor(() => {
        const fresh = options().filter(el => opened || !before.has(el));
        const rows = fresh.filter(el => el.matches('[role="option"],li'));
        const choices = rows.length ? rows : fresh.filter(el => !fresh.some(other => other !== el && el.contains(other)));
        return choices.length === 1 && choices[0];
      });
      if (!option || !activePage() || hasChallenge() || history.countryEdited || !country.isConnected || !blank(country)) return false;
      option.click();
      return Boolean(await waitFor(() => {
        const controls = countryControls(findContacts()[0]);
        return controls.length === 1 && selected(controls[0]);
      }));
    };
    if (history.watchedRoot !== root) {
      history.stopWatching?.();
      const rememberEdit = event => {
        if (!event.isTrusted) return;
        const controls = findContacts();
        if ((event.type === 'input' || event.type === 'change') && controls.includes(event.target)) history.contactEdited = true;
        if (!controls.includes(event.target) && countryControls(controls[0]).some(control => control.contains(event.target))) history.countryEdited = true;
      };
      root.addEventListener('input', rememberEdit, true);
      root.addEventListener('change', rememberEdit, true);
      root.addEventListener('pointerdown', rememberEdit, true);
      root.addEventListener('keydown', rememberEdit, true);
      history.watchedRoot = root;
      history.stopWatching = () => {
        root.removeEventListener('input', rememberEdit, true);
        root.removeEventListener('change', rememberEdit, true);
        root.removeEventListener('pointerdown', rememberEdit, true);
        root.removeEventListener('keydown', rememberEdit, true);
      };
    }
    const prepare = async explicitRequest => {
      if (!activePage() || !contact || !code.isConnected || hasChallenge()) return 'unconfirmed';
      const resumeValue = normalized(channel === 'email' ? input.email : input.phone);
      const raw = explicitRequest && contact.value ? contact.value : resumeValue;
      const canonical = value => channel === 'phone' ? value.replace(/[\s-]/g, '').replace(/^(?:\+86|0086)(?=1[3-9]\d{9}$)/, '') : value.trim();
      const wanted = canonical(raw);
      if ((!explicitRequest && history.contactEdited && !contact.value) ||
          contact.value && canonical(contact.value) !== wanted) return 'user_edit';
      if (!wanted) return 'missing';
      if (expectsCountry && !country.length) return 'unconfirmed';
      if (country.length && (!/^1[3-9]\d{9}$/.test(wanted) || country.length !== 1 ||
          !await chooseCountry(country[0]))) return 'country_required';
      const current = () => {
        if (!activePage() || !code.isConnected || !root.contains(code) || hasChallenge()) return null;
        const found = findContacts();
        if (found.length !== 1) return null;
        const field = found[0];
        const email = field.type === 'email' || /邮箱|邮件|email/i.test(label(field));
        if (email !== (channel === 'email')) return null;
        return field;
      };
      const field = current();
      if (!field) return 'unconfirmed';
      if (field.value && canonical(field.value) !== wanted || !field.value && history.contactEdited) return 'user_edit';
      const dialVerified = field => {
        const live = channel === 'phone' ? countryControls(field) : [];
        return live.length === 0 ? !country.length && !input.expected?.countryCode : live.length === 1 && selected(live[0]);
      };
      if (!dialVerified(field)) return 'country_required';
      if (!field.value) {
        // Back off on a control that repeatedly discards writes. A replacement can be tried immediately.
        history.writes ??= new WeakMap();
        const previous = history.writes.get(field);
        if (!explicitRequest && previous?.attempts >= 3 && Date.now() - previous.at < 15000) return 'unconfirmed';
        history.writes.set(field, { attempts: (previous?.attempts || 0) + 1, at: Date.now() });
        if (!write(field, country.length ? wanted : raw, false)) return 'unconfirmed';
        // Controlled inputs can discard a write or replace the input on the next render.
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      const live = current();
      if (!live || !dialVerified(live) || canonical(live.value) !== wanted ||
          !live.validity.valid || live.getAttribute('aria-invalid') === 'true') return 'unconfirmed';
      return 'verified';
    };
    const explicitResend = send && enabled(send) && /重新|resend/i.test(normalized(send.innerText));
    card = { kind: 'verification', label: '输入官网短信或邮箱验证码', stage,
      canRequestCode: Boolean(send) && !countdown && (Boolean(explicitResend) || stage === 'challenge_closed' ||
        stage !== 'sms_sent' && history.requestedFor !== code),
      canVerify: Boolean(login) && enabled(code),
      ...(channel && send && { channel }), ...(expectsCountry && { countryCode: true }), ...(needsConsent() && { needsConsent: true }) };
    perform = async () => {
      if (input.action === 'prepare_contact') return Boolean(binding && input.jobId) && stage === 'ready' && prepare(false);
      const legacyResult = status => status === 'verified' || (status === 'country_required' ? 'country_code_required' : false);
      if (input.action === 'prepare_verification') return stage === 'ready' && legacyResult(await prepare(false));
      if (input.action === 'request_code' && card.canRequestCode) {
        const prepared = contact ? legacyResult(await prepare(true)) : contacts.length === 0;
        if (prepared !== true) return prepared;
        if (needsConsent()) return 'consent_required';
        const ready = await waitFor(() => button(root, sendLabel));
        if (!activePage() || hasChallenge()) return false;
        if (needsConsent()) return 'consent_required';
        if (!ready) return 'send_not_ready';
        history.challenge = false; history.sentFor = undefined; history.requestedFor = code;
        if (binding) binding.challengeDismissed = false;
        ready.click(); return true;
      }
      if (input.action !== 'verify' || typeof input.value !== 'string' || !/^[A-Za-z0-9]{4,10}$/.test(input.value) || !card.canVerify) return false;
      if (needsConsent()) return 'consent_required';
      if (!write(code, input.value, false)) return false;
      const submit = await waitFor(() => button(root, loginLabel));
      if (!submit || !activePage() || hasChallenge() || needsConsent()) return false;
      submit.click(); return true;
    };
  } else if (input.phase === 'fields' || input.phase === 'native_review') {
    const nativeReview = input.phase === 'native_review';
    if (nativeReview && input.action) return false;
    const discover = nativeReview || input.discoverFields === true;
    if (discover && (!binding || input.action && input.expected?.structureKey !== binding.snapshot().structureKey)) return input.action ? false : null;
    const privateField = /验证码|校验码|密码|口令|登录|账户|账号|手机|电话|邮箱|邮件|地址|住址|联系方式|身份证|护照|银行卡|社保|签名|授权|承诺|声明|隐私|同意|条款|确认提交|提交申请|撤回|删除|captcha|password|passcode|one.?time|\botp\b|verification.?code|sign.?in|log.?in|username|e.?mail|phone|mobile|address|passport|national.?id|social.?security|bank.?account|credit.?card|consent|agree|privacy|terms|signature|authoriz|submit|delete|withdraw|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{9,}/i;
    function associatedName(control) {
      const names = [];
      const refs = control.getAttribute('aria-labelledby');
      if (refs) {
        if (!refs.trim() || /\s/.test(refs.trim())) return '';
        const targets = document.querySelectorAll('#' + CSS.escape(refs.trim()));
        if (targets.length !== 1 || !visible(targets[0]) || targets[0].matches('input,select,textarea,[contenteditable]') ||
          targets[0].querySelector('input,select,textarea,[contenteditable]')) return '';
        names.push(targets[0].innerText);
      }
      names.push(control.getAttribute('aria-label'));
      for (const label of control.labels || []) {
        if (!visible(label)) continue;
        if (label.htmlFor && document.querySelectorAll('#' + CSS.escape(label.htmlFor)).length !== 1) return '';
        const fragments = [];
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const parent = walker.currentNode.parentElement;
          if (parent && !parent.closest('input,textarea,select,button,[contenteditable]') && visible(parent)) fragments.push(walker.currentNode.textContent);
        }
        names.push(fragments.join(' '));
      }
      const distinct = [...new Set(names.map(normalized).map(name => name.replace(/^[*＊\s]+|[*＊：:\s]+$/g, '')).filter(Boolean))];
      return distinct.length === 1 ? distinct[0] : '';
    }
    function candidates() {
      if (discover) {
        const forms = nodes(document, 'form');
        if (forms.length !== 1 || codeControls().length || nodes(document, 'input[type="password"],dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]').length) return [];
        const form = forms[0];
        if (nodes(form, 'button,[role="button"],input[type="submit"]').some(el =>
          /^(?:登录|登陆|注册|log in|sign in|sign up|register)$/i.test(normalized(el.innerText || el.value)))) return [];
        return nodes(form, 'input,textarea,select').filter(control =>
          control.form === form && !control.matches(':disabled') && enabled(control) &&
          ['text','date','number','textarea','select-one'].includes(control.type)).map(control => {
            const labels = [...(control.labels || [])].filter(visible);
            let question = associatedName(control);
            let required = control.required || control.getAttribute('aria-required') === 'true' ||
              labels.some(label => /^[*＊]|[*＊]$/.test(label.innerText.trim()));
            const wrapper = control.closest('.ud-formily-item[data-form-field-name]');
            if (wrapper && nodes(wrapper, 'input,textarea,select').length === 1) {
              const titles = nodes(wrapper, '.ud-formily-item-label-content label');
              if (titles.length === 1 && (titles[0].control === control || !titles[0].htmlFor && !titles[0].control)) {
                const caption = normalized(titles[0].innerText).replace(/^[*＊\s]+|[*＊：:\s]+$/g, '');
                if (!labels.length && !control.hasAttribute('aria-labelledby') && !control.hasAttribute('aria-label')) question = caption;
                if (question === caption && nodes(wrapper, '.ud-formily-item-label-content .ud-formily-item-asterisk').length) required = true;
              }
            }
            return { control, question, required };
          });
      }
      const wrappers = nodes(document, '[class*="apply-field-"],label[data-field],.ud-formily-item[data-form-field-name],.fields-col .form-item');
      const existing = [];
      for (const wrapper of wrappers) {
        const controls = nodes(wrapper, 'textarea,input,select').filter(el => enabled(el) &&
          (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || ['text','date','number','email','tel','url'].includes(el.type)));
        if (controls.length !== 1) continue;
        const control = controls[0];
        if (!(control.required || control.getAttribute('aria-required') === 'true' ||
            wrapper.querySelector('[class*="required-asterisk-"],.ud-formily-item-asterisk,.form-item__required'))) continue;
        const question = normalized(wrapper.querySelector('[data-field-title],[class^="title-"],.ud-formily-item-label-content label,.form-item__title label')?.textContent || label(control));
        existing.push({ control, question });
      }
      return existing;
    }
    function readQuestions(includeFilled = false) {
      const possibilities = new Map();
      for (const { control, question, required } of candidates()) {
        const materials = globalThis.__knowviaMaterialSections;
        if (!includeFilled && materials?.address === location.href && materials.contains(control)) continue;
        if (control.closest('[role="combobox"],.ud__select__selector,.phoenix-select')) continue;
        if (discover && (privateField.test([question, control.id, control.name, control.placeholder, control.autocomplete].join(' ')) ||
          /姓名|名字|姓氏|微信|通讯|联络|家庭住址|(?:^|\s)(?:full|first|last|given|family) name\b|^name$|social media|emergency contact|wechat|linkedin/i.test(question) ||
          /(?:^|\s)(?:name|given-name|family-name|tel|cc-\S+|postal-code)(?:\s|$)/i.test(control.autocomplete))) continue;
        if (!question || question.length > 180 || /验证码|密码|password|passcode|captcha|one.time code|\bOTP\b/i.test(question) ||
          control.autocomplete === 'one-time-code' || !discover && control.value.trim()) continue;
        const options = control instanceof HTMLSelectElement ? [...control.options].filter(option =>
          option.value && !option.disabled && !option.closest('optgroup')?.disabled) : [];
        const choices = options.map(option => normalized(option.textContent));
        if (choices.length > 80 || choices.some(text => !text || text.length > 160 || discover && privateField.test(text)) || new Set(choices).size !== choices.length) continue;
        const key = discover ? question.toLowerCase() : question;
        const previous = possibilities.get(key);
        if (previous !== undefined) {
          if (previous?.control !== control) possibilities.set(key, null);
          continue;
        }
        const type = control instanceof HTMLSelectElement ? 'select' : control instanceof HTMLTextAreaElement ? 'textarea' : control.type;
        possibilities.set(key, { control, options, required, field: { label: question, type, options: choices } });
      }
      const items = [...possibilities.values()].filter(item => item && (!discover || item.required));
      return includeFilled ? items : items.filter(item => !item.control.value.trim()).slice(0, 8);
    }
    if (nativeReview) {
      const forms = nodes(document, 'form');
      if (forms.length !== 1) return null;
      const form = forms[0];
      const required = [...document.querySelectorAll('[required],[aria-required="true"]')];
      const known = new Set(readQuestions(true).map(item => item.control));
      if (form.querySelector('[role="combobox"],[role="textbox"],[role="checkbox"],[role="radio"],[role="switch"],[contenteditable="true"]')) return null;
      for (const marker of form.querySelectorAll('[class*="required" i],[data-required="true"],label,legend')) {
        if (marker.matches('label,legend') && !marker.matches('[class*="required" i],[data-required="true"]') &&
          !/[*＊]|必填|\brequired\b/i.test(marker.textContent)) continue;
        const labeled = marker.closest('label')?.control || marker.querySelector('label')?.control;
        if (!known.has(marker) && !known.has(labeled)) return null;
      }
      if (!required.length || required.length > 99 || required.length !== known.size ||
        required.some(el => !form.contains(el) || !known.has(el) || !el.value.trim() || !el.validity.valid) || form.matches(':invalid')) return null;
      if (nodes(document, '[aria-invalid="true"],[role="alert"],[class*="error" i]').some(el =>
        el.getAttribute('aria-invalid') === 'true' || el.innerText.trim())) return null;
      const submit = button(document, /^(?:提交申请|确认投递|提交简历|提交投递|submit application)$/i);
      if (!submit || !form.contains(submit) || submit.form && submit.form !== form) return null;
      return { verified: required.length };
    }
    const items = readQuestions();
    const first = items[0]?.field;
    if (!first) return null;
    card = { kind: 'field', label: first.label, options: first.options, questions: items.map(item => item.field) };
    if (discover) card.structureKey = binding.snapshot().structureKey;
    perform = async () => {
      if (!['answer', 'answer_fields', 'fill_matches'].includes(input.action)) return false;
      const answers = input.action === 'answer' ? [{ index: 0, value: input.value }] : input.answers;
      if (!Array.isArray(answers) || !answers.length || answers.length > items.length ||
        answers.some(answer => !answer || !Number.isInteger(answer.index) || !items[answer.index] ||
          typeof answer.value !== 'string' || !answer.value.trim() || answer.value.length > 2000 ||
          (items[answer.index].field.type === 'select' && !items[answer.index].field.options.includes(answer.value))) ||
        new Set(answers.map(answer => answer.index)).size !== answers.length) return false;
      if (discover && input.action === 'fill_matches' && answers.some(answer => {
        const question = items[answer.index].field.label;
        return /排名|成绩|分数|GPA|是否|在读|资格|预计|期望|意向|到岗|可实习|生源|籍贯|工作|经验|学历类型|学位类型|salary|availability/i.test(question) ||
          !/学校|院校|学校名称|专业|学科|学历|学位|入学|教育开始|就读开始|毕业时间|毕业日期|教育结束|school|university|institution|major|field of study|degree|education level|enrollment date|graduation date/i.test(question);
      })) return false;
      const written = [];
      for (const answer of answers) {
        if (!activePage()) break;
        const expected = JSON.stringify(questionSignature(items[answer.index].field));
        const current = readQuestions().find(item => JSON.stringify(questionSignature(item.field)) === expected);
        if (!current) break;
        const index = current.field.options.indexOf(answer.value);
        const value = current.options[index]?.value ?? answer.value;
        const probe = current.control.cloneNode(true);
        probe.value = value;
        if (probe.value !== value || !probe.validity.valid ||
          !write(current.control, value) || !current.control.validity.valid) break;
        written.push({ expected, value });
      }
      if (!discover) return written.length > 0;
      if (written.length !== answers.length) return false;
      await new Promise(resolve => setTimeout(resolve, 120));
      if (!activePage() || hasChallenge()) return false;
      const current = readQuestions(true);
      return written.every(({ expected, value }) => {
        const item = current.find(item => JSON.stringify(questionSignature(item.field)) === expected);
        return item?.control.value === value && item.control.validity.valid && item.control.getAttribute('aria-invalid') !== 'true';
      });
    };
  } else if (input.phase === 'submit') {
    const submit = button(document, /^(?:提交申请|确认投递|提交简历|提交投递|submit application)$/i);
    if (!submit) return null;
    card = { kind: 'confirm_submit', label: '确认向此岗位提交申请' };
    perform = () => { if (input.action !== 'submit') return false; submit.click(); return true; };
  } else return null;
  if (binding) card.editRevision = binding.editRevision;
  if (!input.action) return card;
  if (!input.expected || input.expected.kind !== card.kind || input.expected.label !== card.label ||
      card.stage !== input.expected.stage || JSON.stringify(card.options || []) !== JSON.stringify(input.expected.options || []) ||
      JSON.stringify((card.questions || []).map(questionSignature)) !==
        JSON.stringify((input.expected.questions || []).map(questionSignature))) return false;
  return perform();
}
