import {useEffect, useState, useRef, type FormEvent} from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'
import './dashboard.css'

type Entry = {id:string, revision:number, day:string, kind:'income'|'expense', category:string, description:string, cents:number, created_by:string, updated_by:string}
type Plan = {id:string,purchase:string,provider:string,category:string,cents:number,first_due:string,installments:number,interval_days:number}
type Payment = {plan_id:string,number:number,entry_id:string}
declare function showInstallments(root:HTMLElement,plans:Plan[],payments:Payment[],today:string,submit:(path:string,body?:unknown)=>Promise<void>):void
type Schedule = {id:string,title:string,kind:'bill'|'payday',cents:number,start_day:string,cadence:string}
type Settlement = {schedule_id:string,day:string,entry_id:string}
declare const HouseholdPlanner: {
  show:(root:HTMLElement,data:Data,page:string,month:string,today:string,send:(path:string,method:string,body?:unknown)=>Promise<void>)=>void
  appearance:(root:HTMLElement)=>void
}
declare const FamilyBudget: Pick<typeof HouseholdPlanner,"show">
type Banks = {count:number,feed:unknown[],items:unknown[]}
declare const Household:{owner:(data:Data,entry:Entry)=>string}
declare const Finance:{
  notify:(data:Data,today:string)=>Promise<void>
  prepare:(data:Data,month:string,today:string)=>Data
  show:(root:HTMLElement,data:Data,page:string,month:string,today:string,send:(path:string,method:string,body:unknown)=>Promise<void>,go:(page:string)=>void)=>void
}
declare const Ledger:{
  nav:(root:HTMLElement,page:string,go:(tab:string)=>void,count:number,alerts:number)=>void
  render:(root:HTMLElement,data:Data,page:string,actions:{go:(tab:string)=>void,edit:(entry:Entry)=>void,budget:()=>void,banks:Banks,category:string,jump:(month:string,category?:string)=>void})=>void
}
declare const BankView:{
  callback:()=>boolean
  show:(root:HTMLElement,banks:Banks,categories:string[],request:typeof api,refresh:()=>void,jump:(month:string)=>void)=>void
}
type Data = {planning:{revision:number},alerts:unknown[],trends:{month:string,today:string,rows:unknown[]},banks:Banks,schedules:Schedule[],settlements:Settlement[],plans:Plan[], payments:Payment[], actor:string, members:{login:string,name:string}[], entries:Entry[], limits:{month:string,category:string,cents:number,updated_by:string}[], history:{id:number,actor:string,action:string,item:string,at:string}[]}
const localDate = new Date()
const today = new Date(localDate.getTime()-localDate.getTimezoneOffset()*60000).toISOString().slice(0,10)
const cents = (s:string) => Math.round(Number(s)*100)
const f = (form:FormData,key:string) => String(form.get(key) ?? '').trim()
async function api(path:string,method='GET',body?:unknown) {
  const response = await fetch('/api/'+path,{method,headers:{'Content-Type':'application/json','X-Budget-Request':'1'},body:body===undefined?undefined:JSON.stringify(body)})
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result.detail==='string'?result.detail:'Check the values and try again.')
  return result
}
function App(){
  const [month,setMonth] = useState(today.slice(0,7))
  const [page,setPage] = useState(BankView.callback()?'Banks':location.hash==='#alerts'?'Alerts':'Overview')
  const [data,setData] = useState<Data|null>(null)
  const [form,setForm] = useState<'entry'|'limit'|null>(null)
  const [kind,setKind]=useState<Entry['kind']>('expense')
  const [editing,setEditing] = useState<Entry|null>(null)
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const [refresh,setRefresh] = useState(0)
  const includeFeed=page==='Banks'
  useEffect(()=>{
    let active=true
    setData(null)
    api('state?month='+month+(includeFeed?'&include_feed=true':'')).then(value=>{if(active)setData(Finance.prepare(value,month,today))}).catch(e=>{if(active)setMessage(e.message)})
    return ()=>{active=false}
  },[month,refresh,includeFeed])
  async function mutate(action:()=>Promise<unknown>,success:string){
    if(busy)return
    setBusy(true);setMessage('')
    try{const result=await action() as {added?:number}; setMessage(result?.added===undefined?success:'Imported '+result.added+' new records.');setForm(null);setRefresh(n=>n+1)}
    catch(e){setMessage(e instanceof Error?e.message:'Request failed.')}
    finally{setBusy(false)}
  }
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const values=new FormData(e.currentTarget)
    if(form==='limit'){
      void mutate(()=>api('limits','POST',{month,category:f(values,'category'),cents:cents(f(values,'amount'))}),'Budget saved.')
    }else{
      const body={allocation:f(values,'allocation'),planning_revision:data?.planning.revision,day:f(values,'day'),kind:f(values,'kind'),category:f(values,'category'),description:f(values,'description'),cents:cents(f(values,'amount'))}
      void mutate(()=>editing?api('entries/'+editing.id+'?revision='+editing.revision,'PUT',body):api('entries','POST',body),'Transaction saved.')
    }
  }
  const finance=useRef<HTMLDivElement>(null)
  const family=useRef<HTMLDivElement>(null)
  const planner=useRef<HTMLDivElement>(null)
  const appearance=useRef<HTMLElement>(null)
  useEffect(()=>{
    if(data)void Finance.notify(data,today)
    if(data && finance.current)Finance.show(finance.current,data,page,month,today,async(path,method,body)=>{
      await api(path,method,body)
      if(path==='members')setMessage('Member added. Share the household app link below so they can open it on their own device.')
      setRefresh(n=>n+1)
    },tab=>{if(page==='Alerts')setMonth(today.slice(0,7));go(tab)})
    if(data && family.current)FamilyBudget.show(family.current,data,page,month,today,async(path,method,body)=>{
      await api(path,method,body)
      setRefresh(n=>n+1)
    })
    if(data && planner.current)HouseholdPlanner.show(planner.current,data,page,month,today,async(path,method,body)=>{
      await api(path,method,body)
      setRefresh(n=>n+1)
    })
    if(appearance.current)HouseholdPlanner.appearance(appearance.current)
  },[data,page,month])
  const planPanel=useRef<HTMLElement>(null)
  useEffect(()=>{
    if(data && planPanel.current)showInstallments(planPanel.current,data.plans,data.payments,today,async(path,body)=>{
      await api(path,'POST',body)
      setRefresh(n=>n+1)
    })
  },[data,page])
  const name=(login:string)=>data?.members.find(m=>m.login===login)?.name||login
  const entries=data?.entries||[]
  const categories=[...new Set([...(data?.limits.map(l=>l.category)||[]),...entries.filter(e=>e.kind==='expense').map(e=>e.category)])].sort()
  const openEntry=(entry:Entry|null)=>{setKind(entry?.kind||'expense');setEditing(entry);setForm('entry');setMessage('')}
  const dashboard=useRef<HTMLDivElement>(null)
  const navigation=useRef<HTMLElement>(null)
  const drillCategory=useRef('')
  function go(tab:string,category=''){
    drillCategory.current=category
    setPage(tab);setForm(null);setMessage('')
    if(tab==='Banks'&&page==='Banks')setRefresh(n=>n+1)
    window.scrollTo(0,0)
  }
  useEffect(()=>{
    if(navigation.current)Ledger.nav(navigation.current,page,go,data?.banks.count||0,data?.alerts.length||0)
    if(!data||!dashboard.current)return
    const jump=(m:string,category='')=>{setMonth(m);go('Transactions',category)}
    if(page==='Banks'){
      BankView.show(dashboard.current,data.banks,categories,api,()=>setRefresh(n=>n+1),jump)
    }else if(page==='Overview'||page==='Transactions'){
      Ledger.render(dashboard.current,data,page,{go,edit:openEntry,budget:()=>setForm('limit'),banks:data.banks,jump,category:drillCategory.current})
    }
  },[page,data])
  return <><header><div className="wrap"><div className="brand"><img src="/simplisave.svg" alt=""/><span>Simpli<span>Save</span></span></div><nav aria-label="Main navigation" ref={navigation}/><button className="identity" onClick={()=>go('Household')} title={data?.actor}>{data?name(data.actor):'Household'}</button></div></header>
    <main className="wrap">
    <section className="heading"><h1>{page==='Payday'?'Payday timeline':page==='Calendar'?'Payment calendar':page}</h1>
    {['Overview','Transactions','Calendar','Baby','Insights','Household'].includes(page)&&<input aria-label="Budget month" type="month" value={month} onChange={e=>{if(e.target.value){drillCategory.current='';setMonth(e.target.value);setForm(null)}}}/>}
    {['Overview','Transactions'].includes(page)&&<button className="outline plaid-shortcut" onClick={()=>go('Banks')}>{data?.banks.items.length?'Manage Plaid':'Set up Plaid'}</button>}
    {['Overview','Transactions','Household'].includes(page)&&<button className="primary" disabled={!data} onClick={()=>openEntry(null)}>+ Add entry</button>}</section>
    {message&&<div role="status" className="notice">{message} <button onClick={()=>setRefresh(n=>n+1)}>Refresh</button></div>}
    {!data?<p aria-live="polite">{message?'Waiting for budget data.':'Loading household budget…'}</p>:<>
    {['Payday','Baby','Goals'].includes(page)&&<div ref={family}/>}
    {['Wealth','Insights','Payday','Alerts','Goals','Household'].includes(page)&&<div ref={finance}/>}
    {(page==='Payday'||page==='Calendar')&&<div ref={planner}/>}
    {['Overview','Transactions','Banks'].includes(page)&&<div ref={dashboard}/>}
    {page==='Overview'&&<><div ref={planner}/><section className="panel installment-panel" ref={planPanel}/></>}
    {page==='Settings'&&<><section className="panel"><div className="sectionhead"><h2>Bank connections</h2><button className="outline" onClick={()=>go('Banks')}>Manage Plaid</button></div></section><section className="panel" ref={appearance}/><section className="panel"><h2>Household members</h2>{data.members.map(m=><div className="member" key={m.login}><b>{m.name}</b><small>{m.login}</small></div>)}<form onSubmit={e=>{e.preventDefault();const v=new FormData(e.currentTarget);void mutate(()=>api('members','POST',{login:f(v,'login'),name:f(v,'name')}),'Member saved.')}}><label>Tailscale login<input required maxLength={100} name="login"/></label><label>Display name<input required maxLength={100} name="name"/></label><button disabled={busy} className="primary">Add or rename member</button></form></section>
    <section className="panel"><h2>Budget files</h2><p>Export all months. Import adds missing entries, installment plans, scheduled bills, paydays, payments, and category budgets, keeping existing records.</p><a className="outline" href="/api/export" download>Export JSON</a><label className="mt-4">Import JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file&&confirm('Merge this file into the household budget?'))void mutate(async()=>api('import','POST',JSON.parse(await file.text() )),'Imported.')}}/></label></section>
    <section className="panel"><h2>Recent activity</h2>{!data.history.length&&<p>No changes recorded yet.</p>}{data.history.map(h=><div className="member" key={h.id}><b>{h.action} · {h.item}</b><small>{name(h.actor)} · {h.at} UTC</small></div>)}</section></>}
    {form&&<dialog open ref={el=>{if(el&&!el.matches(':modal')){el.close();el.showModal()}}} onCancel={e=>{e.preventDefault();if(!busy)setForm(null)}}><form onSubmit={submit}><div className="sectionhead"><h2>{form==='limit'?'Set category budget':editing?'Edit transaction':'Add transaction'}</h2><button disabled={busy} type="button" aria-label="Close" onClick={()=>setForm(null)}>✕</button></div>
    {form==='entry'&&<><label>Type<select name="kind" value={kind} onChange={e=>setKind(e.target.value as Entry['kind'])}><option value="expense">Expense</option><option value="income">Income</option></select></label>
    <label>{kind==='income'?'Earned by':'Expense for'}<select key={kind} name="allocation" defaultValue={editing?.kind===kind?Household.owner(data,editing):kind==='income'?data.actor:'shared'}>
      {kind==='expense'&&<option value="shared">Shared household</option>}
      {data.members.map(m=><option key={m.login} value={m.login}>{m.name}{m.login===data.actor?' (you)':''}</option>)}
    </select></label><label>Description<input required autoFocus maxLength={100} name="description" defaultValue={editing?.description}/></label><label>Date<input type="date" required name="day" defaultValue={editing?.day||(today.startsWith(month)?today:month+'-01')}/></label></>}
    <label>Category<input required list="categories" maxLength={100} name="category" defaultValue={form==='entry'?editing?.category:''}/><datalist id="categories">{categories.map(c=><option key={c}>{c}</option>)}</datalist></label><label>Amount (USD)<input type="number" inputMode="decimal" required name="amount" min={form==='limit'?0:0.01} max="999999999.99" step="0.01" defaultValue={form==='entry'&&editing?(editing.cents/100).toFixed(2):''}/></label>
    {editing&&form==='entry'&&<><small>Added by {name(editing.created_by)} · Last edited by {name(editing.updated_by)}</small><button type="button" disabled={busy} className="danger" onClick={()=>{if(confirm('Delete this transaction?'))void mutate(()=>api('entries/'+editing.id+'?revision='+editing.revision,'DELETE'),'Transaction deleted.')}}>Delete transaction</button></>}
    {message&&<p role="status">{message}</p>}<button disabled={busy} className="primary">{busy?'Saving…':'Save'}</button></form></dialog>}</>}</main></>
}
createRoot(document.getElementById('root')!).render(<App/>)
if('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error)
