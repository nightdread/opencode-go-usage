import {policy} from './policy.mjs'
import {group,groups,isFree} from './groups.mjs'
import {ref,register,availableNow} from './retry.mjs'
import {loadBenchmarks,qualityFor} from '../src/benchmarks.mjs'
import {Runtime} from '../src/runtime.mjs'
import {settings} from '../src/config.mjs'

const auto={providerID:'opencode',id:'jev-auto'}
export async function mixed(ctx,log){
 const active=new Map()
 await register(ctx,active,log)
 const rt=new Runtime(settings(),{getCredentials:async()=>({})})
 const load=rt.catalog.load.bind(rt.catalog)
 rt.catalog.load=async opts=>{
  const live=(await ctx.model.list({types:['chat']})).data
  const scores=await loadBenchmarks(rt.catalog.cache,rt.config)
  const zen=await load({...opts,mode:'jev-free'})
  const pool=zen.filter(m=>live.some(x=>x.providerID==='opencode'&&x.id===m.id))
  for(const x of live){
   if(!availableNow(x)||x.id.includes('contributor')||!['openai','opencode-go'].includes(x.providerID)||x.capabilities.tools===false||x.status==='deprecated')continue
   if(opts.mode==='jev-free'&&!isFree(x))continue
   const c=x.cost?.[0]
   pool.push({id:x.providerID+'/'+x.id,name:x.name,providerID:x.providerID,pool:x.providerID,
    context:x.limit.context,inputLimit:x.limit.input,outputLimit:x.limit.output,tools:x.capabilities.tools,
    modalities:x.capabilities.input,reasoning:x.variants?.length>0,cost:isFree(x)?{input:0,output:0,cacheRead:0}:{input:c?.input??null,output:c?.output??null},benchmarks:[],quality:qualityFor(x.id,scores)})
  }
  log({candidates:Object.fromEntries(groups.map(p=>[p,pool.filter(m=>group(m)===p).length]))})
  return pool
 }
 await ctx.session.hook('prompt',async e=>{
  const sessionID=e.sessionID
  const s=await ctx.session.get({sessionID})
  const previous=active.get(sessionID)
  const resume=previous && previous.providerID===s.model?.providerID && previous.id===s.model?.id && s.time?.idle && Number(s.time.idle)>=Number(s.time.started??0)
  const selected=resume?previous.selected:(s.model??auto)
  if(selected.providerID!=='opencode'||!['jev-auto','jev-free'].includes(selected.id))return
  const mode=selected.id==='jev-free'?'jev-free':'jev'
  try{
   const history=await ctx.session.context({sessionID})
   const prompt=[...history,e.prompt].filter(m=>typeof m.text==='string').map(m=>({role:m.type==='assistant'?'assistant':'user',content:[{type:'text',text:m.text},...(m.files??[]).map(f=>({type:'file',mediaType:f.mime}))]}))
   const d=await rt.select(mode,{headers:{'x-jev-session':sessionID,'x-jev-turn':e.messageID},prompt})
   const {tier,ranked,model:choice}=policy(d,mode,e.prompt.text)
   const {providerID,id}=choice
   const model={providerID,id:providerID==='opencode'?id:id.slice(providerID.length+1)}
   log({session:sessionID,kind:'auto',mode,tier,metrics:d.metrics,group:group(model),...model,reason:d.reason,probability:d.probabilities?.[id]})
   await ctx.session.switchModel({sessionID,model})
   rt.sessions.set(d.sessionKey,{id})
   const ranking=ranked.map(ref)
   active.set(sessionID,{...model,selected,ranking,used:[model]})
   if(active.size>512)active.delete(active.keys().next().value)
  }catch(err){log({session:sessionID,reason:'auto-failed',error:err.name})}
 })
 await ctx.session.hook('experimental.idle',async ({sessionID})=>{
  const expected=active.get(sessionID)
  if(!expected)return
  active.delete(sessionID)
  const {model}=await ctx.session.get({sessionID})
  if(model?.id===expected.id&&model.providerID===expected.providerID)await ctx.session.switchModel({sessionID,model:expected.selected})
 })
}
