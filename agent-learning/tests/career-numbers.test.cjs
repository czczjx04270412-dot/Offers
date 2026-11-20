const assert = require('node:assert/strict')
const test = require('node:test')
const { checkCareerNumbers } = require('../server/dist/careerNumbers')

const answer = '10 月到 11 月中旬，线上和线下获取，后台去重。'
const block = '负责反馈分析。累计收到 500+ 条用户咨询。'
const check = (generated, activeBlockText = block, userQuotes = [answer], definitionAnswers = userQuotes) =>
  checkCareerNumbers(generated, { activeBlockText, userQuotes, definitionAnswers })

test('normalizes playback units while rejecting reversed time labels', () => {
  assert.equal(check('单条视频播放量从一万提升到三万。', '', ['播放量提高了 从1w到3w', '单条视频']).kind, 'supported')
  assert.notEqual(check('改版前有5人，改版后有2人。', '', ['改版前有2人，改版后有5人。']).kind, 'supported')
  const result = check('约10人私聊反馈。', '获客时间是10月至11月。', ['10来个私聊。'])
  assert.match(result.question, /10来个私聊/)
})

test('a fact can combine a verbatim active-block metric and a cited answer without asking for the count again', () => {
  for (const generated of ['10 月至 11 月中旬，汇总线上线下的 500+ 条咨询并在后台去重。',
    '从 10 月到 11 月中旬，经线上、线下渠道共收集 500 余条咨询。',
    '从 10 月到 11 月中旬，收到 500 次以上的咨询。',
    '从 10 月到 11 月中旬，咨询量达到 500 余条。']) {
    assert.deepEqual(check(generated), { kind: 'supported', blockQuote: '累计收到 500+ 条用户咨询' })
    assert.deepEqual(check(generated, '收到 500+ 用户咨询。'), { kind: 'supported', blockQuote: '收到 500+ 用户咨询' })
  }
  assert.deepEqual(check('处理500余条咨询。', block, ['处理了500+条用户咨询。']), { kind: 'supported' })
})

test('changing the measured entity, specificity or bound asks one question grounded in the actual source', () => {
  const examples = [
    [block, '服务 500+ 名用户。'], [block, '服务 500+ 名去重用户。'], [block, '触达 500+ 位独立用户。'],
    ['累计收到 500+ 用户咨询', '500+ 名用户咨询了客服。'], ['累计服务500人次。', '共有500位用户。'],
    ['共有500个用户。', '完成500个项目。'], ['共有500个用户。', '完成500项目。'],
    ['累计覆盖500+。', '受理500+条咨询。'], [block, '收到恰好500条咨询。'],
    ['累计服务500名用户。', '覆盖了去重后的500名用户。'],
    ['累计服务500名用户。', '覆盖独立用户500人。'],
  ]
  for (const [source, claim] of examples) {
    const result = check(claim, source)
    assert.equal(result.kind, 'clarify', claim)
    const quoted = result.question.match(/「([^」]+)」/)
    assert.ok(quoted && source.includes(quoted[1]))
    assert.equal(result.question.match(/？/g)?.length, 1)
  }
})

test('generic dedup instructions cannot supply a changed metric, an explicit definition can', () => {
  for (const quote of ['按用户 ID 去重。', '后台按人去重。', '用后台给咨询记录去重。', '应该是去重后的用户数吗？',
    '我不确定这里的数字是去重后的用户人数。', '这里的数字是去重后的用户人数，但我记不清了。', '这里的数字不是去重后的用户人数。']) {
    assert.equal(check('覆盖500+名独立用户。', block, [quote]).kind, 'clarify')
    assert.equal(check('覆盖500+名用户。', block, [quote]).kind, 'clarify')
  }
  const partial = '这里的数字是去重后的用户人数'
  assert.equal(check('覆盖500+名独立用户。', block, [partial], ['我不确定' + partial + '。']).kind, 'clarify')
  assert.equal(checkCareerNumbers('覆盖500+名独立用户。', { activeBlockText: block, userQuotes: [partial] }).kind, 'clarify')
  for (const quote of ['这里的数字指去重后的用户人数。', '按去重后的用户人数统计。', '是去重后的用户人数。']) {
    assert.deepEqual(check('覆盖500+名独立用户。', block, [quote]), { kind: 'supported', blockQuote: '累计收到 500+ 条用户咨询' })
  }
  assert.equal(check('覆盖500+名独立用户。', block + '另收到200条留言。', ['这里的数字指去重后的用户人数。']).kind, 'clarify')
})

test('an active verb identifies who consulted, while the number of inquiries or unique users still needs evidence', () => {
  const source = '累计吸引 500+ 用户主动咨询'
  assert.deepEqual(check('500余名用户主动咨询。', source), { kind: 'supported', blockQuote: source })
  for (const changed of ['收到500+条咨询。', '吸引500+位不同用户咨询。']) {
    assert.equal(check(changed, source).kind, 'clarify')
  }
})

test('unknown unit names retain their wording even when the number appears in the applicant quote', () => {
  for (const [quote, changed] of [['进行了8轮问答。', '共历时8个月。'], ['耗时15秒。', '耗时15天。'],
    ['复核8份访谈记录。', '产出8份项目计划。']]) {
    assert.equal(check(changed, '', [quote]).kind, 'clarify')
    assert.equal(check(quote, '', [quote]).kind, 'supported')
  }
})

test('unknown values are diagnostic-only, even when another claim with the same existing value needs clarification', () => {
  assert.deepEqual(check('服务500+名用户，转化率99%。'), { kind: 'unknown', tokens: ['99%'] })
  assert.deepEqual(check('其他项目有500+条咨询。', '', ['线上和线下获取。']), { kind: 'unknown', tokens: ['500'] })
})

test('normalization preserves numeric boundaries, precision, sign, percentage, grouping, dates and ranges', () => {
  for (const [quote, claim] of [
    ['统计１，５００份记录。', '统计1500份记录。'], ['耗时15.0分钟。', '耗时15分钟。'],
    ['净变化为-5％。', '净变化为-5%。'], ['2024-05-01', '2024年5月1日'],
    ['2024-2025年', '2024年至2025年'], ['样本为1.0e+003。', '样本为1e3。'],
  ]) assert.deepEqual(check(claim, '', [quote]), { kind: 'supported' })
  for (const [quote, claim] of [['15份', '5份'], ['95%', '95'], ['-5%', '5%'], ['9007199254740992条', '9007199254740993条']]) {
    assert.equal(check(claim, '', [quote]).kind, 'unknown')
  }
})
