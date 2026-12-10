// Runs in the extension's isolated world in the worker-selected top document.
export function installApplicationObserver({ taskId, jobId, address }) {
  if (!taskId || !jobId || location.href !== address || globalThis.__knowviaAutofillCancelled === taskId) return null;
  const previous = globalThis.__knowviaApplicationObserver;
  if (previous?.taskId === taskId && previous.jobId === jobId && previous.address === address)
    return previous.snapshot();
  previous?.dispose();

  const editable = 'input,select,textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"]';
  const challenge = 'iframe[title*="captcha" i],iframe[title*="安全验证"],iframe[title*="人机验证"],iframe[title*="challenge" i],iframe[src*="captcha" i],iframe[src*="challenges.cloudflare.com"],[class*="captcha-verify" i],[id*="captcha-verify" i],[class*="geetest_panel"],[class*="yidun_popup"]';
  const dialogs = '[role="dialog"],[role="alertdialog"],dialog,[class*="captcha" i],[id*="captcha" i]';
  const titles = '[data-field-title],[class^="title-"],.resumeEditForm-wrapper .applyFormModuleWrapper-text,.ud-formily-item-label-content label,.form-item__title label';
  const sections = '[data-nav-id],[data-form-field-name],[class*="applyFormModuleWrapper__"],.ux-standard-form > div.form[name]';
  const structure = [editable, challenge, dialogs, titles, sections, 'form,button,a[href],[role="button"],[role="alert"],[role="status"],[aria-live],label,select option,h1,h2,h3,h4,[data-required],[class*="required" i],[class*="error" i]'].join(',');
  const feedback = /(?:已投递|投递成功|申请成功|已申请|提交成功|application (?:submitted|received))|(?:验证码.{0,8}(?:已发送|发送成功)|已发送.{0,5}验证码|code (?:has been )?sent)|(?:验证码.{0,8}(?:错误|有误|过期|失效|不正确)|code expired|invalid (?:verification )?code)/i;
  const visible = el => el.getClientRects().length > 0 && !el.closest('[hidden],[inert],[aria-hidden="true"]') && getComputedStyle(el).visibility !== 'hidden';
  const bound = () => globalThis.__knowviaApplicationObserver === binding && location.href === address && globalThis.__knowviaAutofillCancelled !== taskId;
  let timer, userEdited = false;
  function readChallenge() {
    const active = [...document.querySelectorAll(challenge)].some(visible) || [...document.querySelectorAll(dialogs)].some(dialog =>
      visible(dialog) && [dialog, ...dialog.querySelectorAll('h1,h2,h3,h4,[role="heading"],span,p,div')].some(el =>
        !el.childElementCount && !el.closest('[contenteditable],textarea') && visible(el) &&
        /滑动.{0,8}(?:滑块|验证)|拖动.{0,8}滑块|完成.{0,8}拼图|人机验证|请完成安全验证|verify (?:that )?you are human|complete the security check/i.test(el.textContent)));
    if (binding.challengeOpen && !active) binding.challengeDismissed = true;
    if (active) binding.challengeDismissed = false;
    binding.challengeOpen = active;
    return active;
  }

  // Only structural state survives this scan. Never inspect a control's value or editable text.
  function signature() {
    const parts = [];
    for (const el of document.querySelectorAll(structure)) {
      if (!visible(el.closest('select') || el) || el.closest('[contenteditable]:not([contenteditable="false"])') && !el.matches('[contenteditable]')) continue;
      const caption = el.matches(titles + ',button,a,[role="button"],label,option,h1,h2,h3,h4,[role="alert"],[role="status"],[aria-live],[class*="error" i]') &&
        !el.matches(editable) && !el.querySelector('textarea,[contenteditable]') ? el.innerText || '' : '';
      const stableCaption = /\d\s*(?:秒|s\b)/i.test(caption) ? caption.replace(/\d+/g, '#') : caption;
      const reference = el.getAttribute('aria-labelledby');
      const referencedLabel = reference && document.getElementById(reference);
      const staticLabel = referencedLabel && !referencedLabel.closest('input,select,textarea,[contenteditable]') &&
        !referencedLabel.querySelector('input,select,textarea,[contenteditable]') && referencedLabel.innerText;
      parts.push([el.localName, el.type, el.getAttribute('role'), el.id, el.name, el.getAttribute('aria-label'), reference, staticLabel, el.htmlFor, el.getAttribute('form'), el.getAttribute('placeholder'),
        el.getAttribute('data-nav-id'), el.getAttribute('data-form-field-name'), el.getAttribute('data-required'), el.getAttribute('pattern'), el.min, el.max,
        el.required, el.matches(':disabled'), el.readOnly, el.getAttribute('aria-disabled'), el.getAttribute('aria-required'),
        el.getAttribute('aria-invalid'), el.getAttribute('aria-checked'), el.matches(challenge), el.matches('a[href]') && el.getAttribute('href'),
        stableCaption.replace(/\s+/g, ' ').trim().slice(0, 160)]);
    }
    // Some official receipts and login messages are plain, unmarked text. Keep only
    // recognized phrases, so re-rendering a toast with identical meaning is silent.
    const states = new Set();
    for (const el of document.querySelectorAll('span,p,small,strong,div')) {
      if (el.childElementCount || el.closest('input,select,textarea,[contenteditable]')) continue;
      const match = feedback.exec(el.textContent.slice(0, 160));
      if (match && visible(el)) states.add(match[0].replace(/\d/g, '#'));
    }
    parts.push([...states].sort(), binding.challengeOpen, binding.challengeDismissed);
    // Labels may contain user-specific page copy. Retain only a local change detector.
    const text = JSON.stringify(parts);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return hash;
  }
  let currentSignature, structureKey = 0, lastNotification;
  function snapshot() {
    readChallenge();
    const next = signature();
    if (next !== currentSignature) {
      currentSignature = next;
      structureKey++;
    }
    return { editRevision: binding.editRevision, structureKey, ...(binding.section && { section: binding.section }) };
  }
  function flush() {
    timer = undefined;
    if (!bound()) return dispose();
    const next = snapshot().structureKey;
    const reason = userEdited ? 'user_edited' : lastNotification !== next ? 'page_changed' : null;
    userEdited = false;
    lastNotification = next;
    if (reason) {
      try { chrome.runtime.sendMessage({ channel: 'knowvia-official-observation', taskId, jobId, reason })?.catch(() => {}); }
      catch { dispose(); } // The extension context can disappear on reload.
    }
  }
  function schedule() {
    if (!bound()) return dispose();
    if (timer === undefined) timer = setTimeout(flush, 160);
  }
  function sectionOf(el) {
    const group = el.closest('[class*="applyFormModuleWrapper__"]') || el.closest('[data-nav-id],section,fieldset,[role="tabpanel"]');
    const heading = group?.querySelector('.applyFormModuleWrapper-text,h1,h2,h3,h4,legend,[role="heading"]');
    const label = (el.getAttribute('aria-label') || (!el.matches(editable) && el.innerText) || '').trim().slice(0, 40);
    const text = [label, group?.getAttribute('data-nav-id'), heading?.textContent?.slice(0, 40)].join(' ');
    return [['education', /教育|education/i], ['internship', /实习|internship/i], ['work', /工作经|work experience/i],
      ['project', /项目|project/i], ['portfolio', /作品|portfolio/i], ['award', /获奖|荣誉|award/i],
      ['certificate', /证书|资格证|certificate/i], ['basic', /基本信息|个人信息|basic/i]].find(([, pattern]) => pattern.test(text))?.[0];
  }
  function click(event) {
    if (!event.isTrusted || !(event.target instanceof Element) || !bound()) return;
    const field = event.target.closest(editable);
    if (field) {
      const section = sectionOf(field);
      if (section && section !== binding.section) edit(event);
      return;
    }
    const control = event.target.closest('button,a,[role="tab"],[role="button"],summary,[aria-controls]');
    if (!control || control.matches(editable)) return;
    const label = (control.innerText || control.getAttribute('aria-label') || '').trim().replace(/^[+＋]\s*/, '');
    if (!control.matches('[role="tab"],summary,[aria-controls]') &&
      !/^(?:下一步|上一步|继续|添加|新增|展开|编辑|next|back|continue)$|教育|实习|工作经历|项目经历|作品|获奖|证书|基本信息/i.test(label)) return;
    const section = sectionOf(control) || 'step';
    if (section !== 'step' && section === binding.section) return;
    binding.section = section;
    binding.editRevision = ++globalThis.__knowviaLastApplicationRevision;
    userEdited = true;
    schedule();
  }
  function edit(event) {
    if (!event.isTrusted || !(event.target instanceof Element) || !event.target.closest(editable)) return;
    if (!bound()) return dispose();
    binding.section = sectionOf(event.target) || binding.section;
    binding.editRevision = ++globalThis.__knowviaLastApplicationRevision;
    userEdited = true;
    clearTimeout(timer);
    timer = undefined;
    schedule();
  }
  const observer = new MutationObserver(() => {
    if (!bound()) return dispose();
    readChallenge();
    schedule();
  });
  function dispose() {
    observer.disconnect();
    clearTimeout(timer);
    document.removeEventListener('input', edit, true);
    document.removeEventListener('click', click, true);
    document.removeEventListener('change', edit, true);
    window.removeEventListener('pagehide', dispose);
    window.removeEventListener('popstate', schedule);
    window.removeEventListener('hashchange', schedule);
    if (globalThis.__knowviaApplicationObserver === binding) delete globalThis.__knowviaApplicationObserver;
  }
  // Keep a document-local floor so a rebind can never reuse an earlier card's revision.
  globalThis.__knowviaLastApplicationRevision = (globalThis.__knowviaLastApplicationRevision || 0) + 1;
  const binding = { taskId, jobId, address, editRevision: globalThis.__knowviaLastApplicationRevision, challengeOpen: false, challengeDismissed: false, readChallenge, snapshot, dispose };
  globalThis.__knowviaApplicationObserver = binding;
  const initial = snapshot();
  lastNotification = initial.structureKey;
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['hidden','inert','class','id','style','disabled','required','readonly','aria-hidden','aria-checked','aria-disabled','aria-invalid','aria-required','aria-label','aria-labelledby','for','form','name','role','type','placeholder','title','src','href','data-nav-id','data-form-field-name','data-required','pattern','min','max'] });
  document.addEventListener('click', click, true);
  document.addEventListener('input', edit, true);
  document.addEventListener('change', edit, true);
  window.addEventListener('pagehide', dispose, { once: true });
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  return initial;
}
