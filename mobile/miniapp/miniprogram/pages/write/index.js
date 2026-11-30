const { addRecord } = require('../../journal')

Page({
  data: { text: '', error: '', saved: false },
  onLoad() { this.setData({ text: getApp().globalData.draft }) },
  edit(event) {
    getApp().globalData.draft = event.detail.value
    this.setData({ text: event.detail.value, error: '' })
  },
  save() {
    if (this.data.saved) return
    const text = this.data.text.trim()
    if (!text) { this.setData({ error: '先写一点内容，再保存。' }); return }
    if (!this.intent || this.intent.text !== text) {
      const time = Date.now()
      this.intent = { id: time.toString(36) + '-' + Math.random().toString(36).slice(2), time, text }
    }
    try {
      addRecord(wx, this.intent)
      getApp().globalData.draft = ''
      this.setData({ saved: true, error: '' })
      wx.navigateBack({
        success: () => wx.showToast({ title: '已保存到此设备', icon: 'none' }),
        fail: () => wx.reLaunch({ url: '/pages/journal/index' }),
      })
    } catch {
      this.setData({ error: '未能保存到这台设备。文字还在，可重试；已有手记保留。' })
    }
  },
  back() { wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/journal/index' }) }) },
})
