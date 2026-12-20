const BankView = (() => {
  const {el,button,panel,money}=Ledger
  const storageKey='ledger-link'
  const callback=()=>new URLSearchParams(location.search).has('oauth_state_id')
  let loading
  function loadLink(){
    if(!loading)loading=new Promise((resolve,reject)=>{
      const script=el('script')
      script.src='https://cdn.plaid.com/link/v2/stable/link-initialize.js'
      script.onload=resolve
      script.onerror=()=>{loading=null;reject(new Error('Could not load Plaid Link. Check your connection.'))}
      document.head.append(script)
    })
    return loading
  }
  async function launch(api,item,returning){
    const redirect=returning?location.href:undefined
    if(returning)history.replaceState(null,'','/')
    const session=returning?JSON.parse(sessionStorage.getItem(storageKey)||'null'):
      {...await api('banks/link'+(item?'?item='+item:''),'POST'),item}
    if(!session?.link_token)throw new Error('Link session expired. Connect again from this browser.')
    sessionStorage.setItem(storageKey,JSON.stringify(session))
    await loadLink()
    return new Promise((resolve,reject)=>{
      function done(){
        sessionStorage.removeItem(storageKey)
        link.destroy()
      }
      const link=window.Plaid.create({
        token:session.link_token,receivedRedirectUri:redirect,
        onExit(error){
          done()
          if(error)reject(new Error('Bank connection interrupted. Try again.'))
          else resolve()
        },
        async onSuccess(public_token,metadata){
          try{
            const id=session.item || (await api('banks/exchange','POST',{
              public_token,label:(metadata.institution?.name||'Linked bank').slice(0,100)
            })).id
            await api('banks/'+id+'/sync','POST')
            resolve()
          }catch(error){reject(error)}
          finally{done()}
        }
      })
      link.open()
    })
  }
  function show(root,banks,categories,api,refresh,jump){
    root.replaceChildren()
    const notice=el('p',null,'notice')
    notice.setAttribute('role','status');notice.hidden=true
    let busy=false
    async function run(fn){
      if(busy)return
      busy=true
      notice.hidden=false;notice.textContent='Working…'
      const enabled=root.querySelectorAll('button:enabled,input:enabled,select:enabled')
      enabled.forEach(n=>n.disabled=true)
      try{await fn();refresh()}
      catch(e){
        busy=false
        notice.textContent=e.message||'Request failed. Try again.'
        enabled.forEach(n=>n.disabled=false)
        notice.scrollIntoView({block:'nearest'})
      }
    }
    const connect=button('Connect with Plaid',()=>run(()=>launch(api,null,false)),'primary')
    const ready=banks.configured&&!banks.demo
    const setup=button('Set up Plaid',()=>toggleSetup(),'primary')
    const summary=panel('Bank connections',ready?connect:setup)
    root.append(notice,summary)
    summary.append(el('p',banks.demo?'This preview uses sample data. To link a real account, open the self-hosted app and choose Banks → Connect with Plaid.':
      'Only you see this feed. Adding transactions shares them with your household and changes your budget and cash balance.'))
    const guide=el('div',null,'plaid-guide')
    function toggleSetup(){
      guide.hidden=!guide.hidden
      setup.setAttribute('aria-expanded',String(!guide.hidden))
      setup.textContent=guide.hidden?'Set up Plaid':'Hide setup'
    }
    if(!ready){
      guide.id='plaid-guide';guide.hidden=true
      setup.setAttribute('aria-controls',guide.id)
      setup.setAttribute('aria-expanded','false')
      if(!banks.demo)summary.append(el('small','Plaid is not configured on this server yet.'))
      const docs=el('a','Plaid Dashboard ↗','text-btn')
      docs.href='https://dashboard.plaid.com/developers/keys';docs.target='_blank';docs.rel='noopener noreferrer'
      guide.append(el('b','Connect a US bank'),el('p','1. Use the Docker installation in the project README. Get Plaid Transactions access for your bank. Sandbox only offers test accounts.'),docs,
        el('p','2. On the server, set PLAID_ENV, PLAID_CLIENT_ID and PLAID_SECRET in .env. Generate PLAID_TOKEN_KEY once using the README instructions. Keep these values private.'),
        el('p','3. For bank sign-in redirects, register the app’s HTTPS root URL with Plaid and set PLAID_REDIRECT_URI to the same URL.'),
        el('p','4. Run docker compose up -d --build on the server. Open Banks in the hosted app and select Connect with Plaid. Use production for real accounts.'))
      if(!banks.demo)guide.append(button('Check server again',refresh,'outline'))
      summary.append(guide)
    }else{
      summary.append(el('small',banks.environment==='sandbox'?'Sandbox · Test accounts only':'Production · US banks · Posted USD transactions'))
    }
    for(const item of banks.items){
      const card=el('div',null,'agenda-row'),text=el('div')
      const status={waiting:'Waiting for bank history',reconnect:'Sign in again to resume syncing',error:'Sync failed · Check Plaid settings or try again',ready:'Connected'}
      text.append(el('b',item.label),el('small',(status[item.status]||'')+(item.synced?' · Last sync '+new Date(item.synced.replace(' ','T')+'Z').toLocaleString():'')))
      card.append(text)
      if(!banks.demo && banks.configured){
        const path='banks/'+item.id
        card.append(button('Sync now',()=>run(()=>api(path+'/sync','POST')),'outline'),
          button('Reconnect',()=>run(()=>launch(api,item.id,false)),'outline'),
          button('Disconnect',()=>{
            if(confirm('Disconnect '+item.label+' and remove its private feed? Shared entries will stay in your ledger.'))run(()=>api(path,'DELETE'))
          },'danger'))
      }
      summary.append(card)
      for(const account of item.balances||[]){
        const balance=el('div',null,'agenda-row'),label=el('div')
        const isDebt=['credit','loan'].includes(account.kind)
        label.append(el('b',account.label),el('small',account.kind+' · '+(banks.demo?'Sample balance':'Cached balance checked '+account.checked+' UTC')))
        balance.append(label,el('strong',account.cents==null?'Unavailable':isDebt&&account.cents<0?money(-account.cents)+' credit':money(account.cents)+(isDebt?' owed':'')))
        summary.append(balance)
      }
    }
    if(callback()&&!banks.demo)queueMicrotask(()=>run(()=>launch(api,null,true)))
    if(!banks.items.length)return
    const count=banks.count ?? banks.feed.length
    const queue=panel('To review · '+count,button('Refresh',refresh))
    root.append(queue)
    if(!banks.feed.length){
      queue.append(el('p','Nothing to review. New posted transactions appear after sync.'))
      return
    }
    queue.append(el('p','Skip transfers, card payments and expenses already recorded. Reconcile Payday cash after importing past transactions.'))
    const controls=el('div',null,'planner-toolbar bank-actions'), decisions=new Map()
    function submit(rows){
      if(banks.environment==='sandbox' && rows.some(r=>r.action==='add') &&
        !confirm('Add test data to your shared ledger? These sample entries affect household totals.'))return
      return run(()=>api('banks/review','POST',rows))
    }
    const commit=action=>submit([...decisions.values()].map(fn=>fn(action)))
    const add=button('Add selected',()=>commit('add'),'primary'),skip=button('Skip selected',()=>commit('skip'),'outline')
    function update(){
      add.disabled=skip.disabled=!decisions.size
      add.textContent='Add selected ('+decisions.size+')'
    }
    update()
    controls.append(skip,add);queue.append(controls)
    const list=el('datalist');list.id='bank-categories'
    categories.forEach(c=>list.append(new Option(c,c)));queue.append(list)
    const rows=banks.feed.slice(0,100)
    if(count>100)queue.append(el('small','Showing the 100 most recent. Review these to see more.'))
    for(const tx of rows){
      const row=el('div',null,'bank-row'),text=el('div'),check=el('input'),cat=el('input')
      const base={id:tx.id,revision:tx.revision}
      text.append(el('b',tx.description),el('small',tx.day+' · '+banks.items.find(i=>i.id===tx.item)?.label+' · '+tx.account))
      if(tx.learned)text.append(el('small','Suggested from a previous entry','income'))
      if(tx.possible_match)text.append(el('small','Possible duplicate · Same amount within 3 days','over'))
      const amount=el('b',(tx.kind==='income'?'+':'−')+money(tx.cents),tx.kind)
      if(tx.state==='new'){
        check.type='checkbox';check.setAttribute('aria-label','Select '+tx.description)
        cat.value=tx.category;cat.maxLength=100;cat.setAttribute('aria-label','Category for '+tx.description);cat.setAttribute('list',list.id)
        const decision=action=>({...base,action,category:cat.value.trim()||tx.category})
        check.onchange=()=>{if(check.checked)decisions.set(tx.id,decision);else decisions.delete(tx.id);update()}
        const send=action=>submit([decision(action)])
        row.append(check,text,amount,cat,button('Add',()=>send('add'),'outline'),button('Skip',()=>send('skip')))
      }else{
        text.append(el('small',(tx.state==='removed'?'Removed by bank':'Changed by bank')+' · Check your ledger before dismissing.','over'))
        row.classList.add('correction')
        row.append(text,amount)
        if(tx.entry_day)row.append(button('View '+tx.previous+' ('+money(tx.previous_cents)+')',()=>jump(tx.entry_day.slice(0,7))))
        row.append(button('Dismiss',()=>run(()=>api('banks/review','POST',[{...base,action:'skip'}])),'outline'))
      }
      queue.append(row)
    }
  }
  return {show,callback}
})()
