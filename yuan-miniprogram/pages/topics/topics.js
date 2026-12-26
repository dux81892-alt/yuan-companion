const topics = require('../../utils/topics')
const { HOTLINES } = require('../../utils/safety')

Page({
  data: {
    list: [],
    showEmergency: false,
    hotlines: HOTLINES
  },

  onShow() {
    this.refresh()
  },

  refresh() {
    const list = topics.listTopics().map(function (item) {
      return {
        id: item.id,
        title: item.title,
        preview: item.preview,
        time: topics.formatTime(item.updatedAt),
        messageCount: item.messageCount || 0
      }
    })
    this.setData({ list: list })
  },

  noop() {},

  openTopic(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: '/pages/chat/chat?topicId=' + id })
  },

  newTopic() {
    const topic = topics.createTopic()
    wx.navigateTo({ url: '/pages/chat/chat?topicId=' + topic.id })
  },

  deleteTopic(e) {
    const id = e.currentTarget.dataset.id
    const title = e.currentTarget.dataset.title || '这段对话'
    if (!id) return
    wx.showModal({
      title: '删除这段对话',
      content: '「' + title + '」会从这台手机上删掉，删了就找不回来了。要删吗？',
      confirmText: '删除',
      confirmColor: '#B4705A',
      success: (res) => {
        if (!res.confirm) return
        topics.deleteTopic(id)
        this.refresh()
        wx.showToast({ title: '已删除', icon: 'none' })
      }
    })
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

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' })
  }
})
