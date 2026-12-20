import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const script=name=>readFileSync(new URL('./public/'+name+'.js',import.meta.url),'utf8')
const Finance=runInNewContext(['ledger','planner','family','household','finance'].map(script).join('\n')+'\nFinance',{
  document:{documentElement:{dataset:{}}}
})

test('rollover survives missing limits but never carries a negative amount',()=>{
  const s={rollover:{Food:'2025-12'}}
  const history=[
    {category:'Food',month:'2025-11',budget:1200,spent:0},
    {category:'Food',month:'2025-12',budget:500,spent:200},
    {category:'Food',month:'2026-01',budget:0,spent:100},
    {category:'Food',month:'2026-02',budget:100,spent:700}
  ]
  const result=Finance.budgets([{category:'Food',cents:100}],history,s,'2026-02')
  assert.equal(result[0].carry,200)
  assert.equal(result[0].cents,300)
  assert.equal(Finance.budgets([],history,s,'2026-03').length,0)
})

test('monthly charges handle short months, price changes, exclusions and stale charges',()=>{
  const rows=['2025-12-31','2026-01-31','2026-02-28'].map((day,i)=>({
    day,description:' Gym ',kind:'expense',cents:i===2?1100:1000
  }))
  const [sub]=Finance.recurring(rows,'2026-03-01',[])
  assert.equal(sub.frequency,'Monthly')
  assert.equal(sub.cents-sub.previous,100)
  assert.equal(sub.next,'2026-03-31')
  assert.equal(Finance.recurring(rows,'2026-05-30',[]).length,0)
  assert.equal(Finance.recurring(rows,'2026-03-01',['gym']).length,0)
})

test('payoff honors minimums, APR, strategy, and insufficient payments',()=>{
  const small={name:'Small',kind:'Debt',cents:10000,minimum:1000,apr:0}
  const high={name:'High',kind:'Debt',cents:20000,minimum:1000,apr:2400}
  assert.equal(Finance.payoff([small],0,'Snowball').months,10)
  assert.equal(Finance.payoff([{...high,minimum:0}],0,'Avalanche'),null)
  const snow=Finance.payoff([small,high],5000,'Snowball')
  const av=Finance.payoff([small,high],5000,'Avalanche')
  assert.equal(snow.order[0].name,'Small')
  assert.equal(av.order[0].name,'High')
  assert.ok(av.interest<snow.interest)
  assert.equal(high.cents,20000)
})

test('forecast includes overdue, future and due-on-payday payments exactly once',()=>{
  const d={plans:[],payments:[],settlements:[{schedule_id:'paid',day:'2025-12-31',entry_id:'e'}],
    goals:[{reserved:400}],future_expenses:[{day:'2026-01-03',cents:200},{day:'2026-01-06',cents:500}],
    schedules:[['paid','bill','2025-12-31',600],['rent','bill','2025-12-30',300],
      ['gas','bill','2026-01-05',200],['pay','payday','2026-01-05',1500]].map(([id,kind,start_day,cents])=>({
        id,title:id,kind,start_day,cents,cadence:'Once'
      })),
    planning:{recent:[{id:'e',kind:'expense',day:'2025-12-31',cents:600},
      {id:'f',kind:'expense',day:'2025-12-25',cents:3000}]}}
  const f=Finance.forecast(d,'2026-01-01')
  assert.equal(f.days,5)
  assert.equal(f.overdue,300)
  assert.equal(f.scheduled,700)
  assert.equal(f.daily,100)
  assert.equal(f.income,1500)
  assert.equal(f.reserved,400)
})
