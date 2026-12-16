export function openMp3Stream(r,seconds,signal){
  if(r.body && r.headers.get('content-type')==='audio/mpeg' &&
      typeof MediaSource!=='undefined' && MediaSource.isTypeSupported('audio/mpeg')){
    const media=new MediaSource()
    const reader=r.body.getReader()
    media.addEventListener('sourceopen',async()=>{
      try{
        const buffer=media.addSourceBuffer('audio/mpeg')
        if(seconds>0)media.duration=seconds
        while(!signal.aborted){
          const {value,done}=await reader.read()
          if(done)break
          await new Promise((resolve,reject)=>{
            const cleanup=()=>{
              buffer.removeEventListener('updateend',finish)
              buffer.removeEventListener('error',fail)
              signal.removeEventListener('abort',fail)
            }
            const finish=()=>{cleanup();resolve()}
            const fail=()=>{cleanup();reject(Error('音频中断'))}
            buffer.addEventListener('updateend',finish)
            buffer.addEventListener('error',fail)
            signal.addEventListener('abort',fail,{once:true})
            try{buffer.appendBuffer(new Uint8Array(value))}catch{fail()}
          })
        }
        if(media.readyState==='open')media.endOfStream()
      }catch{
        if(media.readyState==='open'&&!media.sourceBuffers[0]?.updating)media.endOfStream('network')
      }finally{await reader.cancel().catch(()=>{})}
    },{once:true})
    return media
  }
  return null
}
