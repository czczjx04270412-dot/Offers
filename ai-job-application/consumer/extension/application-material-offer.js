import { applicationMaterials } from './application-materials.js';
import { matchesOfficialDestination } from './autofill-contract.js';

const kinds = new Set(['portfolio', 'award', 'certificate']);
const allowedFiles = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const maxFileSize = 5 * 1024 * 1024;

export async function observeMaterialSections(browser, task, job, address, documentId, structureKey) {
  if (!task.backgroundAgent || job.pendingSubmission || !matchesOfficialDestination(address, job.target)) {
    delete job.materialOffer;
    delete job.materialScan;
    return;
  }
  const scan = documentId + ':' + structureKey;
  if (job.materialScan === scan && (!job.materialOffer || job.materialOffer.requiredKinds)) return;
  const [observed] = await browser.scripting.executeScript({
    target: { tabId: job.tabId, documentIds: [documentId] }, func: applicationMaterials,
    args: [{ mode: 'inspect', target: job.target, taskId: task.taskId, jobId: job.jobId, expiresAt: task.expiresAt }],
  }).catch(() => []);
  if (observed?.documentId !== documentId || !Array.isArray(observed.result?.kinds)) {
    delete job.materialOffer;
    delete job.materialScan;
    return;
  }
  job.materialScan = scan;
  const available = [...new Set(observed.result.kinds.filter(kind => kinds.has(kind)))];
  if (!available.length) { delete job.materialOffer; return; }
  if (job.materialOffer?.documentId !== documentId)
    job.materialOffer = { id: crypto.randomUUID(), documentId, results: [] };
  const offer = job.materialOffer;
  const requiredKinds = available.filter(kind => observed.result.requiredKinds?.includes(kind));
  for (const kind of Object.keys(offer.absences || {})) {
    if (!available.includes(kind) || requiredKinds.includes(kind) !== offer.requiredKinds?.includes(kind))
      delete offer.absences[kind];
  }
  offer.kinds = available;
  offer.requiredKinds = requiredKinds;
}

function validatedMaterial(record) {
  if (!record || !['id', 'title', 'url', 'description'].every(key => typeof record[key] === 'string') ||
      !record.id || record.id.length > 120 || !record.title.trim() || record.title.length > 240 ||
      record.url.length > 2048 || record.description.length > 10000) throw new Error('资料格式有误，请在工作台重新核对。');
  if (record.url) {
    let url;
    try { url = new URL(record.url); } catch { /* rejected below */ }
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('资料链接需要使用有效的网页地址。');
  }
  const { id, title, url, description, attachment } = record;
  if (!attachment) return { id, title, url, description };
  if (typeof attachment.name !== 'string' || !attachment.name || attachment.name.length > 255 ||
      !allowedFiles.has(attachment.type) || typeof attachment.base64 !== 'string' ||
      !attachment.base64.length || attachment.base64.length > 4 * Math.ceil(maxFileSize / 3))
    throw new Error('资料附件需要使用 5 MB 以内的 PDF 或图片。');
  return { id, title, url, description, attachment: { name: attachment.name, type: attachment.type, base64: attachment.base64 } };
}

export async function fillSelectedMaterial(browser, task, job, input) {
  const offer = job.materialOffer;
  if (!offer || offer.id !== input.promptId || offer.documentId !== job.observerDocument || !offer.kinds.includes(input.kind) ||
      task.state !== 'running' || !task.backgroundAgent || !['needs_attention', 'filled', 'waiting_form'].includes(job.state) ||
      job.pendingSubmission || job.receiptUnavailable) throw new Error('官网页面或岗位状态已变化，请重新读取后选择资料。');
  const tab = await browser.tabs.get(job.tabId);
  if (tab.pendingUrl || !matchesOfficialDestination(tab.url, job.target) || Boolean(tab.incognito) !== task.incognito)
    throw new Error('请在原岗位官网表单选择要填写的资料。');
  const omit = input.action === 'omit_material';
  const material = omit ? undefined : validatedMaterial(input.material);
  const [response] = await browser.scripting.executeScript({
    target: { tabId: job.tabId, documentIds: [offer.documentId] }, func: applicationMaterials,
    args: [{ mode: omit ? 'omit' : 'fill', target: job.target, taskId: task.taskId, jobId: job.jobId, expiresAt: task.expiresAt,
      editRevision: job.editRevision, kind: input.kind, ...(material && { materials: [material] }) }],
  });
  if (response?.documentId !== offer.documentId || typeof response.result?.completed !== 'boolean' ||
      typeof response.result?.message !== 'string') throw new Error('尚未收到资料填写结果，请查看官网后重试。');
  // Store only the outcome. File contents and work samples stay out of task storage and model requests.
  const receipt = { completed: response.result.completed, message: response.result.message.slice(0, 300) };
  if (omit) {
    offer.absences ??= {};
    offer.absences[input.kind] = receipt;
  } else {
    if (offer.absences) delete offer.absences[input.kind];
    offer.results = [...(offer.results || []).filter(row => row.id !== material.id), { id: material.id, ...receipt }].slice(-100);
  }
  return omit && response.result.changed === true;
}
