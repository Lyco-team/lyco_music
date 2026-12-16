import {Mp3Encoder} from './lame.js'
onmessage=({data})=>{
 const encoder=new Mp3Encoder(data.length,44100,192),parts=[],len=data[0].length
 for(let i=0;i<len;i+=1152){
 const chunk=data.map(c=>Int16Array.from(c.subarray(i,i+1152),v=>Math.max(-32768,Math.min(32767,Math.round(v*32768)))))
 parts.push(encoder.encodeBuffer(...chunk).slice())
 if(i%115200===0)postMessage(Math.floor(100*i/len))
 }
 parts.push(encoder.flush())
 postMessage(new Blob(parts,{type:'audio/mpeg'}))
}
