/* Shared ledger attribution is independent of the authenticated editor. */
const Household=(()=>{
  const {el,button,money,panel}=Ledger

  function owner(d,entry){
    const chosen=d.planning.settings.assigned[entry.id]
    if(chosen&&d.members.some(m=>m.login===chosen))return chosen
    if(entry.kind==='expense')return 'shared'
    return d.members.some(m=>m.login===entry.created_by)?entry.created_by:d.actor
  }

  function split(d,month,today){
    const people=d.members.map(m=>({...m,income:0,personal:0,share:0}))
    const byLogin=new Map(people.map(p=>[p.login,p]))
    const entries=d.entries.filter(e=>e.day.startsWith(month)&&e.day<=today)
    let shared=0,income=0,personal=0
    for(const e of entries){
      const person=byLogin.get(owner(d,e))
      if(e.kind==='income'){
        person.income+=e.cents
        income+=e.cents
      }else if(person){
        person.personal+=e.cents
        personal+=e.cents
      }else shared+=e.cents
    }
    const mode=d.planning.settings.split_modes?.[month]||'income'
    const proportional=mode==='income'&&income>0
    const divisor=BigInt(proportional?income:people.length)
    // Work in integer cents and assign leftover pennies by largest remainder.
    const fractions=people.map(person=>{
      const weight=proportional?person.income:1
      const product=BigInt(shared)*BigInt(weight)
      person.fraction=weight/Number(divisor)
      person.share=Number(product/divisor)
      return {person,remainder:product%divisor}
    })
    const pennies=shared-people.reduce((sum,p)=>sum+p.share,0)
    fractions.sort((a,b)=>Number(b.remainder-a.remainder)||a.person.login.localeCompare(b.person.login))
    for(const item of fractions.slice(0,pennies))item.person.share++
    for(const p of people)p.remaining=p.income-p.personal-p.share
    return {people,entries,shared,personal,income,mode,remaining:income-shared-personal}
  }

  function memberName(d,m){
    return m.name+(m.login===d.actor?' (you)':'')
  }
  function ratio(n){return (n*100).toLocaleString('en-US',{maximumFractionDigits:1})+'%'}
  function summary(d,go){
    const result=split(d,d.trends.month,d.trends.today)
    const box=panel('Household income',button(result.people.length===1?'Add partner →':'View split →',()=>go('Household')))
    box.classList.add('couple-summary')
    const cols=el('div',null,'couple-grid')
    for(const p of result.people){
      const block=el('div')
      block.append(el('small',memberName(d,p)),el('strong',money(p.income)),el('small',money(p.share)+' toward shared expenses'))
      cols.append(block)
    }
    box.append(cols)
    return box
  }
  function row(label,value){
    const wrap=el('div',null,'split-line')
    wrap.append(el('span',label),el('b',value))
    return wrap
  }
  function choice(options,current,label,onChange){
    const select=el('select')
    select.setAttribute('aria-label',label)
    for(const [value,name] of options)select.add(new Option(name,value))
    select.value=current
    select.onchange=()=>onChange(select.value)
    return select
  }
  function show(root,d,month,today,save,send,go){
    const result=split(d,month,today)
    const {people,entries,mode,income,shared,personal,remaining}=result
    const settings=d.planning.settings
    const members=people.map(m=>[m.login,memberName(d,m)])
    const modeControl=choice([['income','Split by income'],['equal','Split equally']],mode,
      'How to divide shared expenses',value=>save({split_modes:{...settings.split_modes,[month]:value}}))
    const overview=panel('Monthly contributions',modeControl)
    overview.append(el('small','Recorded income and expenses for '+month+(month===today.slice(0,7)?' through '+today:'')+'. Future entries are excluded.'))
    const totals=el('div',null,'split-totals')
    for(const [label,value] of [['Combined income',income],['Shared expenses',shared],['Personal expenses',personal],['Household remainder',remaining]]){
      const cell=el('div')
      cell.append(el('small',label),el('b',money(value),value<0?'over':''))
      totals.append(cell)
    }
    overview.append(totals)
    if(mode==='income'&&!income)overview.append(el('p','With no income recorded, shared expenses are divided equally until a paycheck is added.'))
    if(mode==='income'&&income&&people.some(p=>!p.income))
      overview.append(el('p','Only members with recorded income contribute to this split. Add missing paychecks or choose an equal split.'))
    const cards=el('div',null,'couple-grid')
    for(const p of people){
      const card=el('section',null,'person-card')
      card.append(el('h2',memberName(d,p)),el('small','Income this month'),el('strong',money(p.income)))
      const rail=el('div',null,'share-rail'),fill=el('i')
      fill.style.width=100*p.fraction+'%';rail.append(fill)
      const net=row(p.remaining<0?'Shortfall':'Remaining',money(p.remaining))
      net.classList.add(p.remaining<0?'over':'income')
      card.append(rail,row('Contribution · '+ratio(p.fraction),money(p.share)),row('Personal expenses',money(p.personal)),net)
      cards.append(card)
    }
    overview.append(cards,el('p','Each share comes out of that person’s income. Personal expenses stay with their owner. This breakdown does not transfer money or create extra expenses.'))
    root.append(overview)
    const access=panel('Household members')
    if(people.length===1)root.prepend(access)
    else root.append(access)
    access.append(el('p',d.banks.demo?
      'Preview only. Switch sample profiles to try the same budget as another member. Use the hosted app to grant real access.':
      'Each person signs into Tailscale on their own device. Add your partner’s exact Tailscale login, then give them this app’s HTTPS address. Both members can edit the budget and manage members. Each bank feed stays private.'))
    for(const p of people){
      const item=el('div',null,'member')
      item.append(el('b',memberName(d,p)),el('small',p.login));access.append(item)
    }
    if(!d.banks.demo){
      const url=el('input');url.readOnly=true;url.value=location.origin+'/'
      url.setAttribute('aria-label','Household app link')
      url.onclick=()=>url.select()
      access.append(el('small','Household app link'),url)
    }
    const form=el('form',null,'finance-fields')
    const label=el('label','Display name'),name=el('input')
    name.required=true;name.maxLength=100;name.placeholder='Partner’s name'
    label.append(name);form.append(label)
    const login=el('input')
    if(!d.banks.demo){
      const id=el('label','Tailscale login')
      login.required=true;login.maxLength=100;login.placeholder='partner@example.com'
      login.autocapitalize='none';login.spellcheck=false
      id.append(login);form.append(id)
    }
    const add=el('button',d.banks.demo?'Add sample profile':'Add household member','primary')
    add.type='submit'
    const note=el('p');note.setAttribute('role','status')
    form.append(add)
    form.onsubmit=async e=>{
      e.preventDefault()
      const id=d.banks.demo?'sample-'+crypto.randomUUID().slice(0,8)+'@example.com':login.value.trim().toLowerCase()
      if(!name.value.trim()||!id){note.textContent='Fill out all fields.';return}
      if(people.some(p=>p.login===id)){note.textContent='This login is already in your household. Rename it in Settings.';return}
      if(!d.banks.demo&&!confirm('Give '+id+' access to view and edit the shared household budget?'))return
      await send('members','POST',{login:id,name:name.value.trim()})
    }
    access.append(form,note)
    const allocation=panel('Income & expense assignments',button('View ledger →',()=>go('Transactions')))
    allocation.append(el('p','Income starts with the person who recorded it. Expenses default to Shared. Assignments leave the original author in the activity log.'))
    const schedules=d.schedules.filter(s=>s.kind==='payday')
    if(schedules.length){
      allocation.append(el('b','Future paycheck owners'))
      for(const s of schedules){
        const current=settings.payday_owners?.[s.id]||s.created_by
        const line=el('div',null,'agenda-row')
        line.append(el('b',s.title),choice(members,members.some(([id])=>id===current)?current:d.actor,
          'Paycheck owner for '+s.title,id=>save({payday_owners:{...settings.payday_owners,[s.id]:id}})))
        allocation.append(line)
      }
      allocation.append(el('p','Applies when either of you records a scheduled paycheck. Already recorded income is listed below.'))
    }
    for(const kind of ['income','expense']){
      const list=entries.filter(e=>e.kind===kind)
      const details=el('details')
      details.open=kind==='income'
      details.append(el('summary',(kind==='income'?'Income':'Expenses')+' ('+list.length+')'))
      if(!list.length)details.append(el('p','No recorded '+kind+' entries this month.'))
      for(const e of list){
        const line=el('div',null,'agenda-row'),desc=el('div')
        desc.append(el('b',e.description),el('small',e.day+' · '+money(e.cents)))
        const options=kind==='income'?members:[['shared','Shared'],...members]
        line.append(desc,choice(options,owner(d,e),'Assign '+e.description,id=>save({assigned:{...settings.assigned,[e.id]:id}})))
        details.append(line)
      }
      allocation.append(details)
    }
    root.append(allocation)
  }
  return {split,owner,summary,show}
})()
