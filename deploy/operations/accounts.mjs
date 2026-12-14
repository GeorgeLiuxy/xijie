import { readFileSync } from 'node:fs'
import { openAdminStore } from './admin-store.mjs'
import { OperationError } from './errors.mjs'
import { databaseFile } from './admin-server.mjs'

process.umask(0o077)
const [command,username,role,...extra]=process.argv.slice(2)
if (extra.length || !username || !['bootstrap','set','disable'].includes(command) ||
    (command==='set' ? !['owner','viewer'].includes(role) : role!==undefined)) {
  console.error('用法: accounts.mjs bootstrap 账号 | set 账号 owner或viewer | disable 账号')
  process.exit(2)
}
const store=openAdminStore(databaseFile)
try {
  if (command==='disable') store.disable(username)
  else {
    if (process.stdin.isTTY) throw new OperationError('请使用隐藏输入的管理命令设置密码。')
    const password=readFileSync(0,'utf8').replace(/\r?\n$/,'')
    if (command==='bootstrap') await store.bootstrap(username,password)
    else await store.provision(username,role,password)
  }
  console.log('管理员操作已完成。')
} catch(error) {
  console.error(error instanceof OperationError?error.message:'操作未完成，请检查专用运营库。')
  process.exitCode=1
} finally { store.close() }
