const { accountRecordsUrl } = require('../../config')

Page({
  data: { src: '', error: false },
  onLoad() { this.retry() },
  retry() {
    if (accountRecordsUrl && wx.canIUse('web-view')) {
      this.setData({ src: accountRecordsUrl, error: false })
    } else { this.failed() }
  },
  failed() { this.setData({ error: true, src: '' }) },
  back() { wx.reLaunch({ url: '/pages/journal/index' }) },
})
