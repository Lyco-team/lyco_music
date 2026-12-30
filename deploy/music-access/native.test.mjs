import {nativeExchange} from './native.mjs'
import {strict as assert} from 'node:assert'
import {createHmac,randomUUID,randomBytes} from 'node:crypto'
const id=randomUUID(),secret=randomBytes(32).toString('hex')
const ref='123.'+createHmac('sha256',secret).update('music-account-v1:123').digest('hex')
const call=(reference,status=200)=>nativeExchange(new Request('https://music.lilyco42.top/api/account/native',{
 method:'POST',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({code:'a'.repeat(43),code_verifier:'b'.repeat(43),client_id:'music',member:'123'})
}),{LM_ACCOUNT_LINK_SECRET:secret},s=>{assert.equal(s,id);return reference},async(url,opts)=>{
 assert.equal(JSON.parse(opts.body).client_id,'music_native')
 assert.equal(opts.redirect,'manual')
 return Response.json({id},{status})
})
assert.deepEqual(await (await call(null)).json(),{id,member:null})
assert.deepEqual(await (await call(ref)).json(),{id,member:'123'})
assert.equal((await call('124.'+ref.split('.')[1])).status,503)
assert.equal((await call(ref,401)).status,401)
