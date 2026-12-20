/* Household calculations shared by the hosted app and the sample ledger. */
const Finance=(()=>{
  const {el,button,panel,money}=Ledger
  const ms=86400000
  const stamp=d=>Date.parse(d+'T00:00:00Z')
  const plus=(d,n)=>new Date(stamp(d)+n*ms).toISOString().slice(0,10)
  const norm=s=>s.toLowerCase().trim().replace(/\s+/g,' ')
  const sum=(items,field='cents')=>items.reduce((s,e)=>s+e[field],0)
  const cents=n=>Math.round(Number(n)*100)
  const pct=n=>Math.round(n*100)+'%'
  function budgets(limits,history,settings,month){
    const result=new Map(limits.map(l=>[l.category,{...l}]))
    for(const [category,start] of Object.entries(settings.rollover)){
      if(start>=month)continue
      let carry=0
      for(const h of history){
        if(h.month>=start&&h.month<month&&h.category===category)
          carry=Math.max(0,carry+h.budget-h.spent)
      }
      if(!carry)continue
      const row=result.get(category)||{month,category,cents:0}
      row.carry=carry;row.cents+=carry
      result.set(category,row)
    }
    return [...result.values()]
  }
  function recurring(recent,today,ignored){
    const merchants=new Map()
    for(const row of recent){
      const key=norm(row.description)
      if(row.kind!=='expense'||ignored.includes(key))continue
      if(!merchants.has(key))merchants.set(key,[])
      merchants.get(key).push(row)
    }
    const found=[]
    for(const [key,items] of merchants){
      if(items.length<3)continue
      const [a,b,c]=items.sort((x,y)=>y.day.localeCompare(x.day))
      const period=[7,14,30,91].find(n=>[stamp(a.day)-stamp(b.day),stamp(b.day)-stamp(c.day)]
        .every(gap=>Math.abs(gap/ms-n)<=(n<30?2:n===30?4:8)))
      if(!period||today>plus(a.day,period+10))continue
      let next=plus(a.day,period)
      if(period>=30){
        const d=new Date(stamp(a.day))
        const day=Math.max(...[a,b,c].map(e=>Number(e.day.slice(-2))))
        d.setUTCMonth(d.getUTCMonth()+(period===30?2:4),0)
        d.setUTCDate(Math.min(day,d.getUTCDate()))
        next=d.toISOString().slice(0,10)
      }
      found.push({key,title:a.description,cents:a.cents,previous:b.cents,next,
        frequency:({7:'Weekly',14:'Biweekly',30:'Monthly',91:'Quarterly'})[period]})
    }
    return found.sort((a,b)=>a.next.localeCompare(b.next))
  }
  function payoff(positions,extra,mode){
    const debts=positions.filter(p=>p.kind==='Debt'&&p.cents>0).map(p=>({...p}))
    const budget=sum(debts,'minimum')+extra
    let interest=0
    const order=[]
    for(let month=1;month<=600;month++){
      let left=budget
      const open=debts.filter(p=>p.cents)
      for(const d of open){
        const charge=Math.round(d.cents*d.apr/120000)
        interest+=charge;d.cents+=charge
        const payment=Math.min(d.cents,d.minimum)
        d.cents-=payment;left-=payment
      }
      open.sort((a,b)=>mode==='Snowball'?a.cents-b.cents:b.apr-a.apr||a.cents-b.cents)
      for(const d of open){
        const payment=Math.min(d.cents,left)
        d.cents-=payment;left-=payment
        if(!d.cents)order.push({name:d.name,month})
      }
      if(!sum(debts))return {months:month,interest,order,budget}
      if(!Number.isSafeInteger(interest))break
    }
    return null
  }
  function forecast(d,today){
    const events=HouseholdPlanner.events(d,today,plus(today,366)).filter(e=>!e.done)
    const payday=events.find(e=>e.kind==='payday')
    const end=payday?.day||plus(today,13)
    const days=1+(stamp(end)-stamp(today))/ms
    const linked=new Set([...d.payments,...d.settlements].map(p=>p.entry_id))
    const variable=d.planning.recent.filter(e=>e.kind==='expense'&&e.day>=plus(today,-30)&&e.day<today&&!linked.has(e.id))
    const daily=Math.round(sum(variable)/30)
    const scheduled=FamilyBudget.dueThrough(d,end)+sum(d.future_expenses.filter(e=>e.day<=end))
    const income=sum(events.filter(e=>e.kind==='payday'&&e.day===end))
    return {end,days,daily,scheduled,income,overdue:FamilyBudget.dueThrough(d,plus(today,-1)),
      reserved:sum(d.goals,'reserved'),events:events.filter(e=>e.kind!=='payday'&&e.day<=plus(today,7))}
  }
  function prepare(d,month,today){
    const {settings,recent,history,current_limits}=d.planning
    const rules=new Map()
    for(const e of recent){
      const key=e.kind+'|'+norm(e.description)
      if(!rules.has(key))rules.set(key,e.category)
    }
    const feed=d.banks.feed.map(t=>{
      const suggestion=rules.get(t.kind+'|'+norm(t.description))
      return suggestion&&t.state==='new'?{...t,category:suggestion,learned:true}:t
    })
    const subs=recurring(recent,today,settings.ignored)
    const outlook=forecast(d,today)
    const alerts=[]
    const add=(title,note,page)=>alerts.push({title,note,page})
    const current=today.slice(0,7)
    for(const l of budgets(current_limits,history,settings,current)){
      const spent=sum(recent.filter(e=>e.kind==='expense'&&e.day.startsWith(current)&&e.category===l.category))
      if(spent>0&&spent>=l.cents*.9)add(l.category,spent>l.cents?money(spent-l.cents)+' over budget':money(l.cents-spent)+' left this month','Overview')
    }
    if(outlook.overdue)add('Past due',money(outlook.overdue)+' in unpaid scheduled expenses','Calendar')
    for(const event of outlook.events)add(event.title,money(event.cents)+' due '+event.day,'Calendar')
    for(const sub of subs)if(sub.cents>sub.previous)add(sub.title,'Recurring charge rose by '+money(sub.cents-sub.previous),'Insights')
    if(d.banks.items.some(i=>i.status==='reconnect'||i.status==='error'))add('Bank sync needs attention','Review your connections','Banks')
    return {...d,limits:budgets(d.limits,history,settings,month),banks:{...d.banks,feed},subs,outlook,alerts,rules}
  }
  function line(root,title,value,note){
    const row=el('div',null,'agenda-row'),text=el('div')
    text.append(el('b',title))
    if(note)text.append(el('small',note))
    row.append(text)
    if(typeof value==='string')row.append(el('strong',value))
    else row.append(value)
    root.append(row)
    return row
  }
  function field(form,label,name,value='',type='number',min='0'){
    const wrap=el('label',label),input=el('input')
    input.type=type;input.name=name;input.required=true;input.value=value
    if(type==='number'){input.step='.01';input.min=min;input.max='999999999.99'}
    if(type==='text')input.maxLength=100
    wrap.append(input);form.append(wrap)
    return input
  }
  function select(label,choices,value){
    const input=el('select')
    input.setAttribute('aria-label',label)
    for(const [k,v] of choices)input.add(new Option(v,k))
    input.value=value
    return input
  }
  // Only a count is shown outside the application. Never persist financial details here.
  const reminders='ledger-daily-alerts'
  async function notify(d,today){
    if(d.banks.demo||!d.alerts.length||!('Notification' in window)||Notification.permission!=='granted')return
    try{
      if(localStorage.getItem(reminders)!=='yes'||localStorage.getItem(reminders+'-last')===today)return
      const registration=await navigator.serviceWorker.ready
      await registration.showNotification('SimpliSave',{
        body:'You have '+d.alerts.length+' alerts to review.',tag:'household-alerts',icon:'/icon-192.png'
      })
      localStorage.setItem(reminders+'-last',today)
    }catch{ /* In-app alerts remain available without device permission. */ }
  }
  function show(root,d,page,month,today,send,go){
    root.replaceChildren()
    const {settings:s,revision,history}=d.planning
    const error=el('div',null,'notice')
    error.hidden=true;error.setAttribute('role','alert');root.append(error)
    let saving=false
    async function post(path,method,body){
      if(saving)return
      saving=true
      try{await send(path,method,body)}
      catch(e){
        error.hidden=false;error.textContent=e.message+' Refresh to reload the latest values.'
        error.append(button('Refresh',()=>location.reload()))
        error.scrollIntoView({block:'nearest'})
      }finally{saving=false}
    }
    const save=change=>post('planning','PUT',{revision,settings:{...s,...change}})
    function card(title,action){
      const p=panel(title,action);root.append(p);return p
    }
    function submit(form,label,fn){
      const b=el('button',label,'primary');b.type='submit';form.append(b)
      form.onsubmit=e=>{e.preventDefault();fn(Object.fromEntries(new FormData(form)))}
    }
    if(page==='Household')Household.show(root,d,month,today,save,post,go)
    if(page==='Payday'){
      const p=card('Payday forecast')
      const o=d.outlook
      if(!d.cash){p.append(el('p','Set household cash above to try a purchase.'));return}
      const form=el('div',null,'finance-fields')
      const daily=field(form,'Daily spending estimate ($)','daily',(o.daily/100).toFixed(2))
      const purchase=field(form,'What if I spend ($)','purchase','0')
      const result=el('div')
      result.setAttribute('aria-live','polite')
      function calculate(){
        result.replaceChildren()
        if(!daily.checkValidity()||!purchase.checkValidity()){result.textContent='Enter positive dollar amounts or zero.';return}
        const spending=cents(daily.value)*o.days, cost=cents(purchase.value)
        const before=d.cash.balance-o.scheduled-spending-cost
        const free=before-o.reserved-Math.max(0,d.cash.buffer-spending)
        line(result,'Bills and future expenses',money(o.scheduled))
        line(result,'Estimated everyday spending',money(spending),o.days+' days through '+o.end)
        line(result,'Cash before expected pay',money(before),'Includes the hypothetical purchase')
        line(result,'After reserves and remaining buffer',money(free),free<0?'Projected shortfall':'Unallocated cash')
        if(o.income)line(result,'If scheduled pay arrives',money(before+o.income),'Cash including '+money(o.income)+' expected income')
      }
      daily.oninput=purchase.oninput=calculate
      p.append(el('p','Try a purchase without changing the ledger. Daily spending starts at the prior 30 days of expenses divided by 30, excluding recorded bills and installments. Adjust it for irregular expenses.'),form,result)
      calculate()
    }
    if(page==='Goals'){
      const p=card('Savings buckets')
      line(p,'Total set aside',money(sum(d.goals,'reserved')),d.cash?money(d.cash.balance-sum(d.goals,'reserved'))+' cash outside buckets':'Set cash in Payday to see what remains.')
      p.append(el('p','Use a goal above as a bucket. Allocations change your safe-to-spend amount without moving money at the bank.'))
      if(!d.goals.length)return
      const form=el('form',null,'finance-fields')
      const bucket=select('Bucket',d.goals.map(g=>[g.id,g.title]),d.goals[0].id)
      const action=select('Action',[['add','Set aside'],['release','Release']],'add')
      form.append(bucket,action);field(form,'Amount ($)','amount','','number','.01')
      submit(form,'Update bucket',v=>{
        const g=d.goals.find(g=>g.id===bucket.value)
        const reserved=g.reserved+cents(v.amount)*(action.value==='add'?1:-1)
        if(reserved<0||reserved>99999999999){error.textContent='Check the bucket balance and amount.';error.hidden=false;return}
        post('goals/'+g.id+'?revision='+g.revision,'PUT',{title:g.title,baby:!!g.baby,target:g.target,reserved})
      })
      p.append(form)
    }
    if(page==='Insights'){
      const expenses=d.entries.filter(e=>e.kind==='expense'&&e.day<=today)
      const grid=el('div',null,'dashboard');root.append(grid)
      const heat=panel('Spending calendar'),people=panel('Household spending')
      grid.append(heat,people)
      const calendar=el('div',null,'heatmap')
      const start=new Date(month+'-01T00:00:00Z')
      const last=new Date(stamp(month+'-01'))
      last.setUTCMonth(last.getUTCMonth()+1,0)
      const days=Array.from({length:last.getUTCDate()},(_,i)=>{
        const day=plus(month+'-01',i)
        const purchases=expenses.filter(e=>e.day===day)
        return {day,purchases,total:sum(purchases)}
      })
      const peak=days.reduce((a,b)=>a.total>=b.total?a:b)
      const detail=el('div')
      function pick(item){
        detail.replaceChildren()
        for(const b of calendar.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.day===item.day))
        line(detail,item.day,money(item.total),item.purchases.length+' purchases')
        for(const e of item.purchases)line(detail,e.description,money(e.cents),e.category)
      }
      for(const ch of 'SMTWTFS')calendar.append(el('small',ch))
      for(let i=0;i<start.getUTCDay();i++)calendar.append(el('span'))
      days.forEach((item,i)=>{
        const cell=button(i+1,()=>pick(item),'heat-cell')
        cell.dataset.day=item.day
        cell.title=item.day+' · '+money(item.total)
        cell.setAttribute('aria-label',cell.title)
        if(item.total)cell.style.background='color-mix(in srgb, var(--accent) '+(14+42*item.total/peak.total)+'%, var(--surface))'
        calendar.append(cell)
      })
      heat.append(el('small','Darker or brighter cells indicate higher spending. Select a day for details.'),calendar,detail)
      pick(peak)
      const members=[['shared','Shared'],...d.members.map(m=>[m.login,m.name])]
      const owner=e=>Household.owner(d,e)
      const total=sum(expenses)
      for(const [id,name] of members){
        const amount=sum(expenses.filter(e=>owner(e)===id))
        line(people,name,money(amount),total?pct(amount/total)+' of expenses':'No spending')
        const track=el('div',null,'track'),bar=el('i')
        bar.style.display='block';bar.style.background='var(--accent)';bar.style.width=total?100*amount/total+'%':'0%'
        track.append(bar);people.append(track)
      }
      people.append(el('p','Expenses default to Shared. Assign personal purchases here or in Household.'))
      const details=el('details')
      details.append(el('summary','Assign expenses ('+expenses.length+')'))
      for(const e of expenses){
        const input=select('Owner of '+e.description,members,owner(e))
        input.onchange=()=>save({assigned:{...s.assigned,[e.id]:input.value}})
        line(details,e.description,input,e.day+' · '+money(e.cents))
      }
      people.append(details)
      const subscriptions=card('Subscriptions & recurring charges')
      subscriptions.append(el('small','Estimates from the latest three ledger charges at regular intervals. Check these before scheduling a bill.'))
      if(!d.subs.length)subscriptions.append(el('p','No recurring charges detected.'))
      for(const sub of d.subs){
        const diff=sub.cents-sub.previous
        const note=sub.frequency+' · Next estimate '+sub.next+(diff?' · '+(diff>0?'Up ':'Down ')+money(Math.abs(diff)):'')
        const row=line(subscriptions,sub.title,money(sub.cents),note)
        row.append(button('Hide',()=>save({ignored:[...s.ignored,sub.key]})))
      }
      if(s.ignored.length)subscriptions.append(button('Restore hidden merchants',()=>save({ignored:[]})))
      const rollover=card('Budget rollover')
      rollover.append(el('p','Carry unused category funds forward from a selected month. Overspending reduces the available carry to zero. Changing a past entry recalculates later months.'))
      const form=el('form',null,'finance-fields')
      const cats=[...new Set(history.map(h=>h.category))].sort()
      if(cats.length){
        const category=select('Category',cats.map(c=>[c,c]),cats[0])
        form.append(category)
        const startMonth=field(form,'Start saving unused funds in','month',month,'month')
        startMonth.max='9999-12'
        submit(form,'Enable rollover',v=>save({rollover:{...s.rollover,[category.value]:v.month}}))
        rollover.append(form)
      }else rollover.append(el('p','Set a budget in Overview first.'))
      for(const [category,from] of Object.entries(s.rollover)){
        const carry=d.limits.find(l=>l.category===category)?.carry||0
        line(rollover,category,button('Turn off',()=>{
          const rollover={...s.rollover};delete rollover[category];save({rollover})
        }),money(carry)+' carried into '+month+' · Started '+from)
      }
      const learned=card('Merchant categories')
      learned.append(el('p','Bank review suggests the category from your latest matching merchant and transaction type in the past 13 months. Edit an entry or change its category before adding it to teach the next suggestion.'))
      const search=el('input'),results=el('div')
      search.type='search';search.placeholder='Search learned merchants';search.setAttribute('aria-label',search.placeholder)
      const update=()=>{
        results.replaceChildren()
        const rows=[...d.rules].filter(([key])=>key.includes(norm(search.value)))
        for(const [key,category] of rows.slice(0,20)){
          const split=key.indexOf('|')
          line(results,key.slice(split+1),category,key.slice(0,split))
        }
        if(!rows.length)results.append(el('p','No matches yet.'))
        if(rows.length>20)results.append(el('small','Showing 20 matches. Narrow the search for more.'))
      }
      learned.append(search,results);search.oninput=update;update()
    }
    if(page==='Wealth'){
      const assets=sum(s.positions.filter(p=>p.kind==='Asset'))+(s.include_cash&&d.cash?d.cash.balance:0)
      const debts=sum(s.positions.filter(p=>p.kind==='Debt'))
      const net=assets-debts
      const top=card('Household net worth',button('Save snapshot',()=>{
        const snapshot={day:today,assets:Math.max(assets,0),debts:debts+Math.max(0,-assets)}
        const older=s.snapshots.filter(x=>x.day!==today)
        if(older.length!==s.snapshots.length&&!confirm('Replace today’s saved net worth?'))return
        save({snapshots:[snapshot,...older].sort((a,b)=>b.day.localeCompare(a.day))})
      },'primary'))
      top.append(el('strong',money(net),'spend-amount'))
      line(top,'Assets',money(assets));line(top,'Debt',money(debts))
      top.append(el('p','Only listed balances count. Add private bank balances manually if you want to share them. Avoid counting cash and reserved savings twice.'))
      if(d.cash||s.include_cash)top.append(button(s.include_cash?'Exclude Payday cash':'Include Payday cash ('+money(d.cash.balance)+')',()=>save({include_cash:!s.include_cash}),'outline'))
      const positions=card('Assets & debts')
      const editor=el('div')
      function edit(p){
        editor.replaceChildren()
        const form=el('form',null,'finance-fields')
        const kind=select('Type',[['Asset','Asset'],['Debt','Debt']],p?.kind||'Asset')
        form.append(kind)
        const name=field(form,'Name','name',p?.name||'','text')
        field(form,'Balance ($)','amount',p?p.cents/100:'')
        const rate=field(form,'APR (%)','rate',(p?.apr||0)/100)
        rate.max='1000'
        const minimum=field(form,'Monthly minimum ($)','minimum',(p?.minimum||0)/100)
        function toggle(){for(const input of [rate,minimum])input.parentElement.hidden=kind.value!=='Debt'}
        kind.onchange=toggle;toggle()
        submit(form,p?'Save balance':'Add balance',v=>{
          if(!name.value.trim())return
          const row={id:p?.id||crypto.randomUUID(),name:v.name.trim(),kind:kind.value,cents:cents(v.amount),
            apr:kind.value==='Debt'?cents(v.rate):0,minimum:kind.value==='Debt'?cents(v.minimum):0}
          save({positions:[...s.positions.filter(x=>x.id!==row.id),row]})
        })
        if(p)form.append(button('Cancel',()=>edit()))
        editor.append(form)
        if(p)name.focus()
      }
      for(const p of s.positions){
        const row=line(positions,p.name,money(p.cents),p.kind==='Debt'?'Debt · '+p.apr/100+'% APR · '+money(p.minimum)+' minimum':'Asset')
        row.append(button('Edit',()=>edit(p)),button('Remove',()=>{
          if(confirm('Remove '+p.name+' from your household totals?'))save({positions:s.positions.filter(x=>x.id!==p.id)})
        },'danger'))
      }
      edit();positions.append(editor)
      const payoffCard=card('Debt payoff')
      payoffCard.append(el('p','Compares a fixed monthly payment using your entered minimums plus extra. Estimates assume monthly interest at APR ÷ 12, no new charges and no fees.'))
      if(debts){
        const form=el('form',null,'finance-fields'),comparison=el('div',null,'plan-totals')
        const extra=field(form,'Extra per month ($)','extra',s.extra/100)
        submit(form,'Save monthly extra',v=>save({extra:cents(v.extra)}))
        function compare(){
          comparison.replaceChildren()
          if(!extra.checkValidity())return
          for(const mode of ['Snowball','Avalanche']){
            const result=payoff(s.positions,cents(extra.value),mode)
            const box=el('div')
            box.append(el('b',mode),el('small',mode==='Snowball'?'Smallest balance first':'Highest APR first'))
            if(result){
              box.append(el('strong',result.months+' months'),el('small',money(result.interest)+' interest · '+money(result.budget)+'/mo'))
              for(const item of result.order)box.append(el('small',item.name+' · month '+item.month))
            }else box.append(el('p','Not repaid within 50 years. Try a larger payment.'))
            comparison.append(box)
          }
        }
        extra.oninput=compare;compare()
        payoffCard.append(form,comparison)
      }else payoffCard.append(el('small','Add a debt above to compare strategies.'))
      const historyCard=card('Net worth history')
      if(!s.snapshots.length)historyCard.append(el('p','Save a snapshot above to start tracking changes.'))
      s.snapshots.forEach((v,i)=>{
        const prev=s.snapshots[i+1]
        line(historyCard,v.day,money(v.assets-v.debts),prev?money(v.assets-v.debts-prev.assets+prev.debts)+' change':'First snapshot')
      })
    }
    if(page==='Alerts'){
      const p=card('Household alerts')
      p.append(el('p','Upcoming bills in the next seven days, overdue payments, price increases, bank issues and current budgets at 90% or above.'))
      if(!d.alerts.length)p.append(el('b','You’re caught up.'))
      if(!d.banks.demo&&'Notification' in window&&'serviceWorker' in navigator){
        const reminder=card('Device reminders')
        reminder.append(el('p','Show a notification count once per day when this browser loads the budget with active alerts. No amounts or merchant names appear on your lock screen.'))
        const note=el('p')
        const toggle=button('Enable reminders',async()=>{
          try{
            if(localStorage.getItem(reminders)==='yes'){
              localStorage.removeItem(reminders)
              toggle.textContent='Enable reminders'
              note.textContent='Reminders off.'
            }else if(await Notification.requestPermission()==='granted'){
              localStorage.setItem(reminders,'yes')
              toggle.textContent='Disable reminders'
              note.textContent='Reminders enabled on this browser.'
              void notify(d,today)
            }else note.textContent='Notifications are blocked in browser settings.'
          }catch{note.textContent='Device reminders are unavailable in this browser.'}
        },'outline')
        try{if(localStorage.getItem(reminders)==='yes')toggle.textContent='Disable reminders'}catch{}
        reminder.append(toggle,note)
      }
      for(const a of d.alerts)line(p,a.title,button('Open '+a.page,()=>go(a.page)),a.note)
    }
  }
  return {prepare,show,budgets,recurring,payoff,forecast,notify}
})()
