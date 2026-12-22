import {policy} from './policy.mjs'
import {mixed} from './mixed.mjs'
import {Runtime} from '../src/runtime.mjs'
import {settings} from '../src/config.mjs'
import {appendFileSync} from 'node:fs'
import {homedir} from 'node:os'
function log(data){appendFileSync(homedir()+'/opencode-native/route.log',JSON.stringify({time:new Date(),sessionMeter:true,...data})+'\n',{mode:0o600})}
export default {id:'jev.free',async setup(ctx){
 const ids=new Set()
 await mixed(ctx,log)
 const rt=new Runtime(settings(),{getCredentials:async()=>({})})
 const load=rt.catalog.load.bind(rt.catalog)
 rt.catalog.load=async opts=>{const live=(await ctx.model.list({types:['chat']})).data;return (await load(opts)).filter(m=>m.pool==='free'&&ids.has(m.id)&&live.some(x=>x.providerID==='opencode'&&x.id===m.id))}
 await ctx.provider.transform(editor=>{
 const zen=editor.get('opencode')
 if(!zen)return
 ids.clear()
 for(const id of zen.models.keys())if(id!=='jev-free'&&id.endsWith('-free')||id==='big-pickle')ids.add(id)
 const first=zen.models.get('big-pickle')??zen.models.get([...ids][0])
 if(!first)return
 
 editor.models.set('opencode',[...zen.models.values(),{...first,id:'jev-auto',name:'Jev Auto'},{...first,id:'jev-free',name:'Jev Free'}])
 })
 await ctx.session.hook('experimental.model.resolve',async e=>{
 if(!['jev-auto','jev-free'].includes(e.model.id)||e.model.providerID!=='opencode')return
 const messages=await ctx.session.context({sessionID:e.sessionID})
 const user=messages.findLast(m=>m.type==='user')
 const prompt=messages.filter(m=>['user','assistant'].includes(m.type)).map(m=>({role:m.type,content:[{type:'text',text:m.text??''},...(m.files??[]).map(f=>({type:'file',mediaType:f.mime}))]}))
 let id='big-pickle'
 try{
 const d=await rt.select('jev-free',{headers:{'x-jev-session':e.sessionID,'x-jev-agent':e.agent,...(user?.id?{'x-jev-turn':user.id}:{})},prompt})
 if(!ids.has(d.model.id)||d.model.pool!=='free')throw Error('invalid model')
 id=d.model.id
 log({session:e.sessionID,kind:e.kind,id,tier:policy(d,"jev-free",user?.text).tier,metrics:d.metrics,reason:d.reason,probability:d.probabilities?.[id]})
 }catch(err){log({session:e.sessionID,reason:'fallback',error:err.name,id})}
 if(!id)throw Error('No free Zen model')
 e.model={providerID:'opencode',id}
 },{providerID:'opencode'})
}}
