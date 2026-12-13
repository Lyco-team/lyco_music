export const categories = ['play','download','lyrics']
const names = {play:'播放',download:'下载',lyrics:'歌词'}
const validKey = /^(?:kw|wy|kg|mg|au|it|tx|bd|xm|local):[a-zA-Z0-9_-]{1,100}$/
const limit = 10
const reply = (value,status=200) => Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}})

// Each signed subject has a distinct UserDO. No await between checking the cap and claiming a slot.
export function usage(sql, body, now=Date.now()) {
  const {action,key,commit,vip}=body
  const day = Math.floor((now + 28800000)/86400000)
  const resetAt = (day+1)*86400000 - 28800000
  if (!categories.includes(action) && action!=='status') return reply({ok:false,error:'无效操作'},400)
  if (action!=='status' && (typeof key!=='string'||!validKey.test(key))) return reply({ok:false,error:'无效曲目'},400)
  const remaining={play:limit,download:limit,lyrics:limit}
  if (vip===true) return reply({ok:true,vip:true,remaining:null,resetAt})
  sql.exec('CREATE TABLE IF NOT EXISTS music_usage(day INTEGER, action TEXT, track TEXT, PRIMARY KEY(day,action,track))')
  sql.exec('DELETE FROM music_usage WHERE day < ?',day)
  let known=false
  for(const row of sql.exec('SELECT action,track FROM music_usage WHERE day=?',day).toArray()){
    remaining[row.action]--
    if(row.action===action && row.track===key) known=true
  }
  const result={ok:true,vip:false,remaining,resetAt}
  if(action!=='status' && !known){
    if(remaining[action]<=0) return reply({...result,ok:false,error:'今日'+names[action]+'已达 10 首，北京时间零点重置。'},429)
    if(commit===true){
      sql.exec('INSERT INTO music_usage(day,action,track) VALUES(?,?,?)',day,action,key)
      remaining[action]--
    }
  }
  return reply(result)
}

export function loginRequired(){
  return reply({ok:false,error:'请先登录 Lilyco 账号',needLogin:true},401)
}

const plans=new Map()
export async function authorize(subject, user, identity, action, key, commit){
  if(!subject) return loginRequired()
  let plan=plans.get(subject)
  if(!plan || plan.until<=Date.now()){
    const record=await identity()
    if(!record || (record.linked && !record.plan && !record.username)) return reply({ok:false,error:'暂时无法确认会员权益，请重试。'},503)
    const expiry=Date.parse(record.plan?.expires_at || '')
    plan={vip:record.active===true && (!Number.isFinite(expiry)||expiry>Date.now()),
      until:Math.min(Date.now()+30000,expiry>Date.now()?expiry:Infinity)}
    if(plans.size>512) plans.clear()
    plans.set(subject,plan)
  }
  return user.fetch('https://do/music/usage',{method:'POST',body:JSON.stringify({action,key,commit,vip:plan.vip})})
}

export async function accessRequest(request, check){
  if(request.method!=='POST') return reply({ok:false},405)
  if(request.headers.get('origin')!=='https://music.lilyco42.top' || !request.headers.get('content-type')?.startsWith('application/json')) return reply({ok:false},403)
  const body=await request.json().catch(()=>null)
  if(!body) return reply({ok:false},400)
  return check(body.action,body.key,body.commit===true)
}
