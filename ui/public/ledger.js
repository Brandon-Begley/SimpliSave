/* Shared by the household app and the offline preview. */
const Ledger = (() => {
  const money = n => (n / 100).toLocaleString('en-US',{style:'currency',currency:'USD'})
  const date = d => new Date(d+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'})
  const colors = ['#a998ff','#5cdabd','#ffad70','#f48bb6','#7dc4ff','#f5d377']
  const paths = {
    Overview:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    Transactions:'M3 7h17l-4-4M21 17H4l4 4',
    Banks:'M2 9l10-6 10 6zM5 12v6m5-6v6m4-6v6m5-6v6M2 21h20',
    Payday:'M3 6l14-3v3M4 6h16v14H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2M21 11h-6v4h6z',
    Calendar:'M3 5h18v16H3zM7 3v5m10-5v5M3 10h18M8 15h2m4 0h2',
    Goals:'M20 10a9 9 0 1 1-6-6M16 12a4 4 0 1 1-4-4m0 4 9-9m-4 0v4h4',
    Baby:'M12 20S2 14 2 8.5A5.5 5.5 0 0 1 12 5a5.5 5.5 0 0 1 10 3.5C22 14 12 20 12 20Z',
    Household:'M4 20v-2a5 5 0 0 1 10 0v2M9 10a3.5 3.5 0 1 1 0-7 3.5 3.5 0 1 1 0 7m6-7a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 5 5v2',
    Insights:'M3 20h18M5 16v-5m7 5V4m7 12V8',
    Wealth:'M3 17l6-7 5 4 7-10M14 4h7v7',
    Alerts:'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 3 4 0',
    Settings:'M4 7h5m5 0h6M4 17h9m5 0h2M9 4h5v6H9zM13 14h5v6h-5z',
    cart:'M2 4h3l3 12h10l3-9H6m4 13h.1m7 0h.1',
    house:'M2 11 12 3l10 8m-17-2v12h14V9m-9 12v-7h4v7',
    bolt:'M14 2 4 14h7l-1 8 10-13h-7z',
    food:'M5 3v7m3-7v18M2 3v6q3 3 6 0m10-6q-6 5-4 11h4m0-11v18',
    down:'M18 6 6 18M6 7v11h11', up:'M6 18 18 6M7 6h11v11',
    bag:'M5 8h14l2 13H3zM9 10V6a3 3 0 0 1 6 0v4'
  }
  function icon(name) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    const path=document.createElementNS(svg.namespaceURI,'path')
    path.setAttribute('d',paths[name])
    svg.append(path)
    return svg
  }
  function el(tag, text, cls) {
    const n=document.createElement(tag)
    if(text!=null)n.textContent=text
    if(cls)n.className=cls
    return n
  }
  function button(label,fn,cls='text-btn') {
    const b=el('button',label,cls)
    b.type='button'; b.onclick=fn
    return b
  }
  function nav(root,page,go,count,alerts=0) {
    root.replaceChildren()
    for(const tab of ['Overview','Household','Transactions','Banks','Insights','Payday','Wealth','Goals','Calendar','Baby','Alerts','Settings']){
      const b=button(tab,()=>go(tab),'tab')
      b.prepend(icon(tab))
      if(tab===page)b.setAttribute('aria-current','page')
      if(tab==='Banks' && count)b.append(el('span',count,'badge'))
      if(tab==='Alerts'&&alerts)b.append(el('span',alerts,'badge'))
      root.append(b)
    }
    const current=root.querySelector('[aria-current]')
    if(current && root.scrollWidth>root.clientWidth)root.scrollLeft=current.offsetLeft-20
  }
  function panel(title,action){
    const box=el('section',null,'panel'),head=el('div',null,'sectionhead')
    head.append(el('h2',title))
    if(action)head.append(action)
    box.append(head)
    return box
  }
  function transaction(e,edit) {
    const b=button('',()=>edit(e),'transaction')
    const s=el('span'), tile=el('i'), income=e.kind==='income'
    const code=income?'down':/grocer/i.test(e.category)?'cart':/housing|rent/i.test(e.category)?'house':
      /utilit/i.test(e.category)?'bolt':/baby/i.test(e.category)?'Baby':/dining|food/i.test(e.category)?'food':'bag'
    tile.className='tile '+code
    tile.append(icon(code))
    s.append(el('b',e.description),el('small',e.category+' · '+date(e.day)+(e.bank?' · Bank':'')))
    b.append(tile,s,el('strong',(income?'+':'−')+money(e.cents),e.kind))
    return b
  }
  function monthlyTrends({month,today,rows},jump){
    const card=panel('Monthly trends')
    card.classList.add('trends')
    const controls=el('div',null,'trend-options')
    const filter=el('select')
    filter.setAttribute('aria-label','Spending category')
    filter.add(new Option('All categories',''))
    const [year,number]=month.split('-').map(Number)
    const months=Array.from({length:13},(_,i)=>{
      const d=new Date(month+'-01T12:00:00Z')
      d.setUTCFullYear(year,number-1+i-12,1)
      const key=d.toISOString().slice(0,7)
      const label=d.toLocaleDateString('en-US',{month:'short',timeZone:'UTC'})
      return {key,label,title:label+' '+d.getUTCFullYear(),entries:[]}
    })
    const lookup=new Map(months.map(m=>[m.key,m]))
    for(const row of rows)lookup.get(row.month)?.entries.push(row)
    const names=months.slice(1).flatMap(m=>m.entries.filter(e=>e.kind==='expense').map(e=>e.category))
    for(const name of [...new Set(names)].sort())filter.add(new Option(name,name))
    let length=6, selected=12
    const range=el('div',null,'trend-range')
    for(const n of [6,12]){
      const b=button(n+'M',()=>{length=n;selected=Math.max(selected,13-length);draw()},'period')
      b.setAttribute('aria-label',n+' months')
      range.append(b)
    }
    controls.append(filter,range);card.querySelector('.sectionhead').append(controls)
    const chart=el('div',null,'trend-chart'),detail=el('div',null,'trend-detail')
    detail.setAttribute('aria-live','polite')
    const key=el('div',null,'trend-key')
    const scroll=el('div',null,'trend-scroll')
    scroll.append(chart)
    card.append(key,scroll,detail)
    const totals=(m,partial=false)=>{
      let income=0,expense=0
      for(const row of m.entries){
        const cents=partial?row.through_day:row.cents
        if(row.kind==='income')income+=cents
        else if(!filter.value||row.category===filter.value)expense+=cents
      }
      return {income,expense}
    }
    function describe(){
      const m=months[selected],prev=months[selected-1],partial=m.key===today.slice(0,7)
      const {income,expense}=totals(m)
      const prior=totals(prev,partial).expense
      const day=Number(today.slice(-2))
      const label=m.title+(partial?' · through '+m.label+' '+day:'')
      const summary=el('div')
      summary.append(el('b',label),el('strong',money(expense)+' spent'))
      if(!filter.value)summary.append(el('small',money(income)+' income · '+money(income-expense)+' net'))
      let change='No entries this month'
      if(m.entries.length){
        const delta=expense-prior
        const lastDay=new Date(prev.key+'-01T12:00:00Z')
        lastDay.setUTCMonth(lastDay.getUTCMonth()+1,0)
        const period=prev.label+(partial?' 1–'+Math.min(day,lastDay.getUTCDate()):'')
        if(!prior)change='No spending recorded for '+period
        else if(!delta)change='Unchanged vs '+period
        else{
          const percent=(100*Math.abs(delta)/prior).toLocaleString('en-US',{maximumFractionDigits:1})
          change=money(Math.abs(delta))+(delta>0?' more':' less')+' ('+percent+'%) vs '+period
        }
      }
      summary.append(el('small',change))
      detail.replaceChildren(summary,button('View '+m.label+' transactions →',()=>jump(m.key,filter.value)))
      Array.from(chart.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(i+13-length===selected)))
    }
    function draw(){
      Array.from(range.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(length===[6,12][i])))
      const visible=months.slice(-length)
      const max=Math.max(1,...visible.map(m=>{
        const t=totals(m)
        return Math.max(filter.value?0:t.income,t.expense)
      }))
      key.replaceChildren(el('span',filter.value||'Expenses','expense-key'))
      if(!filter.value)key.append(el('span','Income','income-key'))
      if(month>=today.slice(0,7))key.append(el('small','Through '+date(today)))
      chart.replaceChildren()
      chart.style.setProperty('--months',length)
      visible.forEach((m,i)=>{
        const {income,expense}=totals(m)
        const group=button('',()=>{selected=13-length+i;describe()},'trend-month')
        const plot=el('span',null,'trend-plot')
        const bar=(v,cls)=>{
          const node=el('i',null,cls)
          node.style.height=(100*v/max)+'%'
          if(v)node.style.minHeight='3px'
          plot.append(node)
        }
        bar(expense,'expense-bar')
        if(!filter.value)bar(income,'income-bar')
        group.title=m.title+' · '+money(expense)+' spent'+(filter.value?'':' · '+money(income)+' income')
        group.setAttribute('aria-label',group.title)
        group.append(plot,el('span',m.label))
        chart.append(group)
      })
      describe()
      queueMicrotask(()=>{
        const active=chart.querySelector('[aria-pressed=true]')
        if(active)scroll.scrollLeft=active.offsetLeft-chart.offsetLeft-(scroll.clientWidth-active.offsetWidth)/2
      })
    }
    filter.onchange=draw
    draw()
    return card
  }
  function render(root,data,page,{go,edit,budget,banks,jump,category=''}){
    const {entries,limits,trends}=data
    root.replaceChildren()
    const total=k=>entries.reduce((s,e)=>s+(e.kind===k?e.cents:0),0)
    const spent=total('expense'), planned=limits.reduce((s,l)=>s+l.cents,0)
    const count=banks?.count ?? banks?.feed.length ?? 0
    if(page==='Transactions'){
      const list=panel('Monthly transactions',button('Bank feed'+(count?' ('+count+')':''),()=>go('Banks')))
      const search=el('input'), filter=el('select'), controls=el('div',null,'filters'),results=el('div')
      search.type='search';search.placeholder='Search merchant or category';search.setAttribute('aria-label','Search transactions')
      filter.setAttribute('aria-label','Transaction type')
      for (const [key,name] of [['','All types'],['expense','Expenses'],['income','Income'],['bank','Bank imports']])filter.add(new Option(name,key))
      const restriction=button('Category: '+category+' ×',()=>{category='';restriction.remove();update()})
      if(category)list.append(restriction)
      function update(){
        const rows=entries.filter(e=>(!category||(e.kind==='expense'&&e.category===category))&&(!filter.value||filter.value===e.kind||(filter.value==='bank'&&e.bank)) &&
          (e.description+' '+e.category).toLowerCase().includes(search.value.toLowerCase().trim()))
        results.replaceChildren(...rows.map(e=>transaction(e,edit)))
        if(!rows.length) results.append(el('p',entries.length?'No matching transactions.':'No entries this month. Add one or review your bank feed.'))
      }
      search.oninput=filter.onchange=update
      controls.append(search,filter);list.append(controls,results);root.append(list);update()
      return
    }
    const grid=el('div',null,'dashboard')
    const hero=el('section',null,'hero')
    hero.append(el('div',limits.length?'Budget remaining':'Monthly cash flow'),
      el('strong',money((limits.length?planned:total('income'))-spent)),
      limits.length?el('div',money(planned)+' planned this month'):button('Set your first budget →',budget))
    const stats=el('div',null,'stats')
    for(const [key,label] of [['income','Income'],['expense','Expenses']]){
      const stat=el('div'),arrow=el('i')
      arrow.append(icon(key==='income'?'down':'up'))
      stat.append(arrow,el('span',label),el('b',money(total(key))));stats.append(stat)
    }
    hero.append(stats)
    const cats=new Map(limits.map(l=>[l.category,{name:l.category,limit:l.cents,carry:l.carry,amount:0}]))
    for(const e of entries)if(e.kind==='expense'){
      if(!cats.has(e.category))cats.set(e.category,{name:e.category,amount:0})
      cats.get(e.category).amount+=e.cents
    }
    const all=[...cats.values()].sort((a,b)=>b.amount-a.amount)
    const chart=panel('Spending breakdown'), pie=el('div',null,'pie'), ring=el('div',null,'ring'),legend=el('div',null,'legend')
    const slices=all.filter(c=>c.amount)
    if(slices.length>5)slices.push({name:'Other categories',amount:slices.splice(4).reduce((s,c)=>s+c.amount,0)})
    let cursor=0
    const stops=slices.map(({name,amount},i)=>{
      const start=cursor;cursor+=amount/spent*100
      const line=el('div'),dot=el('i')
      dot.style.background=colors[i]
      line.append(dot,el('span',name),el('b',Math.round(amount/spent*100)+'%'));legend.append(line)
      return colors[i]+' '+start+'% '+(cursor-Math.min(.55,(cursor-start)/6))+'%, transparent '+(cursor-Math.min(.55,(cursor-start)/6))+'% '+cursor+'%'
    })
    if(spent)ring.style.background='conic-gradient('+stops.join(',')+')'
    else legend.append(el('p','Your spending by category will appear here.'))
    const center=el('div')
    center.append(el('small','Total spent'),el('b',money(spent)))
    ring.append(center);pie.append(ring,legend);chart.append(pie)
    const recent=panel('Recent transactions',button('View all →',()=>go('Transactions')))
    for(const e of entries.slice(0,5))recent.append(transaction(e,edit))
    if(!entries.length)recent.append(el('p','No entries this month. Add one or review your bank feed.'))
    const cta=button(count?'Review '+count+' bank transaction'+(count===1?'':'s'):banks?.items.length?'Open bank feed':'Connect a bank',()=>go('Banks'),'bank-cta')
    cta.prepend(icon('Banks'));cta.append(el('b','→'));recent.append(cta)
    const budgets=panel('Category budgets',button('+ Set budget',budget))
    if(!all.length)budgets.append(el('p','Set a monthly limit to track how much you have left.'))
    all.forEach(({name,limit,amount,carry},i)=>{
      const row=el('div',null,'category'),label=el('div'),track=el('div',null,'track'),fill=el('i')
      label.append(el('b',name),el('span',money(amount)+' / '+(limit===undefined?'Unbudgeted':money(limit))))
      fill.style.background=colors[i%colors.length]
      fill.style.width=(limit?Math.min(100,100*amount/limit):0)+'%'
      track.append(fill);row.append(label,track)
      if(carry)row.append(el('small',money(carry)+' rolled over'))
      if(amount>limit)row.append(el('small',money(amount-limit)+' over budget','over'))
      budgets.append(row)
    })
    const links=el('div',null,'quick-links')
    for(const [tab,label] of [['Insights','Spending insights'],['Payday','Try a purchase'],['Wealth','Net worth'],['Alerts','Alerts']]){
      const link=button(label,()=>go(tab),'quick-link')
      link.prepend(icon(tab));links.append(link)
    }
    grid.append(hero,chart,Household.summary(data,go),links,monthlyTrends(trends,jump),recent,budgets);root.append(grid)
  }
  return {nav,render,el,button,panel,money,date}
})()
