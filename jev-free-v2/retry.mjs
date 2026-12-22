import {isFree} from './groups.mjs'
export const ref=m=>({providerID:m.providerID,id:m.id.replace(new RegExp('^'+m.providerID+'/'),'')})
export const same=(a,b)=>a?.id===b?.id&&a?.providerID===b?.providerID
export function nextModel(state,error){
 if(!state||state.used.length>=3)return
 const code=error.status??error.response?.status
 if(![401,402,403,404,408,429,500,502,503,504,529].includes(code)&&
 !['provider.rate-limit','provider.unavailable','provider.internal','provider.timeout','provider.network','provider.auth'].includes(error.type))return
 const available=state.ranking.filter(m=>!state.used.some(x=>same(x,m)))
 if([402,429].includes(code)||error.type==='provider.rate-limit'){
  const free=available.filter(isFree)
  if(free.length)return free.find(m=>m.providerID!==state.providerID)??free[0]
 }
 return available.find(m=>m.providerID!==state.providerID)??available[0]
}
import {readFileSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
const file=homedir()+'/opencode-native/region-cooldown.json'
const blocked=new Map()
try{for(const [id,t] of JSON.parse(readFileSync(file,'utf8')))if(t>Date.now())blocked.set(id,t)}catch{}
export const availableNow=m=>(blocked.get(m.providerID+'/'+m.id)??0)<=Date.now()
export async function register(ctx,active,log){
 await ctx.session.hook('retry',async e=>{
  const state=active.get(e.sessionID)
  if(!state||!same(state,e.model))return
  if(e.error.status===403&&/RegionError|not available in your country/i.test(JSON.stringify(e.error))){
   blocked.set(state.providerID+'/'+state.id,Date.now()+3600000)
   try{writeFileSync(file,JSON.stringify([...blocked]),{mode:0o600})}catch{}
   log({kind:'region-unavailable',providerID:state.providerID,id:state.id})
  }
  const next=nextModel(state,e.error)
  if(!next){
   if(state.used.length>=3)e.decision={retry:false}
   return
  }
  const session=await ctx.session.get({sessionID:e.sessionID})
  if(!same(session.model,state))return
  await ctx.session.switchModel({sessionID:e.sessionID,model:next})
  log({session:e.sessionID,kind:'retry',from:state.providerID+'/'+state.id,status:e.error.status,type:e.error.type,...next})
  state.used.push(next)
  Object.assign(state,next)
  e.decision={retry:true,delay:350}
 })
}
