const { cloud } = require('../../utils/cloud')
const { systemPrompt } = require('../../utils/system-prompt')
const { HOTLINES, QUICK_OPENERS, detectCrisis, llmErrorMessage } = require('../../utils/safety')
const topics = require('../../utils/topics')

const STORAGE_TURN_COUNT = 'yuan_turn_count'
const MAX_HISTORY = topics.MAX_MESSAGES_PER_TOPIC
const MAX_CONTEXT = 30
const MAX_TURNS_PER_SESSION = 80
const MIN_SEND_INTERVAL = 1200
const MAX_BUBBLES = 3
const MAX_CRISIS_SHOWS = 2
const CRISIS_META_PREFIX = 'yuan_crisis_'
const WAIT_PHRASES = ['正在想怎么说…', '在组织语言…', '快好了…']
const VOICE_MAX_SECONDS = 60

function makeMessage(role, content) {
  return {
    id: 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
    role: role,
    content: content,
    streaming: false
  }
}

Page({
  data: {
    messages: [],
    input: '',
    sending: false,
    showEmergency: false,
    showCrisisCard: false,
    hotlines: HOTLINES,
    quickOpeners: QUICK_OPENERS,
    modelId: '',
    modelReady: false,
    modelError: '',
    canRegenerate: false,
    lastUserText: '',
    scrollIntoView: '',
    statusText: '',
    keyboardHeight: 0,
    menuVisible: false,
    menuText: '',
    waitText: '',
    menuIndex: -1,
    voiceMode: false,
    voiceReady: false,
    recording: false,
    voiceCancel: false,
    voiceSeconds: 0,
    playingIndex: -1
  },

  _controller: null,
  _abortRequested: false,
  _flushTimer: null,
  _pendingContent: '',
  _replyBase: -1,
  _lastSendAt: 0,
  _turnCount: 0,

  onLoad(options) {
    const topicId = options && options.topicId
    let topic = topicId ? topics.getTopic(topicId) : null
    if (!topic) topic = topics.createTopic()

    this._topicId = topic.id
    this._conversationId = topic.conversationId
    const savedMessages = Array.isArray(topic.messages) ? topic.messages : []

    this.setData({
      messages: savedMessages,
      scrollIntoView: savedMessages.length ? savedMessages[savedMessages.length - 1].id : ''
    })

    // 打开旧话题时，若历史里出现过危机信号，也把求助入口亮出来
    const historyText = savedMessages.map(function (m) {
      return m.content || ''
    }).join('\n')
    this.maybeShowCrisisCard(historyText)

    const turnCount = wx.getStorageSync(STORAGE_TURN_COUNT)
    this._turnCount = typeof turnCount === 'number' ? turnCount : 0

    this.initVoice()
    this.loadModels()
  },

  initVoice() {
    if (this._voiceInited) return
    this._voiceInited = true
    try {
      if (typeof requirePlugin !== 'function') return
      const plugin = requirePlugin('WechatSI')
      if (!plugin || typeof plugin.getRecordRecognitionManager !== 'function') return
      const manager = plugin.getRecordRecognitionManager()
      manager.onStop = (res) => this.handleVoiceStop(res || {})
      manager.onError = (res) => this.handleVoiceError(res || {})
      this._voiceManager = manager
      this.setData({ voiceReady: true })
    } catch (e) {
      this._voiceManager = null
      this.setData({ voiceReady: false })
    }
  },

  toggleVoiceMode() {
    if (this.data.sending) {
      wx.showToast({ title: '等这句说完再切', icon: 'none' })
      return
    }
    if (!this._voiceManager) {
      wx.showToast({ title: '语音识别还没接好，先用文字或键盘语音', icon: 'none' })
      return
    }
    this.setData({ voiceMode: !this.data.voiceMode, voiceCancel: false })
  },

  onVoiceStart() {
    if (this.data.sending) {
      wx.showToast({ title: '等这句说完再说', icon: 'none' })
      return
    }
    if (!this._voiceManager) {
      wx.showToast({ title: '语音暂时用不了，先用文字吧', icon: 'none' })
      return
    }
    this._voicePressed = true
    this._voiceCancelled = false
    this._voiceStartY = 0
    this._voiceStartAt = Date.now()

    const begin = () => {
      if (!this._voicePressed) return
      try {
        this._voiceManager.start({ duration: VOICE_MAX_SECONDS * 1000, lang: 'zh_CN' })
        this._voiceStartAt = Date.now()
        this.setData({ recording: true, voiceCancel: false, voiceSeconds: 0 })
        this.startVoiceTimer()
        if (wx.vibrateShort) wx.vibrateShort({ type: 'light', fail: function () {} })
      } catch (e) {
        this.handleVoiceError({})
      }
    }
    const askRecord = () => {
      wx.authorize({
        scope: 'scope.record',
        success: begin,
        fail: () => {
          this._voicePressed = false
          wx.showModal({
            title: '需要麦克风权限',
            content: '用语音说话需要打开麦克风权限，去设置里打开一下就好。',
            confirmText: '去设置',
            confirmColor: '#5C7E82',
            success: (r) => {
              if (r.confirm && wx.openSetting) wx.openSetting()
            }
          })
        }
      })
    }
    if (typeof wx.requirePrivacyAuthorize === 'function') {
      wx.requirePrivacyAuthorize({
        success: askRecord,
        fail: () => {
          this._voicePressed = false
          wx.showToast({ title: '需要先同意隐私保护指引才能用语音', icon: 'none' })
        }
      })
    } else {
      askRecord()
    }
  },

  onVoiceMove(e) {
    if (!this.data.recording) return
    const touch = e && e.touches && e.touches[0]
    if (!touch) return
    if (!this._voiceStartY) this._voiceStartY = touch.clientY
    const cancel = this._voiceStartY - touch.clientY > 60
    this._voiceCancelled = cancel
    if (cancel !== this.data.voiceCancel) this.setData({ voiceCancel: cancel })
  },

  onVoiceEnd() {
    this._voicePressed = false
    if (!this.data.recording) return
    this.stopVoiceTimer()
    try {
      this._voiceManager.stop()
    } catch (e) {
      this.handleVoiceError({})
    }
  },

  onVoiceCancel() {
    this._voicePressed = false
    if (!this.data.recording) return
    this._voiceCancelled = true
    this.stopVoiceTimer()
    try {
      this._voiceManager.stop()
    } catch (e) {
      this.handleVoiceError({})
    }
  },

  startVoiceTimer() {
    this.stopVoiceTimer()
    this._voiceTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - this._voiceStartAt) / 1000)
      if (sec >= VOICE_MAX_SECONDS) {
        this.setData({ voiceSeconds: VOICE_MAX_SECONDS })
        this.onVoiceEnd()
        return
      }
      if (sec !== this.data.voiceSeconds) this.setData({ voiceSeconds: sec })
    }, 250)
  },

  stopVoiceTimer() {
    if (this._voiceTimer) {
      clearInterval(this._voiceTimer)
      this._voiceTimer = null
    }
  },

  handleVoiceStop(res) {
    this.stopVoiceTimer()
    const cancelled = this._voiceCancelled
    const elapsed = Math.round((Date.now() - (this._voiceStartAt || Date.now())) / 1000)
    const seconds = Math.max(1, Math.min(VOICE_MAX_SECONDS, elapsed))
    const text = String(res.result || '').trim()
    const path = res.tempFilePath || ''
    this._voiceCancelled = false
    this.setData({ recording: false, voiceCancel: false, voiceSeconds: 0 })
    if (cancelled) return
    if (!text) {
      wx.showToast({ title: '没听清，再说一次', icon: 'none' })
      return
    }
    this.sendVoiceMessage(text, seconds, path)
  },

  handleVoiceError(res) {
    this.stopVoiceTimer()
    this._voicePressed = false
    this._voiceCancelled = false
    const wasRecording = this.data.recording
    this.setData({ recording: false, voiceCancel: false, voiceSeconds: 0 })
    if (!wasRecording) return
    const code = res && res.code
    if (code === -30001 || code === -30002) {
      wx.showToast({ title: '没听清，再说一次', icon: 'none' })
      return
    }
    wx.showToast({ title: '语音没录上，再说一次', icon: 'none' })
  },

  playVoice(e) {
    const index = Number(e.currentTarget.dataset.index)
    const msg = this.data.messages[index]
    if (!msg) return
    if (!msg.voicePath) {
      wx.showToast({ title: '这条语音没存下来，看下面的文字吧', icon: 'none' })
      return
    }
    if (this._audioCtx) {
      try { this._audioCtx.stop() } catch (err) {}
      try { this._audioCtx.destroy() } catch (err) {}
    }
    const ctx = wx.createInnerAudioContext()
    this._audioCtx = ctx
    ctx.src = msg.voicePath
    ctx.onEnded(() => this.setData({ playingIndex: -1 }))
    ctx.onError(() => {
      this.setData({ playingIndex: -1 })
      wx.showToast({ title: '这条语音放不出来了', icon: 'none' })
    })
    ctx.play()
    this.setData({ playingIndex: index })
  },

  startWaiting() {
    this.stopWaiting()
    this._waitIndex = 0
    this.setData({ waitText: WAIT_PHRASES[0] })
    this._waitTimer = setInterval(() => {
      this._waitIndex = (this._waitIndex + 1) % WAIT_PHRASES.length
      this.setData({ waitText: WAIT_PHRASES[this._waitIndex] })
    }, 2200)
  },

  stopWaiting() {
    if (this._waitTimer) {
      clearInterval(this._waitTimer)
      this._waitTimer = null
    }
    if (this.data.waitText) this.setData({ waitText: WAIT_PHRASES[0] })
  },

  onUnload() {
    this._abortRequested = true
    if (this._controller && typeof this._controller.abort === 'function') {
      this._controller.abort()
    }
    if (this._flushTimer) clearTimeout(this._flushTimer)
    this.stopVoiceTimer()
    if (this.data.recording && this._voiceManager) {
      try { this._voiceManager.stop() } catch (e) {}
    }
    if (this._audioCtx) {
      try { this._audioCtx.destroy() } catch (e) {}
      this._audioCtx = null
    }
    this.stopWaiting()
  },

  crisisMetaKey() {
    return CRISIS_META_PREFIX + (this._topicId || 'default')
  },

  readCrisisMeta() {
    const meta = wx.getStorageSync(this.crisisMetaKey())
    return {
      shown: meta && typeof meta.shown === 'number' ? meta.shown : 0,
      dismissed: meta && typeof meta.dismissed === 'number' ? meta.dismissed : 0
    }
  },

  writeCrisisMeta(meta) {
    try {
      wx.setStorageSync(this.crisisMetaKey(), meta)
    } catch (e) {}
  },

  // 一次对话里最多亮两次；两次都被叉掉后不再出现
  maybeShowCrisisCard(text) {
    if (!detectCrisis(text)) {
      if (this.data.showCrisisCard) this.setData({ showCrisisCard: false })
      return
    }
    if (this.data.showCrisisCard) return
    const meta = this.readCrisisMeta()
    if (meta.dismissed >= MAX_CRISIS_SHOWS || meta.shown >= MAX_CRISIS_SHOWS) return
    meta.shown += 1
    this.writeCrisisMeta(meta)
    this.setData({ showCrisisCard: true })
  },

  closeCrisisCard() {
    const meta = this.readCrisisMeta()
    meta.dismissed = Math.min(MAX_CRISIS_SHOWS, meta.dismissed + 1)
    this.writeCrisisMeta(meta)
    this.setData({ showCrisisCard: false })
  },

  async loadModels() {
    this.setData({ statusText: '正在连接…' })
    try {
      const models = await cloud.llm.models.list()
      if (!Array.isArray(models) || models.length === 0) {
        this.setData({
          modelReady: false,
          modelError: '暂时没有可用的模型，稍后再进来试试。',
          statusText: ''
        })
        return
      }
      const model = models.find(function (item) {
        return item.disabled !== true
      })
      if (!model) {
        this.setData({
          modelReady: false,
          modelError: '暂时没有可用的模型，稍后再进来试试。',
          statusText: ''
        })
        return
      }
      this.setData({ modelId: model.id, modelReady: true, modelError: '', statusText: '' })
    } catch (err) {
      this.setData({
        modelReady: false,
        modelError: '连接没成功，检查一下网络后再进来。紧急时请拨 110 / 120 / 12356。',
        statusText: ''
      })
    }
  },

  noop() {},

  onKeyboardHeightChange(e) {
    const height = e && e.detail && typeof e.detail.height === 'number' ? e.detail.height : 0
    this.setData({ keyboardHeight: height })
    if (height > 0) {
      const list = this.data.messages
      if (list.length) {
        const lastId = list[list.length - 1].id
        setTimeout(() => {
          this.setData({ scrollIntoView: lastId })
        }, 120)
      }
    }
  },

  onMessageMenu(e) {
    const index = Number(e.currentTarget.dataset.index)
    const msg = this.data.messages[index]
    if (!msg || !msg.content) return
    this.setData({
      menuVisible: true,
      menuIndex: index,
      menuText: msg.content.length > 120 ? msg.content.slice(0, 120) + '…' : msg.content
    })
  },

  closeMessageMenu() {
    this.setData({ menuVisible: false })
  },

  copyMessage() {
    const msg = this.data.messages[this.data.menuIndex]
    const text = msg ? msg.content : ''
    this.setData({ menuVisible: false })
    if (!text) return
    wx.setClipboardData({
      data: text,
      success() {
        wx.showToast({ title: '已复制文字', icon: 'none' })
      },
      fail() {
        wx.showToast({ title: '复制失败，请长按文字选择', icon: 'none' })
      }
    })
  },

  readMessage() {
    const msg = this.data.messages[this.data.menuIndex]
    const text = msg ? msg.content : ''
    this.setData({ menuVisible: false })
    if (!text) return
    // 小程序无内置语音合成接口，先复制文字，再给出手机系统朗读的开启路径。
    wx.setClipboardData({
      data: text,
      success() {
        wx.showModal({
          title: '把这段话念出来',
          content: '文字已复制好。用手机自带的朗读功能就能听：iPhone 打开「设置 → 辅助功能 → 语音内容 → 朗读所选内容」，再长按文字点「朗读」；安卓可在「设置 → 无障碍」开启「随选朗读」。也可以直接长按气泡里的文字选「朗读」。',
          showCancel: false,
          confirmColor: '#5C7E82'
        })
      },
      fail() {
        wx.showModal({
          title: '把这段话念出来',
          content: '请长按气泡里的文字，在系统菜单里选「朗读」；iPhone 需先在「设置 → 辅助功能 → 语音内容」开启「朗读所选内容」。',
          showCancel: false,
          confirmColor: '#5C7E82'
        })
      }
    })
  },

  saveMessageImage() {
    const msg = this.data.messages[this.data.menuIndex]
    const text = msg ? msg.content : ''
    this.setData({ menuVisible: false })
    if (!text) return
    this.renderShareCard(text)
  },

  renderShareCard(text) {
    wx.showLoading({ title: '正在生成图片', mask: true })
    this.createSelectorQuery()
      .select('#shareCanvas')
      .fields({ node: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) {
          wx.hideLoading()
          wx.showToast({ title: '生成失败，请重试', icon: 'none' })
          return
        }
        const canvas = res[0].node
        const ctx = canvas.getContext('2d')
        let dpr = 2
        try {
          dpr = (wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || wx.getSystemInfoSync().pixelRatio || 2
        } catch (e) {
          dpr = 2
        }
        const W = 750
        const PAD = 64
        const FONT = 30
        const LINE_H = 52
        const lines = this.wrapText(ctx, text, W - PAD * 2, FONT)
        const H = Math.max(520, 250 + lines.length * LINE_H + 130)

        canvas.width = W * dpr
        canvas.height = H * dpr
        ctx.scale(dpr, dpr)

        ctx.fillStyle = '#F7F5F0'
        ctx.fillRect(0, 0, W, H)

        ctx.fillStyle = '#FFFFFF'
        ctx.fillRect(32, 32, W - 64, H - 64)

        ctx.fillStyle = '#5C7E82'
        ctx.font = 'bold 34px sans-serif'
        ctx.fillText('屿安', PAD, 118)
        ctx.fillStyle = '#969084'
        ctx.font = '22px sans-serif'
        ctx.fillText('一座能停靠的小岛', PAD + 90, 116)

        ctx.fillStyle = '#2C2A26'
        ctx.font = FONT + 'px sans-serif'
        let y = 200
        for (let i = 0; i < lines.length; i++) {
          ctx.fillText(lines[i], PAD, y)
          y += LINE_H
        }

        ctx.fillStyle = '#969084'
        ctx.font = '20px sans-serif'
        ctx.fillText('屿安是 AI 陪伴，不是医生或心理咨询师', PAD, H - 78)
        ctx.fillText('紧急时请拨 110 / 120 / 12356', PAD, H - 44)

        // 不指定裁剪区域，直接导出整张画布，避免不同机型的尺寸换算偏差
        wx.canvasToTempFilePath({
          canvas: canvas,
          success: (r) => {
            wx.hideLoading()
            this.saveCardToAlbum(r.tempFilePath)
          },
          fail: () => {
            wx.hideLoading()
            wx.showToast({ title: '生成失败，请重试', icon: 'none' })
          }
        })
      })
  },

  wrapText(ctx, text, maxWidth, fontSize) {
    ctx.font = fontSize + 'px sans-serif'
    const paragraphs = String(text).split('\n')
    const lines = []
    for (let p = 0; p < paragraphs.length; p++) {
      const chars = paragraphs[p].split('')
      let line = ''
      for (let i = 0; i < chars.length; i++) {
        const test = line + chars[i]
        if (ctx.measureText(test).width > maxWidth && line) {
          lines.push(line)
          line = chars[i]
        } else {
          line = test
        }
      }
      lines.push(line)
    }
    return lines
  },

  saveCardToAlbum(filePath) {
    wx.getSetting({
      success: (setting) => {
        if (setting.authSetting['scope.writePhotosAlbum']) {
          this.doSaveImage(filePath)
          return
        }
        wx.authorize({
          scope: 'scope.writePhotosAlbum',
          success: () => this.doSaveImage(filePath),
          fail: () => {
            wx.showModal({
              title: '需要相册权限',
              content: '保存图片需要你授权写入相册，去设置里打开一下就好。',
              confirmText: '去设置',
              confirmColor: '#5C7E82',
              success: (r) => {
                if (r.confirm) wx.openSetting()
              }
            })
          }
        })
      },
      fail: () => this.doSaveImage(filePath)
    })
  },

  doSaveImage(filePath) {
    wx.saveImageToPhotosAlbum({
      filePath: filePath,
      success() {
        wx.showToast({ title: '已保存到相册', icon: 'success' })
      },
      fail() {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
      }
    })
  },

  onInputChange(e) {
    this.setData({ input: e.detail.value })
  },

  onQuickOpener(e) {
    const text = e.currentTarget.dataset.text
    if (!text || this.data.sending) return
    this.setData({ input: text })
    this.sendMessage()
  },

  openEmergency() {
    this.setData({ showEmergency: true })
  },

  closeEmergency() {
    this.setData({ showEmergency: false })
  },

  callHotline(e) {
    const raw = e.currentTarget.dataset.number
    const number = String(raw || '').split('/')[0].trim()
    if (!number) return
    wx.makePhoneCall({
      phoneNumber: number,
      fail() {}
    })
  },

  viewAllHotlines() {
    this.setData({ showEmergency: true })
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' })
  },

  goTopics() {
    if (this.data.sending) {
      wx.showToast({ title: '等这句说完再返回', icon: 'none' })
      return
    }
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack()
    else wx.redirectTo({ url: '/pages/topics/topics' })
  },

  startNewChat() {
    if (this.data.sending) {
      wx.showToast({ title: '等这句说完再开新对话', icon: 'none' })
      return
    }
    // 旧对话已随每轮自动保存在本机，直接新建一段话题即可，不清空任何旧内容
    const topic = topics.createTopic()
    wx.redirectTo({ url: '/pages/chat/chat?topicId=' + topic.id })
  },

  stopGenerating() {
    this._abortRequested = true
    if (this._controller && typeof this._controller.abort === 'function') {
      this._controller.abort()
    }
    this.flushPending(true)
    this.stopWaiting()
    this.setData({ sending: false, statusText: '' })
  },

  sendMessage() {
    const text = (this.data.input || '').trim()
    this.submitText(text, null)
  },

  sendVoiceMessage(text, seconds, path) {
    this.submitText(String(text || '').trim(), { seconds: seconds, path: path })
  },

  submitText(text, voice) {
    if (!text || this.data.sending) return
    if (!this.data.modelReady || !this.data.modelId) {
      wx.showToast({ title: this.data.modelError || '还没连上，稍等一下', icon: 'none' })
      return
    }
    const now = Date.now()
    if (now - this._lastSendAt < MIN_SEND_INTERVAL) {
      wx.showToast({ title: '慢一点，等我一句一句来', icon: 'none' })
      return
    }
    if (this._turnCount >= MAX_TURNS_PER_SESSION) {
      wx.showModal({
        title: '先歇一歇',
        content: '这会儿聊得比较多了，过一阵再回来找我，之前的话题都还留在「话题」里。如果现在很难受，请拨 110 / 120 / 12356，那边有真人能马上帮你。',
        showCancel: false,
        confirmColor: '#5C7E82'
      })
      return
    }
    this._lastSendAt = now
    this._turnCount += 1
    wx.setStorageSync(STORAGE_TURN_COUNT, this._turnCount)

    const userMsg = makeMessage('user', text)
    if (voice) {
      userMsg.voiceSeconds = voice.seconds
      userMsg.voicePath = voice.path || ''
    }
    const nextMessages = this.data.messages.concat([userMsg])
    const replyBase = nextMessages.length

    this._abortRequested = false
    this._pendingContent = ''
    this._replyBase = replyBase

    this.startWaiting()
    this.setData({
      messages: nextMessages,
      input: '',
      sending: true,
      canRegenerate: false,
      lastUserText: text,
      scrollIntoView: userMsg.id,
      statusText: '屿安在听…'
    })

    this.maybeShowCrisisCard(text)
    this.applyBubbles('', true)
    this.runCompletion(nextMessages, replyBase, text)
  },

  regenerate() {
    if (this.data.sending || !this.data.lastUserText) return
    const messages = this.data.messages.slice()
    // 移除上一轮回复的所有气泡（可能是一到三个）
    while (messages.length && messages[messages.length - 1].role === 'assistant') {
      messages.pop()
    }
    const replyBase = messages.length

    this._abortRequested = false
    this._pendingContent = ''
    this._replyBase = replyBase

    this.startWaiting()
    this.setData({
      messages: messages,
      sending: true,
      canRegenerate: false,
      statusText: '屿安在听…'
    })

    this.applyBubbles('', true)
    this.runCompletion(messages, replyBase, this.data.lastUserText)
  },

  // 把一段回复按换行拆成最多 3 个独立气泡，每个都带头像、可单独操作
  splitBubbles(content) {
    const raw = String(content || '').split(/\r?\n/)
    const parts = []
    for (let i = 0; i < raw.length; i++) {
      const line = raw[i].trim()
      if (line) parts.push(line)
    }
    if (!parts.length) return ['']
    if (parts.length > MAX_BUBBLES) {
      const overflow = parts.slice(MAX_BUBBLES - 1).join(' ')
      return parts.slice(0, MAX_BUBBLES - 1).concat([overflow])
    }
    return parts
  },

  applyBubbles(content, streaming) {
    const base = this._replyBase
    if (base < 0) return
    if (content && String(content).trim()) this.stopWaiting()
    const parts = this.splitBubbles(content)
    const head = this.data.messages.slice(0, base)
    const bubbles = []
    for (let i = 0; i < parts.length; i++) {
      const prev = this.data.messages[base + i]
      bubbles.push({
        id: prev && prev.id ? prev.id : makeMessage('assistant', '').id,
        role: 'assistant',
        content: parts[i],
        streaming: !!streaming && i === parts.length - 1
      })
    }
    const next = head.concat(bubbles)
    const lastBubble = bubbles[bubbles.length - 1]
    this.setData({
      messages: next,
      scrollIntoView: lastBubble ? lastBubble.id : ''
    })
  },

  async runCompletion(visibleMessages, replyBase, userText) {
    // 只把已完成的对话作为上下文，且限制长度；第一条必须是应用自己的 system 消息
    const history = visibleMessages
      .slice(0, replyBase)
      .slice(-MAX_CONTEXT)
      .map(function (m) {
        return { role: m.role, content: m.content }
      })
    const messages = [{ role: 'system', content: systemPrompt }].concat(history)
    if (messages[messages.length - 1].role !== 'user' || messages[messages.length - 1].content !== userText) {
      messages.push({ role: 'user', content: userText })
    }

    try {
      if (typeof AbortController === 'function') {
        this._controller = new AbortController()
      }
      const options = {
        model: this.data.modelId,
        messages: messages,
        stream: true,
        conversationId: this._conversationId,
        temperature: 0.7
      }
      if (this._controller) options.signal = this._controller.signal

      let full = ''
      for await (const chunk of cloud.llm.chat.completions.create(options)) {
        if (this._abortRequested) break
        const choice = chunk.choices && chunk.choices[0]
        const delta = choice && choice.delta
        if (delta && delta.content) {
          full += delta.content
          this._pendingContent = full
          this.scheduleFlush()
        }
      }
      this.flushPending(true)
      if (!full && !this._abortRequested) {
        this.applyBubbles('刚才这句话没接住，再发一次好吗？', false)
        this.setData({ canRegenerate: true, statusText: '' })
      } else {
        this.setData({ canRegenerate: false, statusText: '' })
      }
    } catch (error) {
      this.flushPending(true)
      const partial = this._pendingContent
      if (partial) {
        this.applyBubbles(partial + '\n这句可能没说完，要我重来一次吗？', false)
      } else {
        this.applyBubbles(llmErrorMessage(error), false)
      }
      this.setData({ canRegenerate: true, statusText: '' })
    } finally {
      this._controller = null
      this.stopWaiting()
      this.setData({ sending: false })
      this.persistMessages()
    }
  },

  scheduleFlush() {
    if (this._flushTimer) return
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null
      this.flushPending(false)
    }, 60)
  },

  flushPending(final) {
    if (this._flushTimer) {
      clearTimeout(this._flushTimer)
      this._flushTimer = null
    }
    if (this._replyBase < 0) return
    this.applyBubbles(this._pendingContent, !final)
  },

  persistMessages() {
    const trimmed = this.data.messages.slice(-MAX_HISTORY).map(function (m) {
      const item = { id: m.id, role: m.role, content: m.content, streaming: false }
      if (m.voiceSeconds) item.voiceSeconds = m.voiceSeconds
      return item
    })
    this.setData({ messages: trimmed })
    if (!this._topicId) return
    try {
      topics.saveTopic({
        id: this._topicId,
        conversationId: this._conversationId,
        messages: trimmed
      })
    } catch (e) {
      wx.showToast({ title: '本机存储空间不足，可删掉旧话题', icon: 'none' })
    }
  }
})
