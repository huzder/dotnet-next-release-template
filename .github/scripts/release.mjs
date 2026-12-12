import { managed, ordinary, reviewer } from './review.mjs'
import { releaseTag, lookup, ensureTag, verifyRebase } from './tag.mjs'
import { history, message, publish, requireChanges } from './history.mjs'
import { protect } from './rules.mjs'
import { notePath, template, validate } from './notes.mjs'
import { writeFileSync } from 'node:fs'
import { appendFileSync } from 'node:fs'

const releaseType = 'Next Release'
const marker = '<!-- next-release:v2 -->'

function readPlan(parent) {
  const plan = JSON.parse(parent.body.split('\n')[1].slice(9,-4))
  if (!/^[a-f0-9]{40}$/.test(plan.sha) || !Array.isArray(plan.order) ||
      !plan.order.every(n=>Number.isSafeInteger(n) && n>0)) throw Error('Повреждён план выпуска')
  if (plan.tag!==releaseTag(parent.body)) throw Error("Нельзя изменить исходный тег выпуска")
  return plan
}

export async function prepare(call, event, build=publish) {
  async function optional(path) {
    try { return await call(path) } catch (e) { if (e.status !== 404) throw e }
  }
  const list = path => call(path,'LIST')
  const repo = await call('')
  const base = repo.default_branch
  const issues = (await list('/issues?state=open&sort=created&direction=asc')).filter(i => !i.pull_request)
  const parents = issues.filter(i => i.type?.name===releaseType)
  const permitted = []
  for (const issue of parents) {
    const access = await call('/collaborators/'+encodeURIComponent(issue.user.login)+'/permission')
    if (['admin','write','maintain'].includes(access.permission)) permitted.push(issue)
  }
  if (permitted.length > 1) throw Error('Открыто несколько выпусков Next Release')
  let parent = permitted[0]
  if (!parent) return 'Нет открытого выпуска Next Release от автора с правом записи.'
  if (event?.issue && event.issue.number!==parent.number) return 'Пропуск'
  if (event && !event.issue && (!event.merged || event.head.repo?.id !== repo.id ||
      !event.head.ref.startsWith('task/' + parent.number + '-'))) return 'Пропуск'
  const children = await list('/issues/' + parent.number + '/sub_issues')
  if (children.some(c=>c.repository_url!==repo.url)) throw Error('Подзадача из другого репозитория')
  const body = (parent.body || '').replace(/\r\n/g,'\n')
  const field = body.split(/^### Sub-issues[ \t]*$/m)[1]?.split(/^### |^<!-- links -->/m)[0].trim()
  const order = field ? field.split(/[,\s]+/).map(value=>{
    if (!/^#?[1-9]\d*$/.test(value)) throw Error('Укажите номера задач в формате #12, #8, #15')
    return Number(value.replace('#',''))
  }) : children.map(c=>c.number)
  if (!order.length) throw Error('Нет подзадач. Заполните раздел ### Sub-issues')
  if (order.length>100) throw Error('GitHub допускает до 100 подзадач')
  if (new Set(order).size!==order.length || order.includes(parent.number)) throw Error('Повтор номера или ссылка на сам выпуск')
  const started = body.startsWith(marker)
  const tag = releaseTag(body)
  const plan = started ? readPlan(parent) : {order,tag}
  if (await lookup(call,tag)) throw Error('Тег уже существует: '+tag)
  const draftMarker = marker+'\n<!-- issue:'+parent.number+' -->'
  const releases = await list('/releases')
  let release = releases.find(r=>r.tag_name===tag)
  if (release && (!release.draft || !release.body?.startsWith(draftMarker)))
    throw Error('Проверьте релиз '+tag)
  if (JSON.stringify(order)!==JSON.stringify(plan.order) || children.some(c=>!order.includes(c.number)))
    throw Error('После запуска нельзя менять состав и порядок задач')
  const added = order.filter(n=>!children.some(c=>c.number===n)).map(n=>{
    const task = issues.find(i=>i.number===n && i.type?.name!==releaseType)
    if (!task) throw Error('Нет открытой задачи #'+n+' в этом репозитории')
    return task
  })
  if (!started && children.some(c=>c.state!=='open')) throw Error('В выпуске есть закрытые задачи')
  for (const t of added) {
    const existing = await optional('/issues/' + t.number + '/parent')
    if (existing) throw Error('#' + t.number + ' уже входит в ' + existing.html_url)
  }
  if (!started) {
    plan.sha = (await call('/git/ref/heads/' + base)).object.sha
    parent = await call('/issues/'+parent.number,'PATCH',{
      body:marker+'\n<!--plan '+JSON.stringify(plan)+' -->\n\n'+body
    })
  }
  const id = parent.number
  const branch = 'release/' + id
  const pulls = await list('/pulls?state=all')
  const links = ['[Родительская задача](' + parent.html_url + ')']
  const queue = plan.order.map(n=>[...children,...added].find(t=>t.number===n))
  const steps = []
  const heads = queue.map(t=>'task/' + id + '-' + t.number).concat(branch)
  const ref = '/git/ref/heads/'
  async function ensure(name) {
    if (!await optional(ref + name))
      await call('/git/refs','POST',{ref:'refs/heads/' + name,sha:plan.sha})
  }
  for (const task of added)
    await call('/issues/' + id + '/sub_issues','POST',{sub_issue_id:task.id})
  for (const [index,issue] of [...queue,parent].entries()) {
    const head = heads[index]
    const target = heads[index+1]===branch ? 'stage/'+id : heads[index+1] || base
    const path = '/contents/' + notePath(head)
    let pr = pulls.find(p=>p.head.repo?.id===repo.id && p.head.ref===head)
    if (pr) {
      if (pr.user?.login !== 'github-actions[bot]' || pr.base.ref!==target || !pr.body?.startsWith(marker) ||
          (pr.state==='closed' && !pr.merged_at)) throw Error('Проверьте PR ' + pr.html_url)
    } else {
      if (issue===parent) {
        await protect(call,base,target)
        await build(plan.sha,steps,branch)
      } else {
        if (index===0) await ensure(head)
        else await call(ref + head) // Never recreate a missing branch with lost changes.
        if (target!==base) await ensure(target)
        await protect(call,base,target)
        const content = Buffer.from(template(issue.number)).toString('base64')
        const file = await optional(path + '?ref=' + encodeURIComponent(head))
        if (!file) await call(path,'PUT',{branch:head,message:'Track #' + issue.number,content})
        else if (file.content.replace(/\s/g,'')!==content) throw Error('Конфликт ' + path)
      }
      const refs = issue===parent ? 'Closes #' + id :
        'Refs #' + issue.number + '\n\nRelease #' + id
      pr = await call('/pulls','POST',{head,base:target,draft:true,
        title:('#' + issue.number + ' ' + issue.title).slice(0,240),
        body:marker + '\n\n' + refs + (issue===parent ? '\n\nRebase and merge' : '\n\nЗаполните `' + notePath(head) + '`.')})
    }
    links.push('[#'+issue.number+']('+issue.html_url+') → [PR #'+pr.number+']('+pr.html_url+')')
    if (!pr.merged_at || issue===parent) break
    const notes = await readNotes(call,head,pr.merge_commit_sha)
    steps.push({revision:pr.merge_commit_sha,notes})
    await completeTask(call,issue.number,pr,notes)
  }
  const start = '<!-- links -->', end = '<!-- /links -->'
  const block = start + '\n' + links.join('\n\n') + '\n' + end
  async function sync(path,item) {
    const old = item.body
    const body = old.includes(start) ? old.replace(/<!-- links -->[\s\S]*?<!-- \/links -->/,block) : old + '\n\n' + block
    if (body !== old) await call(path,'PATCH',{body})
  }
  await sync('/issues/' + id,parent)
  if (!release) release = await call('/releases','POST',{draft:true,tag_name:tag,target_commitish:base,name:parent.title,body:draftMarker + '\n\n' + block})
  else await sync('/releases/' + release.id,release)
  return links.join('\n\n') + '\n\n[Черновик релиза](' + release.html_url + ')'
}

async function completeTask(call, number, pr, notes) {
  const path = '/issues/' + number
  const issue = await call(path)
  const start = '<!-- next-release:pr-' + pr.number + ' -->'
  const end = '<!-- /next-release:pr-' + pr.number + ' -->'
  const normalize = text => (text ?? '').replace(/\r\n/g,'\n')
  const block = [start, '## Реализовано в PR #' + pr.number, normalize(notes).trim(), end].join('\n\n')
  const done = item => item.state === 'closed' && item.state_reason === 'completed' &&
    normalize(item.body).includes(block)
  if (done(issue)) return
  const original = normalize(issue.body)
  const body = original.includes(block) ? original : [original,block].filter(Boolean).join('\n\n')
  if (!original.includes(block) && (original.includes(start) || original.includes(end)))
    throw Error('Проверьте изменённый блок README в #' + number)
  if (body.length > 65536) throw Error('Описание #' + number + ' превышает лимит GitHub')
  const saved = await call(path,'PATCH',{body,state:'closed',state_reason:'completed'})
  if (!done(saved)) throw Error('Не удалось подтвердить завершение #' + number)
}

async function readNotes(call,head,sha) {
  if (!sha) throw Error('Нет SHA')
  const file = await call('/contents/' + notePath(head) + '?ref=' + sha)
  const text = Buffer.from(file.content,'base64').toString()
  validate(text)
  message(text)
  return text
}

export async function checkStep(call, pr, repo) {
  const head = pr.head.ref
  notePath(head)
  if (pr.user.login !== 'github-actions[bot]' || pr.head.repo?.id !== repo.id)
    throw Error('PR должен быть создан через Next Release')
  const id = Number(head.split('/')[1].split('-')[0])
  const parent = await call('/issues/' + id)
  if (parent.state !== 'open' || !parent.body.startsWith(marker) || parent.type?.name !== releaseType)
    throw Error('Нет открытого выпуска')
  const plan = readPlan(parent)
  const heads = plan.order.map(n=>'task/'+id+'-'+n).concat('release/'+id)
  const index = heads.indexOf(head)
  const target = index===plan.order.length-1 ? 'stage/'+id : heads[index+1] || repo.default_branch
  if (index < 0 || pr.base.ref !== target)
    throw Error('Неверная ветка стека')
  let from = plan.sha
  if (index > 0 && index < plan.order.length) {
    const prev = await call('/pulls?state=closed&head=' + encodeURIComponent(repo.owner.login+':'+heads[index-1]))
    const previous = prev.find(p=>p.merged_at && p.base.ref===head && p.user.login==='github-actions[bot]' && p.head.repo?.id===repo.id)
    if (!previous) throw Error('Предыдущий PR ещё не слит')
    from = previous.merge_commit_sha
  }
  if (index < heads.length-1 && (await call('/git/ref/heads/'+pr.base.ref)).object.sha !== plan.sha)
    throw Error('Целевая ветка изменена до слияния')
  return from
}

export function packageMetadata(repository,parent,order,steps) {
  const url = repository + '/issues/'
  const changes = steps.map(({notes},i)=>{
    const summary = notes.replace(/<!--[\s\S]*?-->/g,'').split(/^## Что сделано\r?$/m)[1].split(/^## /m)[0]
    return {url:url+order[i],summary:summary.trim().replace(/\s+/g,' ')}
  })
  const description = [parent.title,'Выпуск: '+url+parent.number,'','Что сделано',
    ...changes.map(c=>'- '+c.summary+' — '+c.url)].join('\n')
  if (description.length>4000) throw Error('Описание NuGet превышает 4000 символов. Сократите заголовок или сводки.')
  const readme = ['# '+parent.title, '', '[Выпуск #'+parent.number+']('+url+parent.number+')',
    '', '## Что сделано', '', ...changes.map((c,i)=>'- '+c.summary+' ([#'+order[i]+']('+c.url+'))')].join('\n')
  return {description,readme}
}

async function releaseNotes(call,pr,repo) {
  const id = pr.head.ref.split('/')[1]
  const parent = await call('/issues/'+id)
  const plan = readPlan(parent)
  const steps = []
  for (const [i,n] of plan.order.entries()) {
    const head = 'task/'+id+'-'+n
    const target = i+1===plan.order.length ? 'stage/'+id : 'task/'+id+'-'+plan.order[i+1]
    const closed = await call('/pulls?state=closed&head='+encodeURIComponent(repo.owner.login+':'+head))
    const task = closed.find(p=>p.merged_at && p.base.ref===target && p.user.login==='github-actions[bot]' && p.head.repo?.id===repo.id)
    if (!task) throw Error('Нет завершённого PR для #'+n)
    const revision = task.merge_commit_sha
    steps.push({revision,notes:await readNotes(call,head,revision)})
  }
  if (history(plan.sha,steps)!==pr.head.sha) throw Error('История релиза отличается от проверенных задач')
  const metadata = packageMetadata(repo.html_url,parent,plan.order,steps)
  if (!pr.merged && await lookup(call,plan.tag)) throw Error('Тег уже занят')
  if (pr.merged && pr.base.ref===repo.default_branch) {
    if (pr.user.login!=='github-actions[bot]' || pr.head.repo?.id!==repo.id ||
        pr.head.ref!=='release/'+parent.number) throw Error('Неверный релизный PR')
    const tip = pr.merge_commit_sha
    verifyRebase(plan.sha,pr.head.sha,tip,repo.default_branch,plan.order.length)
    const revision = await ensureTag(call,plan.tag,tip)
    appendFileSync(process.env.GITHUB_OUTPUT,'tagged_sha='+revision+'\n')
    writeFileSync('nuget-release.json',JSON.stringify({...metadata,tag:plan.tag,revision,issue:parent.number,pr:pr.number}))
  }
  return steps.map(s=>s.notes).join('\n\n---\n\n')
}

export async function workflow(github, context, mode) {
  const {pull_request:event,repository,issue} = context.payload
  const api = async (path,method='GET',data) => {
    const url = '/repos/'+repository.full_name+path
    const headers = {}
    if (path.startsWith('/rulesets')) {
      if (!process.env.STACK_RULES_TOKEN) throw Error('Настройте STACK_RULES_TOKEN')
      headers.authorization = 'Bearer '+process.env.STACK_RULES_TOKEN
    }
    if (method==='LIST') return github.paginate('GET '+url,{per_page:100,headers})
    return (await github.request(method+' '+url, {headers,...(data ? {data} : {})})).data
  }
  if (mode==='protect') {
    const repo = await api('')
    await protect(api,repo.default_branch)
    console.log('Защищена ветка '+repo.default_branch+'. Ревьюер @'+reviewer(repo,process.env.MAIN_APPROVER))
    return
  }
  if (event) {
    if (!managed(event,repository)) {
      if (mode==='notes') await ordinary(api,event,repository,process.env.MAIN_APPROVER)
      return
    }
    if (mode==='notes') {
      const from = await checkStep(api,event,repository)
      if (event.head.ref.startsWith('task/')) requireChanges(from,event.head.sha)
    }
    const sha = event.merged ? event.merge_commit_sha : event.head.sha
    writeFileSync('PR-README.md',event.head.ref.startsWith('release/')
      ? await releaseNotes(api,event,repository) : await readNotes(api,event.head.ref,sha))
    if (mode==='notes') {
      appendFileSync(process.env.GITHUB_OUTPUT,'managed=true\n')
      return
    }
  }
  const result = await prepare(api,issue ? {issue} : event)
  console.log(result)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,result + '\n')
}
