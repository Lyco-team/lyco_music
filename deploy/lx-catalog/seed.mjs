// Compile with esbuild for Node. Read tracked upstream blobs as data only.
import { execFileSync } from 'node:child_process'
import { fetchPdoneRemoteCatalog, createEmptyRepoSnapshot } from '../../packages/core/src/sources/lxscript/repo-sync'
const cwd = process.argv[2]
if (!cwd) throw Error('Pass the upstream checkout path')
const git = (...args) => execFileSync('git', args, { cwd, encoding:'utf8', maxBuffer: 4_000_000 })
const tree = git('ls-tree','-r','HEAD').trim().split('\n').map(line => {
  const [info,path] = line.split('\t')
  return { path, sha:info.split(' ')[2], type:'blob' }
})
const http = {async request({url}) {
  let body
  if (url.startsWith('https://api.github.com/')) body = JSON.stringify({tree,sha:git('rev-parse','HEAD').trim()})
  else if (url.endsWith('health-state.json')) body = '{}'
  else body = git('show','HEAD:'+url.split('/main/')[1])
  return {statusCode:200, body, headers:{}}
}}
const result = await fetchPdoneRemoteCatalog({http,prev:createEmptyRepoSnapshot()})
for(const entry of result.items) {
  entry.description = ''
  entry.author = ''
}
console.log(JSON.stringify(result,null,2))
