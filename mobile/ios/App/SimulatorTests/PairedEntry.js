// Loaded only by the simulator test target and the loopback Android test server.
// Replace the unavailable provider directory, keeping the real native bridges.
(() => {
  const ios = location.origin === 'https://parity.elynear.invalid'
  if (!ios && !/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin)) throw Error('Unexpected test origin')
  const providers = ios ? ['apple', 'email', 'google', 'account'] : ['google', 'email', 'apple', 'account']
  const directory = {
    data: ['apple', 'google'].map(id => ({id, enabled:true, nativeHandoffEnabled:true})),
    meta: {loginPolicy:{channels:[...providers,'guest'], registration:'open', preferred:'auto',
      maintenance:false, revision:0, resetEnabled:false, promotedChannels:providers}}
  }
  localStorage.setItem('elysium.lang.v1','en')
  localStorage.setItem('elysium.v1',JSON.stringify({theme:'day',calm:true,sound:false,large:false}))
  const sample = ios ? JSON.parse(sessionStorage.getItem('paired-test-reads') || 'null') : window.__pairedReads
  sessionStorage.removeItem('paired-test-reads')
  delete window.__pairedReads
  const writes = []
  let interruptDirectory = false, unavailableReads = 0
  window.fetch = async (input, options) => {
    const url = new URL(input.url || input, location.href)
    const method = options?.method || input.method || 'GET'
    // Opening an existing thread uses a POST to resolve its binding. Only
    // the pre-existing person in this directory can be looked up. No
    // creation, receipt acknowledgment, consent or message can succeed.
    if (sample && url.origin === location.origin && method === 'POST' && url.pathname === '/v1/conversations') {
      const target = JSON.parse(options?.body ?? '{}')
      const chat = sample[url.pathname].data.find(item => item.personId === target.personId)
      if (target.kind === 'direct' && chat && Object.keys(target).length === 2 &&
          new Headers(options.headers).has('Idempotency-Key')) {
        return new Response(JSON.stringify(sample[url.pathname + '/' + chat.conversationId]),
          {headers:{'Content-Type':'application/json'}})
      }
    }
    if (method !== 'GET') writes.push(url.pathname)
    const local = url.origin === location.origin && method === 'GET'
    if (local && sample && Object.hasOwn(sample,url.pathname)) {
      const value = sample[url.pathname]
      return typeof value === 'string' ? new Response(value, {headers:{'Content-Type':'text/plain'}})
        : new Response(JSON.stringify(value), {headers:{'Content-Type':'application/json'}})
    }
    const auth = local && url.pathname === '/v1/auth/providers'
    if (auth && interruptDirectory) {
      unavailableReads++
      return new Response(JSON.stringify({error:{code:'UNAVAILABLE'}}),
        {status:503,headers:{'Content-Type':'application/json'}})
    }
    const session = local && ['/v1/sessions/current', '/v1/accounts/me'].includes(url.pathname)
    return new Response(JSON.stringify(auth ? directory : {error:{code:session ? 'UNAUTHENTICATED' : 'UNAVAILABLE'}}),
      {status:auth ? 200 : session ? 401 : 503, headers:{'Content-Type':'application/json'}})
  }
  async function returningUser(writes) {
    const buttons = () => [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width)
    const label = b => b.getAttribute('aria-label') || b.innerText.trim()
    const exact = name => buttons().find(b => label(b) === name)
    const part = name => buttons().find(b => label(b).includes(name))
    const has = text => document.body.innerText.includes(text)
    const pause = ms => new Promise(done => setTimeout(done,ms))
    async function wait(predicate, name) {
      for (let i=0; i<120; i++) {
        if (predicate()) return
        await pause(70)
      }
      throw Error('Did not reach '+name)
    }
    async function press(name, contains=false, frontmost=false) {
      const find = () => frontmost ? buttons().filter(b => label(b) === name).at(-1)
        : contains ? part(name) : exact(name)
      await wait(() => find() && !find().disabled, name)
      const button = find()
      button.scrollIntoView({block:'center',behavior:'instant'})
      await pause(220)
      // A mounted but covered control would still pass a programmatic click.
      await wait(() => {
        const rect = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))
      }, 'uncovered '+name)
      button.click()
    }
    await wait(() => has('We saw the sunset.') && exact('Moments'), 'conversation list')
    const cap = window.Capacitor
    if (!cap?.isNativePlatform?.() || cap.getPlatform() !== (ios ? 'ios' : 'android') ||
        typeof cap.nativePromise !== 'function' || !cap.isPluginAvailable('WindowSurface')) {
      throw Error('Native settings bridge lost after reload')
    }
    await press('Kai', true)
    await wait(() => exact('Chat details') && exact('We saw the sunset.'), 'conversation')
    await press('More')
    await wait(() => exact('Camera'), 'chat attachments')
    await press('Calls', true)
    await press('Continue to voice call')
    await wait(() => exact('Connect') && document.querySelector('.call-kind'), 'voice confirmation')
    await document.fonts.ready
    await pause(480)
    const caption = document.querySelector('.call-kind')
    const rect = caption.getBoundingClientRect()
    if (caption.innerText !== 'AI voice call · synthesized voice' || rect.width < 1 ||
        caption.scrollWidth > caption.clientWidth + 1 || caption.scrollHeight > caption.clientHeight + 1 ||
        rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight) {
      throw Error('The voice disclosure is missing or clipped')
    }
    const connect = exact('Connect')
    const box = connect.getBoundingClientRect()
    if (connect.disabled || !connect.contains(document.elementFromPoint(box.x+box.width/2, box.y+box.height/2))) {
      throw Error('Connection control is not reachable')
    }
    window.pairedCallFrame = [box.left/innerWidth, box.right/innerWidth, (box.top+box.height/2)/innerHeight]
    window.finishPairedSession = finish
    return 'Call preview'

    async function finish() {
      await press('Back', false, true)
      await wait(() => !exact('Connect'), 'cancel call')
      await press('Back')
      await press('Moments')
      await wait(() => has('A quiet evening.'), 'populated Moments')
      await press('Post actions')
      await press('Comment')
      await wait(() => exact('Send') && document.querySelector('input[placeholder=Comment]'), 'comment field')
      await press('Close')
      await press('Discover')
      await wait(() => exact('Find them'), 'Discover')
      await press('Me')
      await press('Privacy & AI')
      await wait(() => part('Characters, conversations'), 'privacy choices')
      const nav = document.querySelector('.app-bottom-nav')
      if (nav?.getBoundingClientRect().width) throw Error('Navigation covers the active sheet')
      await wait(() => exact(ios ? 'Open Settings' : 'Open app settings'), 'device settings shortcut, visible matches ' +
        JSON.stringify(buttons().map(label).filter(name => /settings/i.test(name))))
      await press('Characters, conversations', true)
      await wait(() => exact('Withdraw text storage permission'), 'privacy details')
      await press('Close')
      await press('Assets and records', true)
      await press('Usage history')
      await wait(() => has('used yet'), 'usage history')
      await press('Order history')
      await wait(() => has('No orders yet'), 'empty order history')
      if (writes.some(path => !/^\/v1\/conversations\/[\w-]+\/read-replies$/.test(path))) {
        throw Error('Unexpected write during read-only walk: ' + writes.join(', '))
      }
      return 'Chat + Moments + Privacy + Wallet'
    }
  }

  if (sample) {
    window.checkPairedSession = () => returningUser(writes)
    return
  }
  // All identifiers are well-formed but this device has no session. Neither a camera
  // request nor a file picker should escape this screen, even on a second attempt.
  async function checkSignedOutFiles(bridge, assert) {
    const id = () => crypto.randomUUID()
    const identity = {accountId:id(), sessionId:id()}, pageId = id()
    const capture = (method, args) => bridge.nativePromise('ChatCapture',method,args)
    const idle = async () => (await capture('getPending',{identity,pageId})).pending === false
    assert(await idle(), 'Expected an empty capture journal')
    const owner = {...identity, personId:id(), conversationId:id()}
    const error = await capture('capture',{owner,operationId:id(),pageId}).then(()=>null,e=>e.code)
    assert((error==='UNAUTHENTICATED' || (!ios && error==='CAPTURE_SERVICE_UNAVAILABLE')) && await idle(),
      'An unavailable session must not start a camera operation')
    for (let attempt=0;attempt<2;attempt++) {
      const args = {expectedSessionId:identity.sessionId, operationId:id(), requestId:id(), grantId:id()}
      const result = bridge.nativePromise('DataExport','save',args).then(()=>null,e=>e.code)
      let timer
      try {
        const timeout = new Promise(resolve => {timer=setTimeout(()=>resolve('timeout'),8000)})
        assert(await Promise.race([result,timeout])==='UNAUTHENTICATED', 'Export needs a session before asking for a folder')
      } finally {
        clearTimeout(timer)
        await bridge.nativePromise('DataExport','cancel',{operationId:args.operationId,expectedSessionId:identity.sessionId})
      }
    }
  }

  window.checkPairedEntry = async () => {
    const assert = (condition, message) => { if (!condition) throw Error(message) }
    const wait = async predicate => {
      for (let n=0; n<200; n++) {
        if (predicate()) return
        await new Promise(done => setTimeout(done, 70))
      }
      throw Error('Entry did not reach its expected state')
    }
    const buttons = () => [...document.querySelectorAll('button')].filter(b=>b.getBoundingClientRect().width)
    const label = b => b.getAttribute('aria-label') || b.innerText.trim()
    const button = name => buttons().find(b => label(b) === name)
    const primary = ios ? 'Apple' : 'Google'
    const secondary = ios ? 'Google' : 'Apple'
    await wait(() => button('Sign in with '+primary) && button('Sign in with '+secondary))
    const bridge = window.Capacitor
    assert(bridge.isNativePlatform() && bridge.getPlatform() === (ios?'ios':'android'), 'Expected a native app')
    const plugins = ['NativeAuth','WindowSurface','ChatCapture','DataExport','OfflineHome','OfflineCache','CallAudio']
    if (ios) plugins.push('ChatPush','PostageStore')
    for (const name of plugins) assert(bridge.isPluginAvailable(name), 'Missing native plugin '+name)
    const call = (plugin, method) => bridge.nativePromise(plugin, method, {})
    const info = await call('WindowSurface','getClientInfo')
    assert(info.channel === 'debug', 'Run only in Debug')
    assert(!((await call('OfflineHome','read')).sessionPresent), 'Use an empty simulator')
    for (const [plugin, method] of [['ChatCapture','capture'],['DataExport','save']]) {
      assert(await call(plugin,method).then(()=>false,()=>true), 'Missing owner must be rejected')
    }
    await checkSignedOutFiles(bridge, assert)
    const first = () => buttons().map(label).find(name => name.startsWith('Sign in with '))
    assert(first() === 'Sign in with '+primary, 'Incorrect primary channel')
    // A connection can return before the sign-in directory is reachable.
    // Neither network notification should start login or need a manual tap.
    interruptDirectory = true
    window.dispatchEvent(new Event('online'))
    await wait(() => unavailableReads>0 && !button('Sign in with '+primary) && !button('Sign in with '+secondary))
    interruptDirectory = false
    window.dispatchEvent(new Event('online'))
    await wait(() => button('Sign in with '+primary) && button('Sign in with '+secondary))
    assert(first() === 'Sign in with '+primary, 'Incorrect order after reconnection')
    for (const provider of [primary, secondary]) {
      const start = button('Sign in with '+provider)
      start.scrollIntoView({block:'center',behavior:'instant'})
      const rect = start.getBoundingClientRect()
      assert(start.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)), 'Obscured '+provider)
      start.click()
      await wait(() => button('Continue with '+provider) && button('Cancel'))
      button('Cancel').click()
      await wait(() => !button('Continue with '+provider))
    }
    assert(!writes.length, 'A cancelled sign-in must not submit')
    return primary+' + '+secondary
  }
})()
