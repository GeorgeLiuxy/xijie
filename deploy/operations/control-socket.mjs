import { request } from 'node:http'

export function controlRequest(socketPath, input) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath, path:'/control', method:'POST', agent:false,
      signal:AbortSignal.timeout(20000), headers:{'content-type':'application/json'},
    }, res => {
      const parts = []
      let size = 0
      res.on('error', reject)
      res.on('data', chunk => {
        size += chunk.length
        if (size > 8192) return res.destroy(new Error('Oversized control response'))
        parts.push(chunk)
      })
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))) }
        catch { reject(new Error('Invalid control response')) }
      })
    })
    req.on('error', reject)
    req.end(JSON.stringify(input))
  })
}
