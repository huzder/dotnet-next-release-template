import {protect} from './rules.mjs'

const owner = 'huzder'
const template = 'huzder/dotnet-next-release-template'

export async function setup(request, {repository, actor, triggering, ref, target, apply}, log) {
  if (repository !== template || actor !== owner || triggering !== owner || ref !== 'refs/heads/main')
    throw Error('Запуск разрешён только владельцу из main исходного шаблона')
  if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(target) || ['.', '..'].includes(target))
    throw Error('Укажите только имя репозитория без владельца')
  const full = owner + '/' + target
  const api = (path,method='GET',body)=>request('/repos/'+full+path,method,body)
  const repo = await api('')
  if (repo.full_name !== full || repo.owner.login !== owner || repo.archived || repo.fork ||
      (full !== template && repo.template_repository?.full_name !== template))
    throw Error('Нужен исходный шаблон или активный репозиторий huzder, созданный из него')
  const branch = repo.default_branch
  if (!branch || /[*?\[\]]/.test(branch)) throw Error('Нужна основная ветка без шаблонных символов')
  const write = apply === true
  log((write?'Применение':'Предпросмотр')+' — '+full+' ('+branch+')')
  const failures = []
  async function step(name,fn) {
    try { await fn() }
    catch (err) {
      failures.push(name)
      log(name+' — ошибка '+(err.status || 'проверки')+'. Проверьте права, тариф и существующие настройки.')
    }
  }
  await step('Repository',async()=>{
    const wanted = {has_issues:true,allow_rebase_merge:true,allow_squash_merge:false,
      allow_merge_commit:false,delete_branch_on_merge:false}
    if (full===template) wanted.is_template=true
    const changes = Object.fromEntries(Object.entries(wanted).filter(([k,v])=>repo[k]!==v))
    log('Repository — '+(Object.keys(changes).length ? JSON.stringify(changes) : 'готово'))
    if (write && Object.keys(changes).length) {
      const saved = await api('','PATCH',changes)
      if (Object.keys(changes).some(k=>saved[k]!==changes[k])) throw Error()
    }
  })
  await step('Actions',async()=>{
    const path='/actions/permissions/workflow'
    const current=await api(path)
    if (current.can_approve_pull_request_reviews) return log('Actions — готово')
    log('Actions — разрешить создание и одобрение PR. Базовые права GITHUB_TOKEN сохраняются.')
    if (write) {
      await api(path,'PUT',{default_workflow_permissions:current.default_workflow_permissions,
        can_approve_pull_request_reviews:true})
      if (!(await api(path)).can_approve_pull_request_reviews) throw Error()
    }
  })
  for (const name of ['stack-admin','nuget']) await step(name, async()=>{
    const path='/environments/'+name
    const policies=path+'/deployment-branch-policies'
    let env
    try { env=await api(path) } catch (e) { if(e.status!==404) throw e }
    if (!env) {
      log(name+' — создать и ограничить веткой '+branch)
      if (!write) return
      env=await api(path,'PUT',{deployment_branch_policy:{protected_branches:false,custom_branch_policies:true}})
    }
    // Existing approvals, timers and broader policies are never silently rewritten.
    if (!env.deployment_branch_policy?.custom_branch_policies) {
      log(name+' — вручную выберите Selected branches and tags и добавьте только '+branch)
      throw Error()
    }
    const rules=await api(policies)
    if (rules.total_count===0) {
      log(name+' — добавить разрешённую ветку '+branch)
      if (!write) return
      await api(policies,'POST',{name:branch,type:'branch'})
    }
    const check=rules.total_count===0 ? await api(policies) : rules
    if (check.total_count!==1 || check.branch_policies[0].name!==branch ||
        check.branch_policies[0].type!=='branch') {
      log(name+' — проверьте существующие правила вручную, оставьте только ветку '+branch)
      throw Error()
    }
    log(name+' — готово')
  })
  await step('Rulesets',async()=>{
    await protect(async (path,method='GET',data)=>{
      if (method==='GET') return api(path)
      log('Rulesets — '+(method==='POST'?'создать':'обновить')+' '+data.name+
          ' для '+data.conditions.ref_name.include.join(', ')+'. Обязательны Review / PR policy и CI / dotnet test.')
      if (write) return api(path,method,data)
    },branch)
  })
  if (failures.length) throw Error('Не завершены разделы: '+failures.join(', '))
}
