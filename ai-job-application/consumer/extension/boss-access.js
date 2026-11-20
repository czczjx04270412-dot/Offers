import { httpReadFailure, platformReadFailure, platformReadError } from './platform-access.js';

// Classify the platform's explicit response at the request boundary. Only safe
// status fields cross the website bridge, never raw account or challenge data.
export function bossReadFailure(httpStatus, data, context = '列表') {
  const businessCode = Number.isSafeInteger(data?.code) ? data.code : undefined;
  const sourceMessage = typeof data?.message === 'string' ? data.message : '';
  const failure = httpReadFailure('BOSS', httpStatus, context);
  const access = { ...failure.access, ...(businessCode === undefined ? {} : { businessCode }) };
  if (httpStatus === 429) return { ...failure, access };
  if (httpStatus === 401 || /未登[录陆]|请.{0,8}登[录陆]|登[录陆].{0,8}(?:失效|过期)/.test(sourceMessage)) {
    access.state = 'login_required';
    return platformReadFailure('BOSS', access, context);
  }
  if (businessCode === 37 && /环境.*异常/.test(sourceMessage)) {
    access.state = 'verification_required';
    return platformReadFailure('BOSS', access, context);
  }
  return platformReadFailure('BOSS', access, context);
}

export function bossReadError(failure) {
  return platformReadError(failure);
}
