import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './.github/scripts/setup.mjs'
const args = {repository:'huzder/dotnet-next-release-template',actor:'huzder',triggering:'huzder',
  ref:'refs/heads/main',target:'demo'}
function fixture() {
  const repo={full_name:'huzder/demo',owner:{login:'huzder'},default_branch:'trunk',
    template_repository:{full_name:args.repository}}
  const calls=[], envs={}, policies={}, rules=[]
  const permissions={default_workflow_permissions:'read',can_approve_pull_request_reviews:false}
  async function request(url,method,data) {
    assert.ok(url.startsWith('/repos/huzder/demo'))
    const path=url.slice('/repos/huzder/demo'.length)
    if(method!=='GET') calls.push({path,method,data})
    if(!path) return Object.assign(repo,data)
    if(path==='/actions/permissions/workflow') return Object.assign(permissions,data)
    if(path.startsWith('/environments/')) {
      const name=path.split('/')[2]
      if(path.endsWith('policies')) {
        if(method==='POST') policies[name].push(data)
        return {total_count:policies[name].length,branch_policies:policies[name]}
      }
      if(method==='PUT') { policies[name]=[]; envs[name]=data }
      if (!envs[name]) throw Object.assign(Error(),{status:404})
      return envs[name]
    }
    if(path.startsWith('/rulesets?')) return rules
    if(path==='/rulesets' && method==='POST') return rules.push({...data,id:1})
    if(path==='/rulesets/1') return Object.assign(rules[0],data)
    throw Error(path)
  }
  return {request,repo,calls,envs,policies,rules,permissions}
}
const log=()=>{}
test('default is read only',async()=>{
  const f=fixture()
  await setup(f.request,args,log)
  assert.deepEqual(f.calls,[])
})
test('only the owner on main and own template projects',async()=>{
  for(const patch of [{actor:'dev'},{triggering:'dev'},{ref:'refs/heads/tmp'},{repository:'huzder/other'},{target:'../demo'}])
    await assert.rejects(setup(assert.fail,{...args,...patch},log),/Запуск|имя/)
  const f=fixture()
  f.repo.template_repository=null
  await assert.rejects(setup(f.request,{...args,apply:true},log),/шаблон/)
  assert.equal(f.calls.length,0)
})
test('apply twice preserves settings and active stack',async()=>{
  const f=fixture()
  await setup(f.request,{...args,apply:true},log)
  assert.equal(f.repo.allow_merge_commit,false)
  assert.equal(f.repo.allow_rebase_merge,true)
  assert.equal(f.permissions.default_workflow_permissions,'read')
  assert.equal(f.permissions.can_approve_pull_request_reviews,true)
  f.rules[0].conditions.ref_name.include.push('refs/heads/stage/42')
  await setup(f.request,{...args,apply:true},log)
  assert.equal(f.rules.length,1)
  assert.deepEqual(f.rules[0].conditions.ref_name.include,['~DEFAULT_BRANCH','refs/heads/stage/42'])
  for (const name of ['stack-admin','nuget'])
    assert.deepEqual(f.policies[name],[{name:'trunk',type:'branch'}])
})
test('existing environments and denied APIs are reported',async()=>{
  const f=fixture()
  f.envs.nuget={deployment_branch_policy:null}
  await assert.rejects(setup((path,...params)=>{
    if(path.includes('/rulesets')) throw Object.assign(Error(),{status:403})
    return f.request(path,...params)
  },{...args,apply:true},log),/nuget, Rulesets/)
  assert.equal(f.calls.some(c=>c.path.includes('/nuget')),false)
})
