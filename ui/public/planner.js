/* Shared presentation for the online app and the standalone household demo. */
const HouseholdPlanner = (() => {
  const dayMs = 86400000
  const stamp = day => Date.parse(day+'T00:00:00Z')
  const iso = stamp => new Date(stamp).toISOString().slice(0,10)
  const plus = (day,n) => iso(stamp(day)+n*dayMs)
  const dateLabel = day => new Date(stamp(day)).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'})
  const usd = n => (n/100).toLocaleString('en-US',{style:'currency',currency:'USD'})
  function elem(tag,text,cls){
    const n=document.createElement(tag)
    if(text!==undefined)n.textContent=text
    if(cls)n.className=cls
    return n
  }
  function button(text,fn,cls='outline'){
    const n=elem('button',text,cls);n.type='button';n.onclick=fn;return n
  }
  function events(data,start,end){
    const list=[]
    const recorded=new Set(data.settlements.map(s=>s.schedule_id+'/'+s.day))
    for(const s of data.schedules){
      const origin=stamp(s.start_day)
      for(let t=Math.max(stamp(start),origin);t<=stamp(end);t+=dayMs){
        const day=iso(t), gap=(t-origin)/dayMs
        const date=new Date(t)
        const last=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate()
        const repeats=s.cadence==='Monthly'?date.getUTCDate()===Math.min(Number(s.start_day.slice(-2)),last):s.cadence==='Weekly'?gap%7===0:s.cadence==='Every two weeks'?gap%14===0:gap===0
        if(repeats)list.push({day,title:s.title,kind:s.kind,cents:s.cents,id:s.id,done:recorded.has(s.id+'/'+day),detail:s.cadence})
      }
    }
    for(const p of data.plans){
      for(let i=0;i<p.installments;i++){
        const day=plus(p.first_due,i*p.interval_days)
        if(day>=start&&day<=end)list.push({day,title:p.purchase,kind:'installment',detail:p.provider+' · '+(i+1)+' of '+p.installments,cents:Math.floor(p.cents/p.installments)+Number(i<p.cents%p.installments),id:p.id,number:i+1,done:data.payments.some(x=>x.plan_id===p.id&&x.number===i+1)})
      }
    }
    return list.sort((a,b)=>a.day.localeCompare(b.day)||a.title.localeCompare(b.title))
  }
  const themes=['Bright','Dark','Soft']
  function theme(value){
    try{value=value||localStorage.getItem('ledger-appearance')||'Bright';localStorage.setItem('ledger-appearance',value)}catch{}
    document.documentElement.dataset.appearance=themes.includes(value)?value:'Bright'
  }
  function appearance(root){
    root.replaceChildren(elem('h2','Appearance'))
    const options=elem('div',undefined,'appearance-options')
    for(const t of themes){
      const b=button(t,()=>{theme(t);appearance(root)})
      b.setAttribute('aria-pressed',String(document.documentElement.dataset.appearance===t))
      options.append(b)
    }
    root.append(options)
  }
  function show(root,data,page,month,today,send){
    root.replaceChildren()
    const status=elem('p');status.setAttribute('role','status')
    const dialog=elem('dialog'),form=elem('form'),heading=elem('h2'),fields=elem('div',undefined,'planner-fields'),error=elem('div')
    error.setAttribute('role','alert')
    const actions=elem('div',undefined,'sectionhead'),commit=elem('button','Save','primary')
    actions.append(button('Cancel',()=>dialog.close()),commit);form.append(heading,fields,error,actions);dialog.append(form);root.append(dialog)
    function field(title,name,type,value,options){
      const label=elem('label',title),input=elem(options?'select':'input')
      if(options)for(const text of options)input.append(elem('option',text))
      else input.type=type
      input.required=true;input.name=name;input.value=value
      if(type==='number'){input.step='0.01';input.min='0.01';input.max='999999999.99'}
      if(type==='text')input.maxLength=100
      label.append(input);fields.append(label)
    }
    let recording
    function open(kind,event){
      recording=event;fields.replaceChildren();error.textContent=''
      heading.textContent=event?(event.kind==='payday'?'Record income':'Record payment'):'Schedule '+(kind==='payday'?'a payday':'a bill')
      if(event){fields.append(elem('p',event.title+' · '+usd(event.cents)));field('Transaction date','day','date',today)}
      else{field('Name','title','text','');field('Amount (USD)','amount','number','');field('First date','start_day','date',month===today.slice(0,7)||page!=='Calendar'?today:month+'-01');field('Repeats','cadence','select',kind==='payday'?'Every two weeks':'Monthly',['Once','Weekly','Every two weeks','Monthly']);form.dataset.kind=kind}
      dialog.showModal()
    }
    form.onsubmit=async e=>{
      e.preventDefault();const v=Object.fromEntries(new FormData(form));commit.disabled=true
      try{
        if(recording){const r=recording;await send(r.kind==='installment'?'plans/'+r.id+'/pay/'+r.number+'?day='+v.day:'schedules/'+r.id+'/record/'+r.day+'?day='+v.day,'POST')}
        else await send('schedules','POST',{title:v.title,cents:Math.round(Number(v.amount)*100),kind:form.dataset.kind,cadence:v.cadence,start_day:v.start_day})
        dialog.close()
      }catch(e){error.textContent=e.message}finally{commit.disabled=false}
    }
    function rows(parent,items){
      for(const r of items){
        const line=elem('div',undefined,'agenda-row '+r.kind),info=elem('div'),amount=elem('strong',(r.kind==='payday'?'+':'−')+usd(r.cents))
        info.append(elem('b',r.title),elem('small',dateLabel(r.day)+' · '+r.detail+(r.done?' · Recorded':'')))
        line.append(info,amount)
        if(!r.done)line.append(button(r.kind==='payday'?'Record income':'Record payment',()=>open('',r)))
        parent.append(line)
      }
    }
    if(page==='Overview'){
      const upcoming=events(data,today,plus(today,29)).filter(r=>!r.done && r.kind!=='payday')
      const card=elem('section',undefined,'panel')
      card.append(elem('h2','Upcoming payments'),elem('p',usd(upcoming.reduce((sum,r)=>sum+r.cents,0))+' scheduled over the next 30 days'))
      rows(card,upcoming.slice(0,5))
      if(upcoming.length>5)card.append(elem('small','Open Calendar to see all scheduled payments.'))
      root.append(card)
      return
    }
    const tools=elem('div',undefined,'planner-toolbar')
    tools.append(button('+ Bill',()=>open('bill')),button('+ Payday',()=>open('payday'),'primary'))
    root.append(tools,status)
    if(page==='Calendar'){
      const first=month+'-01',date=new Date(stamp(first)),end=iso(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0))
      const items=events(data,first,end),grid=elem('div',undefined,'month-grid'),agenda=elem('section',undefined,'panel')
      for(const w of ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])grid.append(elem('b',w,'weekday'))
      for(let i=0;i<date.getUTCDay();i++)grid.append(elem('span'))
      function select(day){
        agenda.replaceChildren(elem('h2',dateLabel(day)))
        const daily=items.filter(r=>r.day===day)
        if(daily.length)rows(agenda,daily);else agenda.append(elem('p','Nothing scheduled.'))
        for(const cell of grid.querySelectorAll('button'))cell.setAttribute('aria-pressed',String(cell.dataset.day===day))
      }
      for(let d=first;d<=end;d=plus(d,1)){
        const day=d,cell=button(String(Number(day.slice(-2))),()=>select(day),'day-cell')
        cell.dataset.day=day;const daily=items.filter(r=>r.day===day);cell.setAttribute('aria-label',dateLabel(day)+', '+daily.length+' scheduled')
        for(const r of daily.slice(0,2))cell.append(elem('small',r.title,'event-tag '+r.kind))
        if(daily.length>2)cell.append(elem('small','+'+(daily.length-2)))
        grid.append(cell)
      }
      root.append(grid,agenda);select(today.startsWith(month)?today:(items[0]?.day||first))
    }else{
      const next=events(data,today,plus(today,366)).find(r=>r.kind==='payday'&&!r.done)
      const end=next?.day||plus(today,13),items=events(data,today,end)
      const due=items.filter(r=>!r.done&&r.kind!=='payday'&&(!next||r.day<end))
      const hero=elem('section',undefined,'summary'),left=elem('div'),right=elem('div')
      left.append(elem('small',next?'Due before next payday':'Due in the next 14 days'),elem('strong',usd(due.reduce((s,r)=>s+r.cents,0))),elem('span',due.length+' scheduled payments'))
      right.append(elem('small','Next paycheck'),elem('h2',next?usd(next.cents):'Unscheduled'),elem('span',next?dateLabel(next.day):'Add your payday above'))
      hero.append(left,right);root.append(hero)
      const agenda=elem('section',undefined,'panel');agenda.append(elem('h2','Payment timeline'))
      if(items.length)rows(agenda,items);else agenda.append(elem('p','Add your next bill or payday to start your timeline.'))
      root.append(agenda)
    }
    if(data.schedules.length){
      const manage=elem('details',undefined,'panel');manage.append(elem('summary','Manage scheduled bills and paydays'))
      for(const s of data.schedules){
        const line=elem('div',undefined,'agenda-row');line.append(elem('b',s.title),elem('small',s.cadence),button('Remove',async()=>{
          if(!confirm('Remove this schedule? Recorded transactions will stay in the ledger.'))return
          try{await send('schedules/'+s.id,'DELETE')}catch(e){status.textContent=e.message}
        }));manage.append(line)
      }
      root.append(manage)
    }
  }
  theme()
  return {show,appearance,events}
})()
