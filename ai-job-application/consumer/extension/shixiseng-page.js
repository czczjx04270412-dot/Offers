// Self-contained for executeScript in the existing Knowvia tab's isolated world.
export function parseShixisengDocument({ html }) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const plain = value => {
    const text = (value || '').trim();
    return /[\uE000-\uF8FF]/.test(text) ? '' : text;
  };
  const body = doc.body.textContent || '';
  if (/请完成安全验证|访问过于频繁|访问异常|拖动滑块|请进行人机验证/.test(body)) {
    return { error: '实习僧要求验证或限制访问，已暂停后台读取，请打开实习僧处理后恢复。', platformAccess: { state: 'verification_required' } };
  }
  if (/当前职位已下线|该职位已下线|职位已失效/.test(body)) return { error: '该实习僧岗位已下线。' };
  const description = doc.querySelector('.intern-detail-page .content_left .job_detail');
  const header = doc.querySelector('.intern-detail-page .job-header');
  if (!description || !header) return { error: '实习僧未返回完整岗位详情，请检查登录或验证提示后恢复读取。' };
  if (/登录后查看|登录查看完整/.test(description.textContent)) return { error: '请先登录实习僧，完成后返回这里恢复读取。', platformAccess: { state: 'login_required' } };
  const name = plain(header.querySelector('.new_job_name > span')?.textContent);
  const salary = plain(header.querySelector('.job_money')?.textContent);
  if (!name || !salary) return { error: '实习僧返回的岗位名称或薪资无法读取，已保留已有结果。' };
  // Detached DOM keeps remote scripts inert and excludes sidebar recommendations.
  for (const node of description.querySelectorAll('br')) node.replaceWith('\n');
  for (const node of description.querySelectorAll('p,div,li')) node.append('\n');
  for (const node of description.querySelectorAll('script,style')) node.remove();
  const requirements = [...doc.querySelectorAll('.intern-detail-page .content_left .con-job')]
    .find(node => node.querySelector('.job_til')?.textContent.includes('投递要求'));
  return {
    jobName: name, salaryDesc: salary, postDescription: description.textContent.trim(),
    jobDegree: plain(header.querySelector('.job_academic')?.textContent),
    cityName: plain(header.querySelector('.job_position')?.textContent),
    applicationDeadline: requirements?.textContent.match(/截止日期\s*[：:]\s*(\d{4}[-./]\d{1,2}[-./]\d{1,2})/)?.[1] || '',
    updateTime: plain(header.querySelector('.job_date .cutom_font')?.textContent),
  };
}
