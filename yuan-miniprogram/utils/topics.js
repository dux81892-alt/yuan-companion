// 话题（会话）本地存档模块
// 所有对话只保存在用户手机本地缓存，不写入云端数据库。
// 采用「索引 + 每个话题独立存储」的方式，避开单 key 1MB 上限。

const INDEX_KEY = 'yuan_topic_index'
const TOPIC_PREFIX = 'yuan_topic_'
const LEGACY_MESSAGES = 'yuan_messages'
const LEGACY_CONVERSATION = 'yuan_conversation_id'
const MAX_MESSAGES_PER_TOPIC = 40

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

function titleFrom(messages) {
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user' && messages[i].content) {
      const clean = String(messages[i].content).replace(/\s+/g, ' ').trim()
      return clean.length > 22 ? clean.slice(0, 22) + '…' : clean
    }
  }
  return '还没开始说'
}

function previewFrom(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.content) {
      const clean = String(m.content).replace(/\s+/g, ' ').trim()
      return clean.length > 60 ? clean.slice(0, 60) + '…' : clean
    }
  }
  return ''
}

function sanitize(messages) {
  if (!Array.isArray(messages)) return []
  return messages.slice(-MAX_MESSAGES_PER_TOPIC).map(function (m) {
    const item = {
      id: m.id || uid('m'),
      role: m.role === 'user' ? 'user' : 'assistant',
      content: typeof m.content === 'string' ? m.content : '',
      streaming: false
    }
    if (m.voiceSeconds) item.voiceSeconds = m.voiceSeconds
    return item
  })
}

function readIndex() {
  const idx = wx.getStorageSync(INDEX_KEY)
  return Array.isArray(idx) ? idx : []
}

function writeIndex(index) {
  wx.setStorageSync(INDEX_KEY, index)
}

function readTopic(id) {
  return wx.getStorageSync(TOPIC_PREFIX + id) || null
}

function writeTopic(topic) {
  wx.setStorageSync(TOPIC_PREFIX + topic.id, topic)
}

// 把旧版单段对话数据迁移成第一个话题（只做一次）
function migrateLegacyIfNeeded() {
  const already = wx.getStorageSync('yuan_topics_migrated')
  if (already) return
  wx.setStorageSync('yuan_topics_migrated', true)

  const oldMessages = wx.getStorageSync(LEGACY_MESSAGES)
  if (!Array.isArray(oldMessages) || oldMessages.length === 0) return

  const now = Date.now()
  const messages = sanitize(oldMessages)
  const topic = {
    id: uid('t'),
    conversationId: wx.getStorageSync(LEGACY_CONVERSATION) || uid('yuan'),
    messages: messages,
    createdAt: now,
    updatedAt: now
  }
  writeTopic(topic)
  const index = readIndex()
  index.unshift({
    id: topic.id,
    title: titleFrom(messages),
    preview: previewFrom(messages),
    updatedAt: now,
    createdAt: now,
    messageCount: messages.length
  })
  writeIndex(index)
  wx.removeStorageSync(LEGACY_MESSAGES)
  wx.removeStorageSync(LEGACY_CONVERSATION)
}

function listTopics() {
  migrateLegacyIfNeeded()
  const index = readIndex()
  return index.slice().sort(function (a, b) {
    return (b.updatedAt || 0) - (a.updatedAt || 0)
  })
}

function getTopic(id) {
  migrateLegacyIfNeeded()
  if (!id) return null
  return readTopic(id)
}

function createTopic() {
  migrateLegacyIfNeeded()
  const now = Date.now()
  const topic = {
    id: uid('t'),
    conversationId: uid('yuan'),
    messages: [],
    createdAt: now,
    updatedAt: now
  }
  writeTopic(topic)
  const index = readIndex()
  index.unshift({
    id: topic.id,
    title: '还没开始说',
    preview: '',
    updatedAt: now,
    createdAt: now,
    messageCount: 0
  })
  writeIndex(index)
  return topic
}

function saveTopic(topic) {
  const messages = sanitize(topic.messages)
  const index = readIndex()
  let maxUpdated = 0
  for (let i = 0; i < index.length; i++) {
    if ((index[i].updatedAt || 0) > maxUpdated) maxUpdated = index[i].updatedAt
  }
  // 保证刚对话过的话题稳定排在最前，避免同毫秒创建时排序抖动
  const now = Math.max(Date.now(), maxUpdated + 1)
  const saved = {
    id: topic.id,
    conversationId: topic.conversationId,
    messages: messages,
    createdAt: topic.createdAt || now,
    updatedAt: now
  }
  writeTopic(saved)

  const entry = {
    id: saved.id,
    title: titleFrom(messages),
    preview: previewFrom(messages),
    updatedAt: now,
    createdAt: saved.createdAt,
    messageCount: messages.length
  }
  const pos = index.findIndex(function (item) {
    return item.id === saved.id
  })
  if (pos >= 0) index[pos] = entry
  else index.unshift(entry)
  writeIndex(index)
  return saved
}

function deleteTopic(id) {
  wx.removeStorageSync(TOPIC_PREFIX + id)
  const index = readIndex().filter(function (item) {
    return item.id !== id
  })
  writeIndex(index)
}

function formatTime(ts) {
  if (!ts) return ''
  const date = new Date(ts)
  const now = new Date()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const sameDay = function (a, b) {
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
  }
  if (sameDay(date, now)) return '今天 ' + hh + ':' + mm
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(date, yesterday)) return '昨天 ' + hh + ':' + mm
  if (date.getFullYear() === now.getFullYear()) {
    return (date.getMonth() + 1) + '月' + date.getDate() + '日'
  }
  return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日'
}

module.exports = {
  MAX_MESSAGES_PER_TOPIC,
  listTopics,
  getTopic,
  createTopic,
  saveTopic,
  deleteTopic,
  formatTime
}
