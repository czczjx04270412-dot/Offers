// Chrome serializes this function into the selected official document's isolated world.
export async function applicationMaterials(input) {
  const { target, taskId, jobId, kind, expiresAt } = input;
  const address = location.href;
  const pageRoot = document.documentElement;
  const binding = globalThis.__knowviaApplicationObserver;
  const editRevision = input.editRevision ?? binding?.editRevision;
  const names = { portfolio: '作品', award: '获奖', certificate: '证书' };
  const captions = {
    portfolio: /^(?:作品|作品集|个人作品(?:集)?|项目作品|作品展示|作品信息|portfolio|work samples?)$/i,
    award: /^(?:获奖|奖项|荣誉|(?:荣誉|获奖|奖项)(?:奖项|荣誉|获奖|情况|记录|经历|信息)|荣誉奖励|奖励荣誉|荣誉[与和及/](?:奖项|获奖)|honou?rs?(?: and awards?)?|awards?)$/i,
    certificate: /^(?:证书|资格证书|资质证书|专业证书|技能证书|职业资格证书|证书(?:信息|情况|资质|记录)|certificates?|certifications?)$/i,
  };
  const variants = {
    portfolio: '作品(?:集)?|个人作品(?:集)?|项目作品|portfolio|work sample',
    award: '奖项|奖励|获奖|荣誉|award|honou?r',
    certificate: '证书|资格证书|资质证书|certificate|certification',
  };
  const headingSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"],legend,.applyFormModuleWrapper-text,[class*="applyFormModuleWrapper-text__"],[data-section-title],[class*="section-title" i],[class*="module-title" i]';
  const sectionSelector = '[class*="applyFormModuleWrapper__"],[data-nav-id],.ux-standard-form > .form[name],section,fieldset,[role="group"],[data-material-section]';
  const fieldWrapper = '.ud-formily-item,.atsx-form-item,.form-item,[class*="apply-field-"],[data-form-field-name],label[data-field]';
  const titleSelector = '.ud-formily-item-label-content label,.customResumeForm-fieldName,.form-item__title label,[class^="title-"],[data-field-title]';
  const rowSelector = '[class*="apply-form-array-card__"],[class*="apply-fields-"],[data-material-row],.form-part,fieldset';
  const uploadedName = '.uploadFile-loadedFilename,[class*="upload-list-item-name" i],[data-uploaded-filename]';
  const fields = 'input:not([type]),input[type="text"],input[type="url"],input[type="file"],textarea,[contenteditable="true"]';
  const text = value => String(value || '').trim();
  const clean = value => text(value).replace(/^[*＊\s]+|[：:*＊\s]+$/g, '').replace(/\s+/g, ' ');
  const visible = node => !!(node?.isConnected && node.getClientRects().length && !node.closest('[inert],[hidden],[aria-hidden="true"]') && getComputedStyle(node).visibility !== 'hidden');
  const all = (root, selector) => Array.from(root.querySelectorAll(selector));
  const kindOf = value => Object.keys(names).find(key => captions[key].test(clean(value).replace(/\s*[（(](?:必填|选填|可选|required|optional)[）)]$/i, '').trim()));
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const failure = message => ({ completed: false, message });
  const stop = message => { throw new Error(message); };
  const changed = '页面、任务或已填写的内容发生变化，请在官网核对后重试。';
  let userEdited = false;
  const trustedEdit = event => { if (event.isTrusted) userEdited = true; };

  function routeMatches() {
    if (!target || typeof target.pathname !== 'string' || !taskId || !jobId) return false;
    const url = new URL(address);
    if (url.origin !== target.origin || url.protocol !== 'https:' || url.username || url.password || url.port ||
        url.pathname.replace(/\/$/, '') !== target.pathname.replace(/\/$/, '')) return false;
    if (target.system === 'feishu') return /^[a-z0-9-]+\.jobs\.feishu\.cn$/.test(url.hostname) &&
      /^[\w-]+$/.test(target.site) && /^\d+$/.test(target.jobId) &&
      target.pathname === '/' + target.site + '/resume/' + target.jobId + '/apply' && !url.hash && !url.search;
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(target.jobId)) return false;
    if (target.system === 'beisen') return /^[a-z0-9-]+\.zhiye\.com$/.test(url.hostname) && target.pathname === '/form' &&
      !url.hash && [...url.searchParams.keys()].every(key => ['fromPage', 'jobAdId', 'userId'].includes(key)) &&
      url.searchParams.getAll('fromPage').length === 1 && url.searchParams.getAll('jobAdId').length === 1 &&
      url.searchParams.getAll('userId').length <= 1 && (!url.searchParams.has('userId') || /^\d{1,20}$/.test(url.searchParams.get('userId'))) &&
      url.searchParams.get('fromPage') === 'job' &&
      url.searchParams.get('jobAdId')?.toLowerCase() === target.jobId.toLowerCase();
    return (!target.system || target.system === 'moka') && url.hostname === 'app.mokahr.com' &&
      /^\/(campus_apply|apply)\/[\w-]+(?:\/\d+)?\/?$/.test(url.pathname) &&
      [...url.searchParams].every(([key, value]) => key === 'pure' && value === '1') &&
      url.hash.split('?')[0].toLowerCase() === '#/job/' + target.jobId.toLowerCase() + '/apply';
  }
  function guard() {
    if (location.href !== address || document.documentElement !== pageRoot || userEdited ||
        globalThis.__knowviaAutofillCancelled === taskId || !Number.isFinite(expiresAt) || Date.now() >= expiresAt ||
        binding !== globalThis.__knowviaApplicationObserver ||
        binding && (binding.taskId !== taskId || binding.jobId !== jobId || binding.address !== address) ||
        editRevision !== undefined && binding?.editRevision !== editRevision) stop(changed);
    if (binding?.readChallenge?.() || all(document, 'dialog[open],[role="dialog"],[role="alertdialog"],input[type="password"],input[autocomplete="one-time-code"],iframe[title*="captcha" i]').some(visible))
      stop('官网正在显示弹窗或验证，请先在官网处理。');
  }
  function controlLabel(el) {
    const wrapper = el.closest(fieldWrapper);
    const referenced = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ');
    return clean(el.getAttribute('aria-label') || referenced.trim() || el.labels?.[0]?.textContent ||
      wrapper?.querySelector(titleSelector)?.textContent || el.getAttribute('placeholder') || '').replace(/^(?:请输入|请填写|请上传)\s*/, '');
  }
  function role(el, category) {
    const label = controlLabel(el);
    const prefix = '(?:(?:' + variants[category] + ')\\s*)?';
    if (el.type === 'file') return !label || new RegExp('^' + prefix + '(?:附件|文件|图片|扫描件|证明|上传|attachment|file)?$', 'i').test(label) ? 'attachment' : null;
    if (new RegExp('^' + prefix + '(?:链接|网址|地址|URL|link|website)$','i').test(label) || (!label && el.type === 'url')) return 'url';
    if (new RegExp('^' + prefix + '(?:描述|简介|介绍|说明|内容|详情|description|details)$','i').test(label)) return 'description';
    if (new RegExp('^' + prefix + '(?:名称|标题|名字|name|title)$','i').test(label) ||
        category === 'award' && label === '获奖项' || kindOf(label) === category) return 'title';
    return null;
  }
  function controls(root) {
    return all(root, fields).filter(el => {
      if (el.closest('[role="combobox"],.phoenix-select,.ud__select__selector,[class*="sd-Select-container-"]')) return false;
      if (visible(el)) return true;
      // Official upload widgets commonly hide the native file input behind a visible field.
      return el.type === 'file' && visible(el.closest(fieldWrapper + ',label') || el.parentElement) &&
        !el.parentElement?.closest('[hidden],[inert],[aria-hidden="true"]');
    });
  }
  function additions(root, category) {
    const label = new RegExp('^[+＋]?\\s*(?:添加|新增|add)(?:\\s*(?:一项|一条)?\\s*(?:' + variants[category] + '))?$', 'i');
    const selector = 'button,[role="button"],input[type="button"],[class*="add" i],span,div';
    const matches = new Set();
    for (const el of all(root, selector)) {
      if (!visible(el) || (!el.matches('button,[role="button"],input,[class*="add" i]') && el.childElementCount)) continue;
      const field = el.closest(fieldWrapper);
      if (el.closest('label,[class*="upload" i]') || field && field !== root && root.contains(field) &&
          all(field, titleSelector).some(title => title.closest(fieldWrapper) === field)) continue;
      const name = clean(el.getAttribute('aria-label') || el.value || el.innerText);
      if (!label.test(name)) continue;
      const button = el.closest('button,[role="button"],input[type="button"],a') || el;
      if (!root.contains(button) || button.matches('a[href],input[type="submit"],input[type="reset"]') ||
          (!button.matches('button,input,[role="button"]') && button.querySelector('button,input,[role="button"],a[href]')) ||
          button.matches('button') && (button.type === 'reset' || button.form && button.type === 'submit') ||
          button.closest('[aria-disabled="true"],[disabled]')) continue;
      if (!label.test(clean(button.getAttribute('aria-label') || button.value || button.innerText))) continue;
      matches.add(button);
    }
    return [...matches].filter(el => ![...matches].some(child => child !== el && el.contains(child)));
  }
  function findSections() {
    const result = { portfolio: [], award: [], certificate: [] };
    const remember = (category, root) => {
      if (root && !result[category].some(other => other === root || other.contains(root))) result[category].push(root);
    };
    const headings = all(document, headingSelector + ',strong,span,div').filter(el =>
      !el.closest('nav,aside,button,[role="button"],label') &&
      (el.matches(headingSelector) || !el.childElementCount && !el.closest(fieldWrapper)) && kindOf(el.textContent) && visible(el));
    for (const heading of headings) {
      const category = kindOf(heading.textContent);
      const scoped = heading.closest(sectionSelector);
      // A common page container is not a section if it owns other headings.
      const isolated = root => !all(root, headingSelector).some(other => !heading.contains(other) && !other.contains(heading) &&
        !other.closest(rowSelector) && visible(other) && clean(other.textContent) && kindOf(other.textContent) !== category) &&
        !headings.some(other => root.contains(other) && kindOf(other.textContent) !== category);
      if (scoped && isolated(scoped)) { remember(category, scoped); continue; }
      let collapsed = null;
      for (let root = heading.parentElement; root && !root.matches('body,main,form,html') && isolated(root); root = root.parentElement) {
        if (controls(root).some(el => role(el, category))) { collapsed = root; break; }
        if (!collapsed && additions(root, category).length) collapsed = root;
      }
      if (collapsed) remember(category, collapsed);
    }
    // Some Moka / Beisen forms expose only a module boundary and field captions.
    for (const root of all(document, '[data-nav-id],.ux-standard-form > .form[name],fieldset,section,form,[role="form"]')) {
      if (!visible(root) || Object.values(result).flat().some(other => other.contains(root) || root.contains(other))) continue;
      const items = controls(root);
      const categories = Object.keys(names).filter(category => items.some(el =>
        new RegExp('^(?:' + variants[category] + ')', 'i').test(controlLabel(el)) && role(el, category)));
      if (categories.length === 1 && !root.querySelector(sectionSelector)) {
        const category = categories[0];
        // A titleless mixed form may include an individual portfolio link beside unrelated fields.
        // Limit that case to its explicitly labelled field wrappers.
        if (all(root, headingSelector).some(el => clean(el.textContent) && !kindOf(el.textContent))) continue;
        if (items.some(el => !role(el, category) && !/^(?:获奖|奖项|证书|颁发|颁奖|授予|获得时间)/.test(controlLabel(el)))) {
          for (const el of items.filter(el => new RegExp('^(?:' + variants[category] + ')', 'i').test(controlLabel(el)) && role(el, category))) {
            const wrapper = el.closest(fieldWrapper + ',label');
            if (wrapper && controls(wrapper).length === 1) remember(category, wrapper);
          }
        } else remember(category, root);
      }
    }
    return result;
  }
  function recordSections(sections) {
    globalThis.__knowviaMaterialSections?.dispose?.();
    let roots = Object.values(sections).flat();
    const invalidate = () => { roots = null; };
    const observer = new MutationObserver(invalidate);
    observer.observe(pageRoot, { subtree: true, childList: true, characterData: true, attributes: true });
    globalThis.__knowviaMaterialSections = { address, taskId, jobId, dispose: () => observer.disconnect(), contains(node) {
      if (location.href !== address || !node?.isConnected) return false;
      if (observer.takeRecords().length) invalidate();
      roots ??= Object.values(findSections()).flat();
      return roots.some(root => root.contains(node));
    } };
  }
  if (!routeMatches()) return input.mode === 'inspect' ? { kinds: [] } : failure(changed);
  try { guard(); } catch (error) { return input.mode === 'inspect' ? { kinds: [] } : failure(error.message); }
  const detected = findSections();
  recordSections(detected);
  function hasRequired(root) {
    const marker = '[required],[aria-required="true"],[data-required="true"],.ud-formily-item-asterisk,.form-item__required,[class*="required-asterisk-"]';
    return root.matches(marker) || all(root, marker).some(el => !el.matches(':disabled') &&
      (visible(el) || el.type === 'file' && controls(root).includes(el))) ||
      all(root, headingSelector + ',label,[role="alert"],[aria-invalid="true"]').some(el => visible(el) &&
        (el.getAttribute('aria-invalid') === 'true' || /(?:^\s*[*＊]|[*＊]\s*$|[（(]必填[）)]|至少(?:上传|添加|填写|提供)(?:一|1)|不能为空)/.test(el.innerText)));
  }
  if (input.mode === 'inspect') {
    const available = Object.keys(names).filter(key => detected[key].length);
    return { kinds: available, requiredKinds: available.filter(key => detected[key].some(hasRequired)) };
  }
  const omit = input.mode === 'omit';
  if (!Object.hasOwn(names, kind) || !omit && (input.mode !== 'fill' || !Array.isArray(input.materials) || !input.materials.length))
    return failure('请选择要填写的资料。');

  const labels = { title: '名称', url: '链接', description: '描述', attachment: '附件' };
  const ambiguous = '官网显示多个可能对应的板块、条目或控件，请在官网手动核对。';
  let memory = globalThis.__knowviaApplicationMaterials;
  if (memory?.address !== address || memory.taskId !== taskId || memory.jobId !== jobId)
    memory = globalThis.__knowviaApplicationMaterials = { address, taskId, jobId, entries: new Map(), busy: false };
  if (memory.busy) return failure('正在向当前官网写入材料，请稍后核对。');
  function section() {
    guard();
    if (globalThis.__knowviaApplicationMaterials !== memory || globalThis.__knowviaMaterialSections?.taskId !== taskId ||
        globalThis.__knowviaMaterialSections.jobId !== jobId) stop(changed);
    const candidates = findSections()[kind];
    if (candidates.length > 1) stop(ambiguous);
    if (!candidates.length) stop('当前官网未显示所选的' + names[kind] + '板块。');
    return candidates[0];
  }
  function rows(root) {
    const hasFields = row => controls(row).length || all(row, uploadedName).some(visible);
    const blocks = all(root, rowSelector).filter(el => visible(el) && hasFields(el));
    const inner = blocks.filter(el => !blocks.some(other => other !== el && el.contains(other)));
    if (inner.length && controls(root).every(el => inner.some(row => row.contains(el)))) return inner;
    return hasFields(root) ? [root] : [];
  }
  function fieldsFor(row) {
    const result = {};
    for (const el of controls(row)) {
      const key = role(el, kind);
      if (!key) continue;
      if (result[key]) stop(ambiguous);
      result[key] = el;
    }
    if (!result.attachment) {
      const receipts = all(row, uploadedName).filter(el => visible(el) && text(el.textContent));
      if (receipts.length > 1) stop(ambiguous);
      if (receipts.length) result.attachment = receipts[0];
    }
    return result;
  }
  function fileNames(el, row) {
    if (el.files.length) return [...el.files].map(file => file.name);
    const container = el.closest(fieldWrapper + ',label') || row;
    const items = all(container, 'a,[title],[class*="file-name" i],[class*="filename" i],[class*="upload-list-item-name" i],span,div')
      .filter(node => visible(node) && (node.matches('a,[title]') || !node.childElementCount));
    const filenames = items.flatMap(node => [node.getAttribute('title'), node.innerText]).map(text).filter(name => /\.(?:pdf|docx?|zip|png|jpe?g|webp|gif|bmp|pptx?|xlsx?)$/i.test(name));
    return [...new Set(filenames)];
  }
  const valueOf = (el, row) => el.type === 'file' ? fileNames(el, row).join('\n') :
    text(el.isContentEditable || el.matches(uploadedName) ? el.textContent : el.value);
  function empty(row, except = new Set()) {
    return !controls(row).some(el => valueOf(el, row)) &&
      !all(row, uploadedName + ',.phoenix-select__tagItem,.ud__select__selector__selectItem,[class*="sd-Input-display-value-"],[aria-checked="true"]').some(visible) &&
      !all(row, 'select,input[type="checkbox"],input[type="radio"],input[type="date"],input[type="number"]').filter(visible)
        .some(el => !except.has(el) && (['checkbox','radio'].includes(el.type) ? el.checked : text(el.value)));
  }
  if (omit) {
    try {
      const root = section();
      const name = names[kind];
      const caption = new RegExp('^(?:无|暂无|没有|未获得)(?:个人)?(?:' + variants[kind] + ')(?:经历|记录|情况)?$', 'i');
      const subject = new RegExp('^(?:是否有|有无|是否获得|有沒有|是否拥有)?(?:' + variants[kind] + ')(?:经历|情况)?[？?]?$', 'i');
      const choices = all(root, 'input[type="checkbox"],input[type="radio"],select').filter(el =>
        !el.matches(':disabled') && !el.closest('[aria-disabled="true"]') && (visible(el) || Array.from(el.labels || []).some(visible)));
      const options = choices.flatMap(el => el.tagName === 'SELECT'
        ? Array.from(el.options).filter(o => !o.disabled && (caption.test(clean(o.text)) ||
          /^(?:无|没有|暂无|否)$/.test(clean(o.text)) && subject.test(controlLabel(el)))).map(o => ({ el, option: o }))
        : caption.test(controlLabel(el)) || el.type === 'radio' && /^(?:无|没有|否)$/.test(controlLabel(el)) &&
          subject.test(clean(el.closest('fieldset')?.querySelector(':scope > legend')?.textContent)) ? [{ el }] : []);
      if (options.length > 1) return failure(ambiguous);
      const choice = options[0];
      const selected = () => choice && (choice.option ? choice.option.selected : choice.el.checked);
      const confirmation = (message, changed = false) => {
        const missing = all(root, 'input[required],select[required],textarea[required]').some(el =>
          !el.disabled && (visible(el) || el.type === 'file' && controls(root).includes(el)) && el.validity.valueMissing);
        return { completed: !missing, changed, message: message + (missing ? ' 官网仍有必填项未完成，请核对。' : '') };
      };
      if (selected()) return confirmation('官网已选「无' + name + '」。');
      const group = choices.filter(el => choice && (el === choice.el ||
        el.type === 'radio' && choice.el.type === 'radio' && el.name && el.name === choice.el.name && el.form === choice.el.form));
      const permitted = controls(root).filter(el => /^(?:textarea|input)$/i.test(el.tagName) &&
        (el.type === 'text' || el.tagName === 'TEXTAREA') && !el.disabled && !el.readOnly && !['url','attachment'].includes(role(el, kind)) &&
        /(?:若无|如无|没有|暂无|无则|无时|无选项时)[^。；;\n]{0,12}(?:填|写|输入)(?:写|入)?\s*[“「『"']?无(?:[”」』"']|[，。；,;）)]|$)/.test(
          [el.placeholder, el.getAttribute('aria-label'), el.labels?.[0]?.textContent,
            (el.getAttribute('aria-describedby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' ')].filter(Boolean).join('。')));
      if (!choice && permitted.length === 1 && permitted[0].value === '无' && permitted[0].validity.valid)
        return confirmation('官网已填写「无」。');
      if (!empty(root, new Set(group))) return failure('官网已有' + name + '内容，已保留。请先核对已有条目。');
      if (choice) {
        guard();
        if (choice.option) {
          choice.el.selectedIndex = choice.option.index;
          for (const type of ['input','change']) choice.el.dispatchEvent(new Event(type, { bubbles: true }));
        } else choice.el.click();
        await pause(100);
        guard();
        return choice.el.isConnected && root.contains(choice.el) && selected()
          ? confirmation('官网已选「无' + name + '」。', true) : failure('官网尚未确认此选项，请在官网核对。');
      }
      if (permitted.length === 1 && write(permitted[0], 'description', '无')) {
        await pause(100);
        guard();
        const el = permitted[0];
        return el.isConnected && root.contains(el) && el.value === '无' && el.validity.valid && el.getAttribute('aria-invalid') !== 'true'
          ? confirmation('已按官网提示填写「无」并回读确认。', true) : failure('官网尚未接受「无」，请核对该字段。');
      }
      if (hasRequired(root)) return failure('官网当前的' + name + '栏目有必填标记，未找到可确认的「无」选项。请核对官网要求。');
      return { completed: true, message: '本次无' + name + '，已留空。官网当前未显示必填标记。' };
    } catch (error) { return failure(error.message || changed); }
  }
  function matching(material, candidates) {
    // An identical title / URL / selected file identifies an existing record. A description
    // alone identifies a record only on forms without any other supported identifier.
    return candidates.filter(row => {
      const slots = fieldsFor(row);
      const identifying = ['url','title','attachment'].filter(key => slots[key] && material[key]);
      if (!identifying.length && slots.description && material.description) identifying.push('description');
      return identifying.some(key => valueOf(slots[key], row) === (key === 'attachment' ? material.attachment.name : material[key]));
    });
  }
  function currentRow(material, entry, candidates) {
    if (candidates.includes(entry.row)) return entry.row;
    const matched = matching(material, candidates.filter(row => ![...memory.entries.values()].some(other => other !== entry && other.row === row)));
    if (matched.length > 1) stop(ambiguous);
    if (matched.length) return matched[0];
    if (entry.row) stop('已操作的条目发生变化，请核对官网已有内容。');
    return null;
  }
  async function selectRow(material, entry) {
    let root = section();
    let candidates = rows(root);
    const existing = currentRow(material, entry, candidates);
    if (existing) return existing;
    const available = list => list.filter(row => empty(row) &&
      ![...memory.entries.values()].some(other => other !== entry && other.row === row));
    if (entry.addCount === undefined) {
      const vacant = available(candidates);
      if (vacant.length) return vacant[0];
      const buttons = additions(root, kind);
      if (buttons.length > 1) stop(ambiguous);
      if (!buttons.length) stop('已有内容已保留。官网没有可明确识别的空条目或添加按钮。');
      entry.addCount = candidates.length;
      guard();
      buttons[0].click();
    }
    // Preserve the pending click across retries, even if the widget mounts after timeout.
    const deadline = Date.now() + 2400;
    do {
      root = section();
      candidates = rows(root);
      const vacant = available(candidates);
      if (candidates.length > entry.addCount && vacant.length) {
        if (vacant.length > 1) stop(ambiguous);
        return vacant[0];
      }
      await pause(70);
    } while (Date.now() < deadline);
    stop('已点击添加，尚未识别到新条目，请等待官网加载后重试。');
  }
  function fileFor(attachment) {
    const suffix = { 'application/pdf': /\.pdf$/i, 'image/png': /\.png$/i, 'image/jpeg': /\.jpe?g$/i, 'image/webp': /\.webp$/i }[attachment?.type];
    if (!suffix || !attachment.name || /[\\/\x00-\x1f]/.test(attachment.name) || !suffix.test(attachment.name) ||
        typeof attachment.base64 !== 'string' || !attachment.base64.length || attachment.base64.length > 4 * Math.ceil(5 * 1024 * 1024 / 3))
      stop('附件需要是 5 MiB 以内的 PDF、PNG、JPEG 或 WebP。');
    let binary;
    try { binary = atob(attachment.base64); } catch { stop('附件内容无法读取。'); }
    if (!binary.length || binary.length > 5 * 1024 * 1024) stop('附件超过 5 MiB 或文件为空。');
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new File([bytes], attachment.name, { type: attachment.type });
  }
  async function readyFields(material, entry) {
    // Some components mount the card, link and file picker on separate renders.
    const end = Date.now() + 650;
    const wanted = Object.keys(labels).filter(key => material[key] && (key !== 'title' || kind !== 'portfolio'));
    do {
      entry.row = currentRow(material, entry, rows(section()));
      const slots = fieldsFor(entry.row);
      if (wanted.every(key => slots[key])) return;
      await pause(65);
    } while (Date.now() < end);
  }
  function accepts(el, file) {
    const allowed = el.accept.toLowerCase().split(',').map(text).filter(Boolean);
    return !allowed.length || allowed.some(rule => rule === '*/*' || rule === file.type ||
      rule.startsWith('.') && file.name.toLowerCase().endsWith(rule) || rule === 'image/*' && file.type.startsWith('image/'));
  }
  function write(el, key, value, file) {
    guard();
    if (!el.isConnected || el.disabled || el.readOnly || el.closest('[aria-disabled="true"],fieldset:disabled')) return false;
    if (key === 'attachment') {
      if (!accepts(el, file)) return false;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      el.files = transfer.files;
    } else if (el.isContentEditable) el.textContent = value;
    else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    }
    for (const type of ['input','change']) {
      guard();
      if (!el.isConnected) break;
      el.dispatchEvent(new Event(type, { bubbles: true }));
    }
    return true;
  }
  let completed = 0;
  const issues = new Set();
  memory.busy = true;
  document.addEventListener('input', trustedEdit, true);
  document.addEventListener('change', trustedEdit, true);
  try {
    const ids = new Set();
    for (const material of input.materials) {
      if (!material || !text(material.id) || ids.has(material.id)) stop('所选材料缺少标识或重复。');
      ids.add(material.id);
    }
    for (const item of input.materials) {
      const material = { ...item, title: text(item.title), url: text(item.url), description: text(item.description) };
      if (!Object.keys(labels).some(key => material[key])) stop('所选材料为空。');
      if (material.url) {
        let link;
        try { link = new URL(material.url); } catch { /* Invalid user-provided URL. */ }
        if (!link || !['https:','http:'].includes(link.protocol) || link.username || link.password) stop('材料链接需填写有效的 HTTP 或 HTTPS 网址。');
      }
      const file = material.attachment ? fileFor(material.attachment) : null;
      const key = JSON.stringify([kind, material.id]);
      const entry = memory.entries.get(key) || { attempted: new Set() };
      memory.entries.set(key, entry);
      entry.row = await selectRow(material, entry);
      await readyFields(material, entry);
      const existingFields = fieldsFor(entry.row);
      for (const [field, el] of Object.entries(existingFields)) {
        if (!material[field]) continue;
        const existing = valueOf(el, entry.row);
        if (existing && (existing !== (field === 'attachment' ? file.name : material[field]) ||
            field === 'attachment' && !entry.attempted.has(field))) {
          stop(labels[field] + '已有内容，请在官网核对该条材料。');
        }
      }
      let wroteAny = false, complete = true;
      for (const field of Object.keys(labels)) {
        if (!material[field]) continue;
        const row = currentRow(material, entry, rows(section()));
        entry.row = row;
        const el = fieldsFor(row)[field];
        if (!el) {
          if (field !== 'title') { issues.add('官网缺少' + labels[field] + '控件'); complete = false; }
          continue;
        }
        const wanted = field === 'attachment' ? file.name : material[field];
        const value = valueOf(el, row);
        if (value === wanted) { wroteAny = true; continue; }
        if (value || entry.attempted.has(field)) {
          issues.add(labels[field] + '已有内容或上次写入尚未确认');
          complete = false;
          continue;
        }
        if (write(el, field, wanted, file)) {
          entry.attempted.add(field);
          wroteAny = true;
        } else { issues.add(labels[field] + '不可填写或文件格式不匹配'); complete = false; }
      }
      await pause(150);
      const row = currentRow(material, entry, rows(section()));
      entry.row = row;
      const slots = fieldsFor(row);
      for (const field of Object.keys(labels)) {
        if (!material[field] || field === 'title' && !slots.title) continue;
        const el = slots[field];
        if (!el || valueOf(el, row) !== (field === 'attachment' ? file.name : material[field]) ||
            el.validity?.valid === false || el.getAttribute('aria-invalid') === 'true') {
          issues.add(labels[field] + '待官网确认'); complete = false;
        }
      }
      if (!wroteAny) issues.add('没有与所选材料对应的可写字段');
      if (wroteAny && complete) completed++;
    }
  } catch (error) { issues.add(error.message || '官网控件状态发生变化'); }
  finally {
    document.removeEventListener('input', trustedEdit, true);
    document.removeEventListener('change', trustedEdit, true);
    memory.busy = false;
  }
  return { completed: completed === input.materials.length && !issues.size,
    message: '已核对' + completed + '/' + input.materials.length + '条' + names[kind] + '材料。' + [...issues].join('。') };
}
