import {group,isFree} from './groups.mjs'
export function policy(d,mode,text=''){
 const m=d.metrics??{}
 const scores=[m.task_complexity,m.reasoning_required,m.tool_complexity].filter(Number.isFinite)
 const score=Math.max(0,...scores)
 const design=/(?:спроектируй|разработай|предложи|design|propose).{0,55}(?:архитектур|architecture)|(?:проведи|выполни|perform).{0,25}(?:аудит|audit)|(?:аудит кода|code audit|security audit)/iu.test(text)
 const coding=/(?:реализуй|напиши|добавь|исправь|implement|write|fix|add).{0,50}(?:функци|метод|класс|тест|код|ошибк|function|method|class|test|code|bug)/iu.test(text)
 const tier=!scores.length?'unknown':score>=.8||design?'complex':score>=.4||coding?'regular':'simple'
 const preferred={complex:'openai',regular:'go'}[tier]
 const rank=x=>group(x)===preferred&&preferred?0:isFree(x)?1:2
 const ranked=(d.ranked?.length?d.ranked:[d.model]).filter(x=>mode!=='jev-free'||isFree(x)).sort((a,b)=>rank(a)-rank(b))
 if(!ranked.length)throw Error('No eligible model')
 return {tier,ranked,model:ranked[0]}
}
