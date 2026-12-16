const clean=s=>String(s||'').replace(/<[^>]*>/g,'').replace(/&quot;/g,'"').replace(/&amp;/g,'&')
const norm=s=>clean(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
export const valid=id=>/^BV[0-9A-Za-z]{10}$/.test(id)
export function video(v){
 return {id:v.bvid,title:clean(v.title),author:clean(v.author||v.owner?.name),seconds:String(v.duration).split(':').reduce((a,b)=>60*a+Number(b),0), likes:Number(v.like??v.stat?.like??0)}
}
export function rank(rows,title,artist,seconds){
 const song=norm(title),who=norm(artist)
 return rows.filter(v=>!v.is_pay&&!v.is_charge_video&&valid(v.bvid)).map(video).filter(v=>{
  const t=v.title.normalize('NFKC')
  if(/循环|循環|单曲重复|小时|小時|连播|合集|串烧|串燒|歌单|\d+\s*(?:h\b|遍|次重复)|loop|翻唱|翻弹|教学|教程|指弹|演奏|钢琴|舞蹈|练习室|伴奏|纯音乐|片段|铃声|剪辑|变速|加速|降调|慢放|混音|现场|电音版|cover|remix|sped up|slowed|nightcore|\bdj\b|\blive\b/i.test(t))return false
  if(!song||!norm(t).includes(song)||(who&&!norm(t+' '+v.author).includes(who)))return false
  return v.seconds>=60 && (seconds?Math.abs(v.seconds-seconds)<=Math.min(20,Math.max(6,seconds*.06)):v.seconds<=600)
 }).sort((a,b)=>Number(norm(b.author)===who&&!!who)-Number(norm(a.author)===who&&!!who)||b.likes-a.likes).slice(0,6)
}
