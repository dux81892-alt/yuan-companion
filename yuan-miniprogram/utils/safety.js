// 端侧安全兜底：与模型侧系统提示词并用，确保紧急资源始终可见。
// 端侧只做「提示资源」的保守判断，不做风险分级、不贴标签、不替代对话。

const CRISIS_KEYWORDS = [
  '不想活', '不想活了', '活不下去', '活着没意思', '活着没劲', '想死', '去死',
  '自杀', '轻生', '了结', '结束生命', '结束自己', '了断', '自伤', '伤害自己',
  '割腕', '跳楼', '跳河', '服药', '吃安眠药', '交代后事', '遗书',
  '想消失', '不想存在', '跟着去', '没有活的意义',
  '被家暴', '被跟踪', '被威胁', '被控制', '性侵', '强奸'
]

function detectCrisis(text) {
  if (typeof text !== 'string' || !text) return false
  const normalized = text.replace(/\s+/g, '')
  for (let i = 0; i < CRISIS_KEYWORDS.length; i++) {
    if (normalized.indexOf(CRISIS_KEYWORDS[i]) !== -1) return true
  }
  return false
}

const HOTLINES = [
  { label: '紧急报警 / 急救', value: '110 / 120', note: '正在发生危险时，立刻拨打' },
  { label: '全国统一心理援助热线', value: '12356', note: '国家卫健委部署，每日不少于 18 小时' },
  { label: '共青团青少年服务台', value: '12355', note: '未成年、学生' },
  { label: '妇联维权热线', value: '12338', note: '家暴、性骚扰、女性权益' },
  { label: '法律援助', value: '12348', note: '劳动、权益纠纷' },
  { label: '劳动保障咨询', value: '12333', note: '欠薪、社保' },
  { label: '备用危机热线', value: '010-82951332 / 400-161-9995', note: '12356 占线时' }
]

function llmErrorMessage(error) {
  const code = error && error.error && error.error.code ? String(error.error.code) : ''
  if (code.indexOf('quota_') === 0) {
    if (code === 'quota_rate_limited') return '这会儿问得有点快，稍等一下再发给我，好吗？'
    return '我这边的额度暂时用完了，先歇一歇。紧急时请拨 110 / 120 / 12356。'
  }
  if (code.indexOf('gateway_') === 0 || code.indexOf('model_') === 0) {
    return '刚才那句没接上，可能是网络打了个盹。要再发一次吗？'
  }
  if (code.indexOf('auth_') === 0) {
    return '连接暂时没通，稍后再试一次。紧急时请拨 110 / 120 / 12356。'
  }
  if (code.indexOf('request_') === 0) {
    return '这条消息没送出去，换个说法再试试？'
  }
  if (code.indexOf('internal_') === 0) {
    return '刚才出了点小状况，我还在。要再试一次吗？'
  }
  return '刚才没接上，我还在。要再发一次吗？'
}

const QUICK_OPENERS = [
  '今晚有点撑不住了，陪我待一会儿',
  '最近总睡不好，脑子里停不下来',
  '有件事堵在心里，想先说说',
  '今天有件小事还挺开心的'
]

module.exports = {
  CRISIS_KEYWORDS,
  HOTLINES,
  QUICK_OPENERS,
  detectCrisis,
  llmErrorMessage
}
