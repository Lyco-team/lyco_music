// Apply to the current unmodified Worker entry before a no-bundle versions upload.
import {readFile,writeFile} from 'node:fs/promises';
const path=process.argv[2];
const entry=await readFile(path,'utf8');
const hook='async function handleApi(request2, env, url) {';
if(entry.split(hook).length!==2 || entry.includes('function musicDirectory(') ||
   !entry.includes('function lookupLinkedIdentity(')) throw Error('Unexpected worker entry');
const helper=await readFile(new URL('./directory.mjs',import.meta.url),'utf8');
await writeFile(path,entry.replace(hook,helper.replace('export async function','async function')+'\n'+hook+
  '\n  if (url.pathname === "/api/studio/account") return musicDirectory(request2,env,subject=>lookupLinkedIdentity(env,subject,userStub(env,"membership-links-v1")));'));
