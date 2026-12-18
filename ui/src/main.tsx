import {useEffect, useState, useRef, type FormEvent} from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'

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
type Data = {schedules:Schedule[],settlements:Settlement[],plans:Plan[], payments:Payment[], actor:string, members:{login:string,name:string}[], entries:Entry[], limits:{month:string,category:string,cents:number,updated_by:string}[], history:{id:number,actor:string,action:string,item:string,at:string}[]}
const localDate = new Date()
const today = new Date(localDate.getTime()-localDate.getTimezoneOffset()*60000).toISOString().slice(0,10)
const money = (n:number) => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100)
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
  const [page,setPage] = useState('Payday')
  const [data,setData] = useState<Data|null>(null)
  const [form,setForm] = useState<'entry'|'limit'|null>(null)
  const [editing,setEditing] = useState<Entry|null>(null)
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const [refresh,setRefresh] = useState(0)
  useEffect(()=>{
    let active=true
    setData(null)
    api('state?month='+month).then(value=>{if(active)setData(value)}).catch(e=>{if(active)setMessage(e.message)})
    return ()=>{active=false}
  },[month,refresh])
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
      const body={day:f(values,'day'),kind:f(values,'kind'),category:f(values,'category'),description:f(values,'description'),cents:cents(f(values,'amount'))}
      void mutate(()=>editing?api('entries/'+editing.id+'?revision='+editing.revision,'PUT',body):api('entries','POST',body),'Transaction saved.')
    }
  }
  const family=useRef<HTMLDivElement>(null)
  const planner=useRef<HTMLDivElement>(null)
  const appearance=useRef<HTMLElement>(null)
  useEffect(()=>{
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
  const total=(kind:string)=>entries.filter(e=>e.kind===kind).reduce((sum,e)=>sum+e.cents,0)
  const budget=data?.limits.reduce((sum,l)=>sum+l.cents,0)||0
  const categories=[...new Set([...(data?.limits.map(l=>l.category)||[]),...entries.filter(e=>e.kind==='expense').map(e=>e.category)])].sort()
  const openEntry=(entry:Entry|null)=>{setEditing(entry);setForm('entry');setMessage('')}
  return <><header><div className="wrap flex items-center justify-between"><div className="brand"><i aria-hidden="true">▥</i> Common Ledger</div><span className="identity">{data?name(data.actor):'Household'}</span></div></header>
    <main className="wrap"><nav aria-label="Main navigation">{['Payday','Calendar','Overview','Baby','Goals','Transactions','Settings'].map(tab=><button aria-current={page===tab?'page':undefined} key={tab} onClick={()=>{setPage(tab);setForm(null);setMessage('')}}>{tab}</button>)}</nav>
    <section className="heading"><h1>{page==='Overview'?'Balances & plans':page==='Payday'?'Payday timeline':page==='Calendar'?'Payment calendar':page}</h1>{page!=='Settings'&&page!=='Payday'&&page!=='Goals'&&<input aria-label="Budget month" type="month" value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setForm(null)}}}/>}</section>
    {message&&<div role="status" className="notice">{message} <button onClick={()=>setRefresh(n=>n+1)}>Refresh</button></div>}
    {!data?<p aria-live="polite">{message?'Waiting for budget data.':'Loading household budget…'}</p>:<>
    {['Payday','Baby','Goals'].includes(page)&&<div ref={family}/>}
    {(page==='Payday'||page==='Calendar')&&<div ref={planner}/>}
    {page==='Overview'&&<section className="panel installment-panel" ref={planPanel}/>}
    {page==='Overview'&&<><section className="summary"><div><small>Monthly budget remaining</small><strong>{money(budget-total('expense'))}</strong><span>of {money(budget)} planned</span></div><dl><dt>Income</dt><dd>{money(total('income'))}</dd><dt>Expenses</dt><dd>{money(total('expense'))}</dd></dl></section><div ref={planner}/>
    <section className="panel"><div className="sectionhead"><h2>Category budgets</h2><button className="outline" onClick={()=>setForm('limit')}>Set budget</button></div>
    {!categories.length&&<p>Set a monthly amount for your first spending category.</p>}
    {categories.map(cat=>{const limit=data.limits.find(l=>l.category===cat);const spent=entries.filter(e=>e.kind==='expense'&&e.category===cat).reduce((s,e)=>s+e.cents,0);return <div key={cat} className="category"><div><b>{cat}</b><span>{money(spent)} / {limit?money(limit.cents):'Unbudgeted'}</span></div><progress aria-label={cat+' budget used'} max={limit?.cents||1} value={spent}/></div>})}</section></>}
    {(page==='Transactions'||page==='Overview')&&<section className="panel"><div className="sectionhead"><h2>{page==='Overview'?'Recent transactions':'Monthly transactions'}</h2><button className="primary" onClick={()=>openEntry(null)}>+ Add entry</button></div>
    {!entries.length&&<p>No transactions for this month.</p>}
    {(page==='Overview'?entries.slice(0,5):entries).map(e=><button className="transaction" key={e.id} onClick={()=>openEntry(e)}><span><b>{e.description}</b><small>{e.day} · {e.category}</small></span><strong className={e.kind}>{e.kind==='income'?'+':'−'}{money(e.cents)}</strong></button>)}</section>}
    {page==='Settings'&&<><section className="panel" ref={appearance}/><section className="panel"><h2>Household members</h2>{data.members.map(m=><div className="member" key={m.login}><b>{m.name}</b><small>{m.login}</small></div>)}<form onSubmit={e=>{e.preventDefault();const v=new FormData(e.currentTarget);void mutate(()=>api('members','POST',{login:f(v,'login'),name:f(v,'name')}),'Member saved.')}}><label>Tailscale login<input required maxLength={100} name="login"/></label><label>Display name<input required maxLength={100} name="name"/></label><button disabled={busy} className="primary">Add or rename member</button></form></section>
    <section className="panel"><h2>Budget files</h2><p>Export all months. Import adds missing entries, installment plans, scheduled bills, paydays, payments, and category budgets, keeping existing records.</p><a className="outline" href="/api/export" download>Export JSON</a><label className="mt-4">Import JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file&&confirm('Merge this file into the household budget?'))void mutate(async()=>api('import','POST',JSON.parse(await file.text() )),'Imported.')}}/></label></section>
    <section className="panel"><h2>Recent activity</h2>{!data.history.length&&<p>No changes recorded yet.</p>}{data.history.map(h=><div className="member" key={h.id}><b>{h.action} · {h.item}</b><small>{name(h.actor)} · {h.at} UTC</small></div>)}</section></>}
    {form&&<dialog open ref={el=>{if(el&&!el.matches(':modal')){el.close();el.showModal()}}} onCancel={e=>{e.preventDefault();if(!busy)setForm(null)}}><form onSubmit={submit}><div className="sectionhead"><h2>{form==='limit'?'Set category budget':editing?'Edit transaction':'Add transaction'}</h2><button disabled={busy} type="button" aria-label="Close" onClick={()=>setForm(null)}>✕</button></div>
    {form==='entry'&&<><label>Type<select name="kind" defaultValue={editing?.kind||'expense'}><option value="expense">Expense</option><option value="income">Income</option></select></label><label>Description<input required autoFocus maxLength={100} name="description" defaultValue={editing?.description}/></label><label>Date<input type="date" required name="day" defaultValue={editing?.day||(today.startsWith(month)?today:month+'-01')}/></label></>}
    <label>Category<input required list="categories" maxLength={100} name="category" defaultValue={form==='entry'?editing?.category:''}/><datalist id="categories">{categories.map(c=><option key={c}>{c}</option>)}</datalist></label><label>Amount (USD)<input type="number" inputMode="decimal" required name="amount" min={form==='limit'?0:0.01} max="999999999.99" step="0.01" defaultValue={form==='entry'&&editing?(editing.cents/100).toFixed(2):''}/></label>
    {editing&&form==='entry'&&<><small>Added by {name(editing.created_by)} · Last edited by {name(editing.updated_by)}</small><button type="button" disabled={busy} className="danger" onClick={()=>{if(confirm('Delete this transaction?'))void mutate(()=>api('entries/'+editing.id+'?revision='+editing.revision,'DELETE'),'Transaction deleted.')}}>Delete transaction</button></>}
    {message&&<p role="status">{message}</p>}<button disabled={busy} className="primary">{busy?'Saving…':'Save'}</button></form></dialog>}</>}</main></>
}
createRoot(document.getElementById('root')!).render(<App/>)
if('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error)
