const { readRecords } = require('../../journal')
const { accountRecordsUrl } = require('../../config')

Page({
  data: { query: '', records: [], limit: 20, hasMore: false, error: '', draft: false, accountAvailable: false },
  onShow() {
    this.setData({
      draft: Boolean(getApp().globalData.draft),
      accountAvailable: Boolean(accountRecordsUrl && wx.canIUse('web-view')),
    })
    this.reload()
  },
  reload() {
    try {
      const query = this.data.query.trim()
      const matches = readRecords(wx).filter(item => item.text.includes(query))
      const records = matches.slice(0, this.data.limit).map(item => {
        const at = new Date(item.time)
        const characters = [...item.text]
        return { id: item.id, text: characters.slice(0, 80).join('') + (characters.length > 80 ? '…' : ''),
          date: at.getFullYear() + '年' + (at.getMonth() + 1) + '月' + at.getDate() + '日' }
      })
      this.setData({ records, hasMore: matches.length > records.length, error: '' })
    } catch {
      this.setData({ records: [], hasMore: false, error: '暂时无法读取本机手记，请重试。' })
    }
  },
  search(event) {
    this.setData({ query: event.detail.value, limit: 20 }, () => this.reload())
  },
  more() { this.setData({ limit: this.data.limit + 20 }, () => this.reload()) },
  write() { wx.navigateTo({ url: '/pages/write/index' }) },
  openAccount() {
    if (this.data.accountAvailable) wx.navigateTo({ url: '/pages/account/index' })
  },
  inspect(event) {
    wx.navigateTo({ url: '/pages/read/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) })
  },
})
