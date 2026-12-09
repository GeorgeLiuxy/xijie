import 'reflect-metadata'
import { Pool } from 'pg'
import { readConfig } from './config.js'
import { GiftsError } from './contracts.js'
import { Dependencies } from './dependencies.js'
import { GiftsStore } from './store.js'
import { readPlayConfig } from './play-config.js'
import { PlayStore } from './play-store.js'
import { PlayAdminStore } from './play-admin-store.js'
import { readAdminSettings, startPlayAdmin } from './play-admin-server.js'

let pool: Pool | undefined
try {
  // Never emit a browser password to a service manager, file or captured CI log.
  if (!process.stdout.isTTY || !process.stdin.isTTY) throw new GiftsError(403,'INTERACTIVE_TERMINAL_REQUIRED')
  const config = readConfig()
  const payment = readPlayConfig()
  if (!payment) throw new GiftsError(503,'PLAY_PAYMENTS_DISABLED')
  const settings = readAdminSettings([
    config.serviceToken, config.rightsToken, config.conversationsToken, config.socialToken, config.mediaToken,
    payment.encryptionKey.toString('hex'),
  ])
  pool = new Pool({ connectionString:config.databaseUrl, max:4, connectionTimeoutMillis:5000, statement_timeout:10000 })
  const gifts = new GiftsStore(pool, new Dependencies(config), { financialRetention:config.financialRetention })
  const play = new PlayStore(gifts,payment)
  await play.initialize()
  const service = await startPlayAdmin(new PlayAdminStore(play),settings.operator,settings.port)
  process.stdout.write('Elynear · '+payment.provider.mode+' · '+settings.operator.role+'\n'+service.origin+'\n一次性口令（5 分钟有效） '+service.loginCode+'\n')
  const close = async () => { await service.close(); await pool?.end() }
  process.once('SIGINT',close)
  process.once('SIGTERM',close)
} catch (error) {
  console.error(JSON.stringify({ completed:false, code:error instanceof GiftsError ? error.code : 'PLAY_ADMIN_START_FAILED' }))
  await pool?.end()
  process.exitCode=1
}
