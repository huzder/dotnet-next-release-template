import {prepare as run,checkStep} from './.github/scripts/release.mjs'
import assert from 'node:assert/strict'
import {template,validate} from './.github/scripts/notes.mjs'
import test from 'node:test'

const prepare=(call,event)=>run(call,event,(_base,steps,branch)=>{
  assert.ok(steps.length)
  assert.equal(branch,'release/500')
})

function fixture(count) {
  const tasks = Array.from({length:count},(_,i)=>({id:i+1,number:i+1,title:'task',state:'open',labels:[]}))
  const issues = [...tasks,{labels:[]},{...tasks[0],pull_request:{}}]
  issues.push({number:500,title:'Версия 1',user:{login:'dev'},type:{name:'Next Release'},state:'open',
    body:'### Release tag\n\nv1.2.3\n\n### Sub-issues\n\n'+tasks.map(t=>'#'+t.number).join(', ')+'\n\n### Цель выпуска\n\nСохранить текст'})
  const rules=[]
  const pulls=[], children=[], releases=[], refs={'/git/ref/heads/main':{object:{sha:'a'.repeat(40)}}}
  async function call(url,method='GET',data) {
    const path=url.split('?')[0]
    if(path==='/rulesets' && method==='GET') return rules
    if(path==='/rulesets' && method==='POST') return rules.push({...data,id:10})
    if(path==='/rulesets/10' && method==='PUT') return Object.assign(rules[0],data)
    if (!path) return {id:1,default_branch:'main'}
    if (path==='/collaborators/dev/permission') return {permission:'write'}
    if (/^\/issues\/\d+$/.test(path) && path!=='/issues/500') {
      return structuredClone(Object.assign(tasks[Number(path.split('/')[2])-1],data))
    }
    if (method==='PATCH') {
      if(path==='/issues/500') return Object.assign(issues.at(-1),data)
      Object.assign([...pulls,...releases].find(x=>x.url===path),data)
      return {}
    }
    if (method==='GET' || method==='LIST') {
      if (path.endsWith('/sub_issues')) return children
      if (url.includes('?ref=merged')) return {content:Buffer.from(template(1).replace('# Задача #1','# Реализация').replaceAll('<!-- Заполните раздел -->','Описание')).toString('base64')}
      if (refs[path]) return refs[path]
      const rows={'/issues':issues.filter(i=>i.state!=='closed'),'/pulls':pulls,'/releases':releases}[path]
      if (rows) return structuredClone(rows)
      throw Object.assign(Error(path),{status:404})
    }
    if(path.endsWith('/sub_issues')) return children.push(tasks[data.sub_issue_id-1])
    if(path==='/git/refs') return refs['/git/'+data.ref.replace('refs/','ref/')]={object:{sha:data.sha}}
    if(path.startsWith('/contents/')) return {}
    if(path==='/pulls') {
      const number=600+pulls.length
      const pr={...data,user:{login:'github-actions[bot]'},number,url:path+'/'+number,head:{repo:{id:1},ref:data.head},base:{ref:data.base}}
      pulls.push(pr)
      return structuredClone(pr)
    }
    if(path==='/releases') return releases[releases.push({...data,id:1,url:path+'/1'})-1]
    throw Error(path)
  }
  return {rules,call,issues,pulls,children,releases}
}
test('four tasks and retry',async()=>{
  const f=fixture(4)
  f.issues[0].body='Исходная задача'
  await prepare(f.call)
  await prepare(f.call)
  assert.equal(f.children.length,4)
  assert.equal(f.releases.length,1)
  assert.ok(f.releases[0].draft)
  assert.equal(f.releases[0].tag_name,'v1.2.3')
  for (const [i,target] of ['task/500-2','task/500-3','task/500-4','stage/500','main'].entries()) {
    assert.equal(f.pulls.length,i+1)
    assert.equal(f.children.filter(t=>t.state==='closed').length,i)
    const current=f.pulls[i]
    assert.equal(current.base.ref,target)
    assert.equal(f.rules.length,1)
    assert.deepEqual(f.rules[0].conditions.ref_name.include,i===4?['~DEFAULT_BRANCH']:['~DEFAULT_BRANCH','refs/heads/'+target])
    assert.deepEqual(f.rules[0].rules[1].parameters.required_status_checks.map(x=>x.context),['Review / PR policy','CI / dotnet test'])
    assert.equal(current.head.ref,i===4?'release/500':'task/500-'+(i+1))
    assert.ok(current.draft)
    current.state='closed'
    await prepare(f.call,{...current,merged:false})
    assert.equal(f.pulls.length,i+1)
    await assert.rejects(prepare(f.call),/Проверьте PR/)
    Object.assign(current,{merged:true,merged_at:'today',merge_commit_sha:'merged'+i})
    await prepare(f.call,current)
    await prepare(f.call,current)
  }
  assert.equal(f.pulls.length,5)
  assert.equal(f.pulls[4].body.match(/Closes #/g).length,1)
  assert.ok(f.children[0].body.startsWith('Исходная задача'))
  f.children.forEach((t,i)=>{
    assert.equal(t.state_reason,'completed')
    assert.equal(t.body.match(/Реализовано в PR/g).length,1)
    assert.ok(t.body.includes('PR #'+(600+i)))
    assert.match(t.body,/Почему так\n\nОписание/)
  })
})
test('empty notes fail',()=>assert.throws(()=>validate(template(1)),/Что сделано/))
test('missing rationale fails',()=>assert.throws(()=>validate(template(1).replace('<!-- Заполните раздел -->','Первое').replace('<!-- Заполните раздел -->','Второе')),/Почему так/))
test('empty',async()=>assert.rejects(prepare(fixture(0).call),/Нет подзадач/))
test('pagination and limit',async()=>await assert.rejects(prepare(fixture(101).call),/100/))
test('parent conflict',async()=>{
  const f=fixture(1)
  await assert.rejects(prepare((url,...args)=>url.endsWith('/parent')?{}:f.call(url,...args)),/уже входит/)
  assert.equal(f.issues.length,4)
})
test('reject manual and premature PRs',async()=>{
  const f=fixture(4)
  await prepare(f.call)
  const pr=f.pulls[0], repo={id:1,owner:{login:'test'}}
  const call=path=>path==='/issues/500'?{...f.issues.at(-1),state:'open'}:f.call(path)
  await checkStep(call,pr,repo)
  await assert.rejects(checkStep(call,{...pr,user:{login:'manual'}},repo),/Next Release/)
  await assert.rejects(checkStep(call,{...pr,head:{...pr.head,ref:'task/500-2'},base:{ref:'task/500-3'}},repo),/Предыдущий/)
})
test('incomplete issue update blocks release until retry',async()=>{
  const f=fixture(1)
  await prepare(f.call)
  const pr=Object.assign(f.pulls[0],{state:'closed',merged:true,merged_at:'today',merge_commit_sha:'merged0'})
  const fail=(path,method,data)=>path==='/issues/1' && method==='PATCH'?{state:'open'}:f.call(path,method,data)
  await assert.rejects(prepare(fail,pr),/подтвердить завершение/)
  assert.equal(f.pulls.length,1)
  await prepare(f.call)
  assert.equal(f.children[0].state,'closed')
  assert.equal(f.pulls.length,2)
})
test('no PR when branch checks cannot be enforced',async()=>{
  const f=fixture(1)
  await assert.rejects(prepare((path,...args)=>{
    if(path==='/rulesets') throw Error('Forbidden')
    return f.call(path,...args)
  }),/Forbidden/)
  assert.equal(f.pulls.length,0)
})

import { history, message, requireChanges } from './.github/scripts/history.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('three tasks become exactly three linear commits without task READMEs',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'stack-test-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  git('init','-q','-b','master')
  git('config','user.name','Developer')
  git('config','user.email','dev@example.org')
  writeFileSync(join(cwd,'README.md'),'Project')
  git('add','.')
  git('commit','-qm','initial')
  const base=git('rev-parse','HEAD')
  git('switch','-qc','work')
  const steps=[]
  for (const n of [1,2,3]) {
    const notes=template(n).replace('# Задача #'+n,'# Изменение '+n).replaceAll('<!-- Заполните раздел -->','Обоснование '+n)
    const dir=join(cwd,'.github/releases/42/'+n)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'README.md'),notes)
    git('add','.')
    git('commit','-qm','docs')
    const revision=git('rev-parse','HEAD')
    const prior = steps.at(-1)?.revision ?? base
    assert.throws(()=>requireChanges(prior,revision,cwd),/Добавьте/)
    assert.throws(()=>history(base,[...steps,{revision,notes}],cwd),/не содержит изменений/)
    writeFileSync(join(cwd,'code.cs'),'// '+n)
    git('add','.')
    git('commit','-qm','work in progress')
    requireChanges(prior,git('rev-parse','HEAD'),cwd)
    steps.push({revision:git('rev-parse','HEAD'),notes})
  }
  const tip=history(base,steps,cwd)
  assert.equal(history(base,steps,cwd),tip)
  git('branch','release/42',tip)
  git('switch','-q','release/42')
  git('rebase','--force-rebase','master')
  git('switch','-q','master')
  git('rebase','--force-rebase','release/42')
  git('update-ref','refs/remotes/origin/master','HEAD')
  const final=git('rev-parse','HEAD')
  verifyRebase(base,tip,final,'master',3,cwd)
  assert.throws(()=>verifyRebase(base,tip,final,'master',2,cwd),/линейная/)
  git('tag','v1.2.3',final)
  assert.equal(git('rev-parse','v1.2.3'),final)
  const range=base+'..master'
  assert.equal(git('rev-list','--count',range),'3')
  assert.equal(git('rev-list','--merges',range),'')
  const commits=git('rev-list','--reverse',range).split('\n')
  commits.forEach((sha,i)=>{
    assert.equal(git('show','-s','--format=%B',sha),message(steps[i].notes))
    assert.equal(git('ls-tree','-r','--name-only',sha),'README.md\ncode.cs')
    assert.equal(git('show',sha+':code.cs'),'// '+(i+1))
  })
})

test('typed form preserves manual order and parent body without labels',async()=>{
  const f=fixture(4)
  const parent=f.issues.at(-1)
  parent.body='### Release tag\n\nv1.2.3\n\n### Sub-issues\r\n\r\n#3, #1\r\n#2\r\n\r\n### Цель выпуска\r\nСохранить #4'
  await prepare(f.call,{issue:parent})
  await prepare(f.call,{issue:parent})
  assert.deepEqual(f.children.map(c=>c.number),[3,1,2])
  assert.equal(f.pulls.length,1)
  assert.equal(f.pulls[0].head.ref,'task/500-3')
  assert.equal(f.pulls[0].base.ref,'task/500-1')
  assert.match(parent.body,/Сохранить #4/)
  parent.body=parent.body.replace('#3, #1','#1, #3')
  await assert.rejects(prepare(f.call),/нельзя менять/)
})
test('ordinary issue and untrusted author cannot start release',async()=>{
  const f=fixture(2)
  const parent=f.issues.at(-1)
  parent.type=null
  await prepare(f.call,{issue:parent})
  parent.type={name:'Next Release'}
  await prepare((path,...args)=>path.includes('/permission')?{permission:'read'}:f.call(path,...args),{issue:parent})
  assert.equal(f.pulls.length,0)
})
test('validation happens before changes',async()=>{
  for(const value of ['#1,#1','#500','#1,#34','abc']) {
    const f=fixture(2)
    f.issues.at(-1).body='### Release tag\n\nv1.2.3\n\n### Sub-issues\n'+value
    await assert.rejects(prepare(f.call))
    assert.equal(f.children.length,0)
    assert.equal(f.pulls.length,0)
  }
})
test('existing native children are reused',async()=>{
  const f=fixture(2)
  f.children.push(f.issues[1],f.issues[0])
  f.issues.at(-1).body='Мой выпуск\n### Release tag\nv1.2.3'
  await prepare(f.call)
  assert.equal(f.pulls[0].head.ref,'task/500-2')
  assert.equal(f.children.length,2)
})

import {packageMetadata} from './.github/scripts/release.mjs'
test('NuGet description uses issue order and only public change summaries',()=>{
  const repo='https://github.com/example/demo'
  const parent={title:'Release 1.0.0',number:42}
  const steps=['Поиск','Регистрация'].map(summary=>({notes:'# Title\r\n## Что сделано\r\n'+summary+'\r\n## Как реализовано\r\nВнутренние детали'}))
  const result=packageMetadata(repo,parent,[12,8],steps)
  assert.equal(result.description,'Release 1.0.0\nВыпуск: '+repo+'/issues/42\n\nЧто сделано\n- Поиск — '+repo+'/issues/12\n- Регистрация — '+repo+'/issues/8')
  assert.throws(()=>packageMetadata(repo,{...parent,title:'x'.repeat(4000)},[12,8],steps),/4000/)
})

import { releaseTag, ensureTag, verifyRebase } from './.github/scripts/tag.mjs'
test('release tag is required, valid and frozen at creation',async()=>{
  for (const value of ['', 'bad tag','a..b','v1.lock','a//b','a:b','v1~2'])
    assert.throws(()=>releaseTag('### Release tag\n'+value),/Release tag/)
  const f=fixture(1)
  await prepare(f.call)
  f.issues.at(-1).body=f.issues.at(-1).body.replace(/v1\.2\.3$/m,'v2.0.0')
  await assert.rejects(prepare(f.call),/исходный тег/)
})
test('lightweight tag is created once and cannot be moved',async()=>{
  const calls=[]
  let current
  const api=async(path,method,data)=>{
    if (method==='POST') {
      calls.push([path,data])
      return current={object:{type:'commit',sha:data.sha}}
    }
    if (!current) throw Object.assign(Error(),{status:404})
    return current
  }
  const sha='a'.repeat(40)
  await ensureTag(api,'v1.2.3',sha)
  await ensureTag(api,'v1.2.3',sha)
  await assert.rejects(ensureTag(api,'v1.2.3','b'.repeat(40)),/занят/)
  assert.deepEqual(calls,[['/git/refs',{ref:'refs/tags/v1.2.3',sha}]])
})

import {managed,ordinary,reviewer} from './.github/scripts/review.mjs'
import {protect} from './.github/scripts/rules.mjs'
const personal={id:9,owner:{type:'User',login:'Owner'},default_branch:'main'}
const regular={number:123,user:{login:'dev'},base:{ref:'main'},head:{repo:{id:9},ref:'release/42',sha:'latest'}}
const approval={user:{login:'owner'},commit_id:'latest',state:'APPROVED'}
test('ordinary PR needs the specific owner on current revision',async()=>{
  for (const rows of [[],[{...approval,user:{login:'other'}}],[{...approval,commit_id:'old'}],
    [approval,{...approval,state:'CHANGES_REQUESTED'}],[{...approval,state:'DISMISSED'}]]) {
    await assert.rejects(ordinary(()=>rows,regular,personal),/Approve/)
  }
  await ordinary(()=>[approval,{...approval,state:'COMMENTED'}],regular,personal)
  await ordinary(()=>[...Array(100).fill({}),approval],regular,personal)
})
test('owner authorship and organization configuration',async()=>{
  await ordinary(assert.fail,{...regular,user:{login:'OWNER'}},personal)
  const org={...personal,owner:{type:'Organization',login:'org'}}
  assert.throws(()=>reviewer(org),/MAIN_APPROVER/)
  await ordinary(()=>[approval],regular,org,'Owner')
  await assert.rejects(ordinary(()=>[approval],regular,org,'different'),/Approve/)
})
test('human release-like branch is ordinary and cannot enter the stack',async()=>{
  assert.equal(managed(regular,personal),false)
  assert.equal(managed({...regular,user:{login:'github-actions[bot]'}},personal),true)
  await assert.rejects(ordinary(()=>[approval],{...regular,base:{ref:'stage/1'}},personal),/стек/)
})
test('protection before first release and during stack',async()=>{
  let settings
  const call=(path,method,data)=>{
    if (method) { settings=data; return }
    if (path.endsWith('/7')) return settings
    return settings?[{name:settings.name,id:7}]:[]
  }
  await protect(call,'main')
  assert.deepEqual(settings.conditions.ref_name.include,['~DEFAULT_BRANCH'])
  assert.deepEqual(settings.bypass_actors,[])
  assert.equal(settings.enforcement,'active')
  assert.deepEqual(settings.rules[0].parameters.allowed_merge_methods,['rebase'])
  assert.deepEqual(settings.rules.map(r=>r.type),['pull_request','required_status_checks','required_linear_history','non_fast_forward','deletion'])
  await protect(call,'main','stage/42')
  await protect(call,'main')
  assert.deepEqual(settings.conditions.ref_name.include,['~DEFAULT_BRANCH','refs/heads/stage/42'])
})

import {workflow} from './.github/scripts/release.mjs'
import {waitForNugetPackage,createNugetNuspecUrl} from './.github/vendor/link-foundation/wait-for-nuget.mjs'
test('Link Foundation waits for the exact version and stops when indexed',async()=>{
  const config={packageId:'Demo.Library',version:'1.2.0-Preview'}
  assert.equal(createNugetNuspecUrl(config),'https://api.nuget.org/v3-flatcontainer/demo.library/1.2.0-preview/demo.library.nuspec')
  let attempts=0
  const opts={...config,maxAttempts:3,sleepFn:async()=>{},stdout:()=>{},
    checkAvailability:async()=>({available:++attempts===2})}
  assert.equal(await waitForNugetPackage(opts),true)
  assert.equal(attempts,2)
  assert.equal(await waitForNugetPackage(opts),false)
  assert.equal(attempts,5)
})
test('Actions Octokit paginates ordinary reviews',async()=>{
  const repo={...personal,full_name:'test/project'}
  const github={paginate:async(route,options)=>{
    assert.equal(route,'GET /repos/test/project/pulls/123/reviews')
    assert.equal(options.per_page,100)
    return [approval]
  }}
  await workflow(github,{payload:{repository:repo,pull_request:regular}},'notes')
})
