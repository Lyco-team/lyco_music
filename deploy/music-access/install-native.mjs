import {readFile,writeFile} from 'node:fs/promises'
const path=process.argv[2]
const entry=await readFile(path,'utf8')
const hook='async function handleApi(request2, env, url) {'
if(entry.split(hook).length!==2 || entry.includes('function nativeExchange(') ||
   !entry.includes('function lookup(stub, subject)')) throw Error('Unexpected worker entry')
const source=await readFile(new URL('./native.mjs',import.meta.url),'utf8')
await writeFile(path,entry.replace(hook,()=>source.replace('export async function','async function')+'\n'+hook+
  '\n  if (url.pathname === "/api/account/native") return nativeExchange(request2,env,subject=>lookup(userStub(env,"membership-links-v1"),subject));'))
