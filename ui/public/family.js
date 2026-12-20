const FamilyBudget = (() => {
  const categories=['Diapers & wipes','Feeding & formula','Childcare','Medical & insurance','Clothing','Gear & nursery','Transportation','Prenatal & postpartum','Books & activities','Other']
  const usd=n=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'})
  const amount=v=>Math.round(Number(v)*100)
  const stamp=d=>Date.parse(d+'T00:00:00Z')
  const after=(d,n)=>new Date(stamp(d)+n*86400000).toISOString().slice(0,10)
  const isBaby=c=>String(c).startsWith('Baby / ')
  function node(tag,text,cls){
    const el=document.createElement(tag)
    if(text!==undefined)el.textContent=text
    if(cls)el.className=cls
    return el
  }
  function button(label,fn,cls='outline'){
    const el=node('button',label,cls);el.type='button';el.onclick=fn;return el
  }
  function dueThrough(data,end){
    let sum=0
    for(const s of data.schedules.filter(s=>s.kind==='bill'&&s.start_day<=end)){
      const days=(stamp(end)-stamp(s.start_day))/86400000
      let count=1
      if(s.cadence==='Weekly'||s.cadence==='Every two weeks')count+=Math.floor(days/(s.cadence==='Weekly'?7:14))
      if(s.cadence==='Monthly'){
        const e=new Date(stamp(end)),a=new Date(stamp(s.start_day))
        const last=new Date(Date.UTC(e.getUTCFullYear(),e.getUTCMonth()+1,0)).getUTCDate()
        count+=(e.getUTCFullYear()-a.getUTCFullYear())*12+e.getUTCMonth()-a.getUTCMonth()-Number(e.getUTCDate()<Math.min(last,a.getUTCDate()))
      }
      const paid=data.settlements.filter(p=>p.schedule_id===s.id&&p.day<=end).length
      sum+=Math.max(0,count-paid)*s.cents
    }
    for(const p of data.plans)for(let i=0;i<p.installments;i++){
      if(after(p.first_due,i*p.interval_days)<=end&&!data.payments.some(x=>x.plan_id===p.id&&x.number===i+1))
        sum+=Math.floor(p.cents/p.installments)+Number(i<p.cents%p.installments)
    }
    return sum
  }
  function show(root,data,page,month,today,send){
    root.replaceChildren()
    const dialog=node('dialog'),form=node('form'),heading=node('h2'),fields=node('div',undefined,'planner-fields'),error=node('p')
    const actions=node('div',undefined,'sectionhead'),save=node('button','Save','primary')
    actions.append(button('Cancel',()=>dialog.close()),save);form.append(heading,fields,error,actions);dialog.append(form);root.append(dialog)
    function field(label,key,type,val,options){
      const l=node('label',label),i=node(options?'select':'input')
      if(options){for(const option of options)i.append(node('option',option))}else i.type=type
      i.name=key;i.required=true;i.value=val??''
      if(type==='text')i.maxLength=100
      if(type==='number'){i.step='0.01';i.min=['reserved','buffer','limit'].includes(key)?0:key==='balance'?-999999999.99:0.01;i.max=999999999.99}
      l.append(i);fields.append(l)
    }
    let submit
    form.onsubmit=async e=>{
      e.preventDefault();save.disabled=true
      try{await submit(Object.fromEntries(new FormData(form)));dialog.close()}catch(e){error.textContent=e.message}finally{save.disabled=false}
    }
    function begin(title,fn){fields.replaceChildren();error.textContent='';heading.textContent=title;submit=fn}
    function cashForm(){
      begin('Update household cash',v=>send('cash','PUT',{balance:amount(v.balance),buffer:amount(v.buffer)}))
      fields.append(node('p','Enter today’s combined spendable account balances, including money reserved for goals.'))
      field('Current cash (USD)','balance','number',data.cash?data.cash.balance/100:'')
      field('Keep for everyday essentials until payday (USD)','buffer','number',(data.cash?.buffer||0)/100)
      dialog.showModal()
    }
    function goalForm(g,baby){
      begin(g?'Edit savings goal':'Create savings goal',v=>send(g?'goals/'+g.id+'?revision='+g.revision:'goals',g?'PUT':'POST',{title:v.title,target:amount(v.target),reserved:amount(v.reserved),baby:v.scope==='Baby'}))
      field('Goal name','title','text',g?.title);field('Target (USD)','target','number',g?g.target/100:'')
      field('Already set aside within household cash (USD)','reserved','number',(g?.reserved||0)/100)
      field('For','scope','select',baby?'Baby':'Household',['Household','Baby'])
      if(g)fields.append(button('Remove goal',async()=>{
        if(!confirm('Remove this goal and release its reserved cash?'))return
        try{await send('goals/'+g.id+'?revision='+g.revision,'DELETE');dialog.close()}catch(e){error.textContent=e.message}
      }))
      dialog.showModal()
    }
    function babyForm(mode){
      begin(mode,v=>{
        const category='Baby / '+v.category,cents=amount(v.amount??v.limit)
        if(mode==='Set category budget')return send('limits','POST',{month,category,cents})
        if(mode==='Add recurring cost')return send('schedules','POST',{title:v.title,kind:'bill',category,cents,start_day:v.day,cadence:v.cadence})
        if(mode==='Add pay-in-4 plan')return send('plans','POST',{purchase:v.title,provider:v.provider,category,cents,first_due:v.day,installments:4,interval_days:14})
        return send('entries','POST',{description:v.title,category,cents,day:v.day,kind:'expense'})
      })
      if(mode!=='Set category budget')field('Description','title','text','')
      field('Baby category','category','select',categories[0],categories)
      if(mode==='Add pay-in-4 plan')field('Provider','provider','text','')
      field(mode==='Add pay-in-4 plan'?'Full purchase price (USD)':'Amount (USD)',mode==='Set category budget'?'limit':'amount','number','')
      if(mode!=='Set category budget')field(mode==='Log expense'?'Date paid':'First due date','day','date',month===today.slice(0,7)?today:month+'-01')
      if(mode==='Add recurring cost')field('Repeats','cadence','select','Monthly',['Weekly','Every two weeks','Monthly'])
      dialog.showModal()
    }
    const panel=title=>{const p=node('section',undefined,'panel');p.append(node('h2',title));root.append(p);return p}
    const line=(p,a,b)=>{const l=node('div',undefined,'agenda-row');l.append(node('b',a),node('span',b));p.append(l)}
    function goals(baby){
      const p=panel(baby?'Baby savings goals':'Savings goals')
      p.append(button('+ Savings goal',()=>goalForm(null,baby)))
      const goals=data.goals.filter(g=>!baby||g.baby)
      if(!goals.length)p.append(node('p','Create a goal and enter how much of your household cash you’ve set aside.'))
      for(const g of goals){
        const row=node('div',undefined,'category');row.append(button(g.title,()=>goalForm(g,Boolean(g.baby))),node('span',' '+usd(g.reserved)+' of '+usd(g.target)))
        const bar=node('progress');bar.max=g.target;bar.value=g.reserved;bar.setAttribute('aria-label',g.title);row.append(bar);p.append(row)
      }
    }
    if(page==='Goals'){goals(false);return}
    if(page==='Payday'){
      const next=HouseholdPlanner.events(data,today,after(today,366)).find(r=>r.kind==='payday'&&!r.done)
      const end=next?.day||after(today,13),due=dueThrough(data,end),reserved=data.goals.reduce((s,g)=>s+g.reserved,0)
      const p=panel('Safe to spend'),cash=data.cash
      if(cash){
        const upcoming=(data.future_expenses||[]).filter(e=>e.day<=end).reduce((n,e)=>n+e.cents,0);const free=cash.balance-due-reserved-cash.buffer-upcoming
        p.append(node('strong',usd(free),'spend-amount'),node('small',' Estimated through '+end+(next?' (payday included)':' (14 days)')))
        line(p,'Household cash',usd(cash.balance));line(p,'Unpaid bills and installments, including overdue', '− '+usd(due));if(upcoming)line(p,'Future-dated ledger expenses','− '+usd(upcoming));line(p,'Reserved for savings goals','− '+usd(reserved));line(p,'Everyday essentials buffer','− '+usd(cash.buffer))
        if(free<0)p.append(node('p','Scheduled needs exceed available cash by '+usd(-free)+'.'))
      }else p.append(node('p','Enter your household cash balance to calculate what is available after scheduled payments, savings, and essentials.'))
      p.append(button(cash?'Update cash & buffer':'Set household cash',cashForm));return
    }
    const purchases=data.entries.filter(e=>e.kind==='expense'&&e.day.startsWith(month)&&isBaby(e.category))
    const limits=data.limits.filter(l=>l.month===month&&isBaby(l.category)),spent=purchases.reduce((s,e)=>s+e.cents,0),limit=limits.reduce((s,l)=>s+l.cents,0)
    const summary=panel('Baby spending this month');summary.append(node('strong',usd(spent),'spend-amount'),node('small',limit?' of '+usd(limit)+' budgeted':' recorded'))
    const controls=node('div',undefined,'appearance-options');for(const mode of ['Log expense','Add recurring cost','Add pay-in-4 plan','Set category budget'])controls.append(button(mode,()=>babyForm(mode),mode==='Log expense'?'primary':'outline'));summary.append(controls)
    const breakdown=panel('By category')
    const cats=[...new Set([...purchases,...limits].map(e=>e.category))].sort()
    for(const c of cats){const l=limits.find(l=>l.category===c);line(breakdown,c.slice(7),usd(purchases.filter(e=>e.category===c).reduce((s,e)=>s+e.cents,0))+(l?' / '+usd(l.cents):''))}
    if(!cats.length)breakdown.append(node('p','Set a budget or log your first baby expense.'))
    const due=panel('Baby bills and installments'),babyData={...data,schedules:data.schedules.filter(s=>isBaby(s.category)),plans:data.plans.filter(p=>isBaby(p.category))}
    const last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10)
    const scheduled=HouseholdPlanner.events(babyData,month+'-01',last)
    if(!scheduled.length)due.append(node('p','No baby payments scheduled this month.'))
    for(const r of scheduled)line(due,r.title,r.day+' · '+usd(r.cents)+(r.done?' · Recorded':' · Due'))
    const ledger=panel('Baby transactions')
    if(!purchases.length)ledger.append(node('p','No baby expenses recorded this month.'))
    for(const e of purchases)line(ledger,e.description,e.day+' · '+usd(e.cents))
    goals(true)
  }
  return {show,dueThrough}
})()
