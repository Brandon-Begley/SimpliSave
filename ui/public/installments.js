function showInstallments(root, plans, payments, today, submit) {
  const money = cents => (cents / 100).toLocaleString('en-US', {style:'currency',currency:'USD'})
  const node = (tag, text, cls) => {
    const n = document.createElement(tag)
    if (text !== undefined) n.textContent = text
    if (cls) n.className = cls
    return n
  }
  const formatDate = day => new Date(day+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'})
  const schedule = plans.flatMap(plan => Array.from({length:plan.installments},(_,index)=>{
    const date = new Date(plan.first_due+'T00:00:00Z')
    date.setUTCDate(date.getUTCDate()+index*plan.interval_days)
    return {plan,number:index+1,due:date.toISOString().slice(0,10),
      cents:Math.floor(plan.cents/plan.installments)+Number(index<plan.cents%plan.installments),
      paid:payments.some(p=>p.plan_id===plan.id && p.number===index+1)}
  })).sort((a,b)=>a.due.localeCompare(b.due))
  const unpaid = schedule.filter(row=>!row.paid)
  root.replaceChildren()
  const top = node('div',undefined,'sectionhead')
  const add = node('button','+ Add plan','primary')
  top.append(node('h2','Installment plans'),add)
  root.append(top)
  const summary=node('div',undefined,'plan-totals')
  for(const [label,value] of [['Still owed',money(unpaid.reduce((sum,r)=>sum+r.cents,0))],['Next payment',unpaid.length?money(unpaid[0].cents):'—'],['Due date',unpaid.length?formatDate(unpaid[0].due):'—']]){
    const item=node('div');item.append(node('small',label),node('strong',value));summary.append(item)
  }
  root.append(summary)
  const dialog=node('dialog'), form=node('form'), heading=node('h2'), fields=node('div'), error=node('p'), actions=node('div',undefined,'sectionhead')
  const cancel=node('button','Cancel','outline'), save=node('button','Save','primary')
  cancel.type='button';cancel.onclick=()=>dialog.close()
  actions.append(cancel,save);error.setAttribute('role','alert');form.append(heading,fields,error,actions);dialog.append(form);root.append(dialog)
  function field(title,name,type,value,min,max,step){
    const label=node('label',title),input=node('input')
    input.name=name;input.type=type;input.value=value;input.required=true
    if(min!==undefined)input.min=min
    if(max!==undefined)input.max=max
    if(step)input.step=step
    if(type==='text')input.maxLength=100
    label.append(input);fields.append(label)
  }
  let paying=null
  function open(row){
    paying=row;fields.replaceChildren();error.textContent=''
    heading.textContent=row?'Record payment':'Add installment plan'
    if(row){fields.append(node('p',row.plan.purchase+' · '+money(row.cents)+' · Payment '+row.number+' of '+row.plan.installments));field('Date paid','day','date',today)}
    else{
      field('Purchase','purchase','text','');field('Provider','provider','text','');field('Category','category','text','Shopping')
      field('Purchase total (USD)','amount','number','',0.02,999999999.99,'0.01')
      field('First payment due','first_due','date',today)
      field('Number of payments','installments','number',4,2,60)
      field('Days between payments','interval_days','number',14,1,365)
    }
    dialog.showModal()
  }
  add.onclick=()=>open(null)
  form.onsubmit=async event=>{
    event.preventDefault()
    const values=Object.fromEntries(new FormData(form))
    const body={purchase:values.purchase,provider:values.provider,category:values.category,first_due:values.first_due,
      cents:Math.round(Number(values.amount)*100),installments:Number(values.installments),interval_days:Number(values.interval_days)}
    if(!paying && body.cents<body.installments){error.textContent='Each payment must be at least one cent.';return}
    save.disabled=true
    try{
      if(paying)await submit('plans/'+paying.plan.id+'/pay/'+paying.number+'?day='+values.day)
      else await submit('plans',body)
      dialog.close()
    }catch(e){error.textContent=e.message}finally{save.disabled=false}
  }
  if(!plans.length)root.append(node('p','Add a pay-in-4 purchase to see its payment dates and remaining balance.'))
  for(const plan of plans){
    const list=schedule.filter(row=>row.plan.id===plan.id)
    const detail=node('details',undefined,'plan-card');detail.open=plans.length===1 || unpaid[0]?.plan.id===plan.id
    const caption=node('summary'), title=node('span'),balance=node('b',money(list.reduce((n,r)=>n+(r.paid?0:r.cents),0))+' left')
    title.append(node('b',plan.purchase),node('small',plan.provider+' · '+list.filter(r=>r.paid).length+' of '+list.length+' paid'))
    caption.append(title,balance);detail.append(caption)
    for(const row of list){
      const line=node('div',undefined,'plan-row'), desc=node('span')
      desc.append(node('b',formatDate(row.due)),node('small','Payment '+row.number+(row.paid?' · Paid':row.due<today?' · Overdue':row.due===today?' · Due today':'')))
      line.append(desc,node('strong',money(row.cents)))
      if(!row.paid){const button=node('button','Record payment','outline');button.onclick=()=>open(row);line.append(button)}
      detail.append(line)
    }
    root.append(detail)
  }
}
