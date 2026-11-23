// User-facing instructions and safe diagnostics share one error contract.
export function platformReadFailure(source, access, context = '岗位') {
  const messages = {
    login_required: `请先登录 ${source}，完成后返回这里恢复读取。`,
    verification_required: `${source} 暂时限制了访问，请打开平台查看提示，处理后恢复读取。`,
    rate_limited: `${source} 提示请求较频繁，已暂停读取，请稍后再恢复。`,
    unavailable: `暂时无法读取 ${source} 的${context}，请检查网络或平台提示后重试。`,
  };
  return { access, message: messages[access.state] };
}

export function httpReadFailure(source, httpStatus, context = '岗位') {
  const state = ({ 401: 'login_required', 403: 'verification_required', 429: 'rate_limited' })[httpStatus] || 'unavailable';
  return platformReadFailure(source, { state, httpStatus }, context);
}

export function platformReadError(failure) {
  return Object.assign(new Error(failure.message), { platformAccess: failure.access });
}
