const key = 'xijie.device-journal.v1'

function readRecords(storage) {
  const data = storage.getStorageSync(key)
  if (data === '' || data === undefined) return []
  if (!Array.isArray(data) || !data.every(item => item && typeof item.id === 'string'
    && typeof item.text === 'string' && Number.isSafeInteger(item.time))) {
    throw new Error('Unreadable device journal')
  }
  return data
}

function addRecord(storage, record) {
  const records = readRecords(storage)
  const prior = records.find(item => item.id === record.id)
  if (prior && prior.text === record.text) return
  if (prior) throw new Error('Record already exists')
  storage.setStorageSync(key, [record, ...records])
}

function removeRecord(storage, id) {
  storage.setStorageSync(key, readRecords(storage).filter(item => item.id !== id))
}

module.exports = { readRecords, addRecord, removeRecord }
