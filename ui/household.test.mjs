import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('./public/household.js',import.meta.url),'utf8')
const {split}=runInNewContext(source+'\nHousehold',{Ledger:{}})

function monthly(first,second,shared,mode='income'){
  const members=[{login:'a'},{login:'b'}]
  const settings={assigned:{pay2:'b',personal:'a'},split_modes:{'2026-01':mode}}
  const entries=[
    ['pay1','income',first],['pay2','income',second],['rent','expense',shared],
    ['personal','expense',200]
  ].map(([id,kind,cents])=>({id,kind,cents,day:'2026-01-10',created_by:'a'}))
  entries.push({...entries[0],day:'2025-12-15'},{...entries[0],day:'2026-01-31'})
  return split({members,actor:'b',entries,planning:{settings}},'2026-01','2026-01-20')
}

test('income split attributes a partner paycheck independently of who entered it',()=>{
  const r=monthly(6000,4000,3333)
  assert.equal(r.income,10000)
  assert.equal(r.people[0].share,2000)
  assert.equal(r.people[1].share,1333)
  assert.equal(r.people[0].remaining,3800)
  assert.equal(r.people[1].remaining,2667)
  assert.equal(r.remaining,6467)
})

test('equal split, no-income fallback, and one-earner months reconcile to the penny',()=>{
  for(const r of [monthly(5000,1000,101,'equal'),monthly(0,0,101)]){
    assert.equal(r.people[0].share,51)
    assert.equal(r.people[1].share,50)
    assert.equal(r.people.reduce((n,p)=>n+p.remaining,0),r.remaining)
  }
  const one=monthly(0,5000,1200)
  assert.equal(one.people[0].share,0)
  assert.equal(one.people[1].share,1200)
  assert.equal(one.people[0].remaining,-200)
})
