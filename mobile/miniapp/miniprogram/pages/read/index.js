const { readRecords, removeRecord } = require('../../journal')

Page({
  data: { record: null, error: '' },
  onLoad(options) { this.id = options.id },
  onShow() {
    try {
      const record = readRecords(wx).find(item => item.id === this.id)
      this.setData({ record: record || null, error: record ? '' : '这篇手记已不在此设备上。' })
    } catch { this.setData({ record: null, error: '暂时无法读取本机手记。请返回后重试。' }) }
  },
  back() { wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/journal/index' }) }) },
  erase() {
    if (!this.data.record) return
    wx.showModal({
      title: '删除这篇本机手记？', content: '删除后无法从此设备找回。', confirmText: '删除', cancelText: '保留',
      success: result => {
        if (!result.confirm) return
        try { removeRecord(wx, this.id); this.back() }
        catch { this.setData({ error: '未能删除。请稍后重试。' }) }
      },
    })
  },
})
