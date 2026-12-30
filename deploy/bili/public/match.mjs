const clean=s=>String(s||'').replace(/<[^>]*>/g,'').replace(/&quot;/g,'"').replace(/&amp;/g,'&')
const norm=s=>clean(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const count=v=>{
 if(typeof v==='number')return Number.isFinite(v)?v:0
 const text=String(v??'').replace(/,/g,'').trim()
 const m=text.match(/^([\d.]+)\s*(万|亿)?$/)
 if(m)return Math.round(Number(m[1])*(m[2]==='亿'?1e8:m[2]==='万'?1e4:1))
 const n=Number(text.replace(/[^\d.]/g,''))
 return Number.isFinite(n)?Math.round(n):0
}
export const valid=id=>/^BV[0-9A-Za-z]{10}$/.test(id)
export function video(v){
 const raw=String(v.duration??v.seconds??'0')
 const seconds=raw.includes(':')?raw.split(':').reduce((a,b)=>60*a+Number(b),0):Number(raw)||0
 return {
  id:v.bvid||v.id,
  title:clean(v.title),
  author:clean(v.author||v.owner?.name),
  seconds,
  likes:count(v.like??v.likes??v.stat?.like??0),
  plays:count(v.play??v.plays??v.stat?.view??v.view??0),
 }
}
export function rank(rows,title,artist,seconds){
 const song=norm(title),who=norm(artist)
 return rows.filter(v=>!v.is_pay&&!v.is_charge_video&&valid(v.bvid||v.id)).map(video).filter(v=>{
  const t=v.title.normalize('NFKC')
  if(/循环|循環|单曲重复|小时|小時|连播|合集|串烧|串燒|歌单|\d+\s*(?:h\b|遍|次重复)|loop|翻唱|翻弹|教学|教程|指弹|演奏|钢琴|舞蹈|练习室|伴奏|纯音乐|片段|铃声|剪辑|变速|加速|降调|慢放|混音|现场|电音版|cover|remix|sped up|slowed|nightcore|\bdj\b|\blive\b/i.test(t))return false
  if(!song||!norm(t).includes(song)||(who&&!norm(t+' '+v.author).includes(who)))return false
  return v.seconds>=60 && (seconds?Math.abs(v.seconds-seconds)<=Math.min(20,Math.max(6,seconds*.06)):v.seconds<=600)
 }).sort((a,b)=>{
  const aArtist=Number(norm(a.author)===who&&!!who),bArtist=Number(norm(b.author)===who&&!!who)
  if(aArtist!==bArtist)return bArtist-aArtist
  if(b.plays!==a.plays)return b.plays-a.plays
  if(b.likes!==a.likes)return b.likes-a.likes
  return Math.abs(a.seconds-(seconds||a.seconds))-Math.abs(b.seconds-(seconds||b.seconds))
 }).slice(0,6)
}
