const { HOTLINES } = require('../../utils/safety')

Page({
  data: {
    hotlines: HOTLINES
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
  goBack() {
    wx.navigateBack()
  }
})
