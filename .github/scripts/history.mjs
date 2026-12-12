import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function sha(value) {
  if (!/^[a-f0-9]{40}$/.test(value)) throw Error('Invalid SHA')
  return value
}

export function requireChanges(from,to,cwd=process.cwd()) {
  const changed = execFileSync('git',['diff','--no-renames','--name-only',sha(from),sha(to),'--','.',':(exclude).github/releases/**'],{cwd})
  if (!changed.length) throw Error('Добавьте изменения вне .github/releases/')
}

export function message(text) {
  const [heading,...body] = text.replace(/\r\n/g,'\n').trim().split('\n')
  if (!/^# \S/.test(heading) || /^# Задача #\d+$/.test(heading))
    throw Error('Замените первую строку README на # Заголовок коммита')
  return heading.slice(2).trim() + '\n\n' + body.join('\n').trim()
}

// Build Git objects without checking out or executing task code.
export function history(base, steps, cwd=process.cwd()) {
  const dir = mkdtempSync(join(tmpdir(),'stack-'))
  const env = {...process.env,GIT_INDEX_FILE:join(dir,'index')}
  delete env.STACK_RULES_TOKEN
  delete env.GH_TOKEN
  const git = (...args)=>execFileSync('git',args,{env,cwd,encoding:'utf8'}).trim()
  try {
    let parent = sha(base)
    for (const {revision,notes} of steps) {
      git('read-tree',sha(revision))
      git('restore','--staged','--source='+base,'--','.github/releases')
      const tree = git('write-tree')
      if (tree===git('rev-parse',parent+'^{tree}')) throw Error('Задача не содержит изменений кроме служебных README')
      const date = git('show','-s','--format=%cI',revision)
      for (const role of ['AUTHOR','COMMITTER']) {
        env['GIT_'+role+'_NAME']='github-actions[bot]'
        env['GIT_'+role+'_EMAIL']='41898282+github-actions[bot]@users.noreply.github.com'
        env['GIT_'+role+'_DATE']=date
      }
      parent = git('commit-tree',tree,'-p',parent,'-m',message(notes))
    }
    return parent
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

export function publish(base,steps,branch) {
  const tip = history(base,steps)
  if (!/^release\/\d+$/.test(branch)) throw Error('Invalid release ref')
  const ref = 'refs/heads/'+branch
  const existing = execFileSync('git',['ls-remote','origin',ref],{encoding:'utf8'}).trim()
  if (!existing) execFileSync('git',['push','origin',tip+':'+ref])
  else if (existing.split('\t')[0]!==tip) throw Error('Ветка релиза уже занята')
  return tip
}
