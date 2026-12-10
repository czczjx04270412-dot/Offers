const privateFieldText = /验证码|校验码|密码|身份证|护照|银行卡|社保|手机|电话|邮箱|电子邮件|住址|所在地址|password|passcode|captcha|one.time code|passport|national id|social security|phone|e.?mail|\bOTP\b|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d{9,}\b/i
const educationKinds = ['school', 'major', 'degree', 'startDate', 'endDate']
export function applicationFieldInputs(profile, prompt) {
  const facts = profile.education.slice(0, 8).flatMap((record, education) => educationKinds.flatMap(kind => {
    const value = record[kind].trim()
    return value && value.length <= 160 && !privateFieldText.test(value) ? [{ education, kind, value }] : []
  }))
  const questions = (prompt.questions ?? []).slice(0, 8).flatMap((question, index) =>
    ['text', 'textarea', 'select', 'number', 'date'].includes(question.type) && question.options.length <= 40 &&
    ![question.label, ...question.options].some(text => privateFieldText.test(text)) ? [{ ...question, index }] : [])
  return { questions, facts }
}
