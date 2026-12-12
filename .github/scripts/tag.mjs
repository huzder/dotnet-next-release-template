import { execFileSync, spawnSync } from 'node:child_process'

export function releaseTag(body) {
  const fields = body.replace(/\r\n/g,'\n').split(/^### Release tag[ \t]*$/m)
  const tag = fields[1]?.split(/^### |^<!-- links -->/m)[0].trim()
  if (fields.length!==2 || !tag || tag.startsWith('-') ||
      spawnSync('git',['check-ref-format','refs/tags/'+tag]).status !== 0)
    throw Error('Укажите корректный Release tag, например v1.2.3')
  return tag
}

export async function lookup(call,tag) {
  try {
    return await call('/git/ref/tags/'+tag.split('/').map(encodeURIComponent).join('/'))
  } catch (e) {
    if (e.status!==404) throw e
  }
}

export function verifyRebase(base,source,tip,branch,count,cwd=process.cwd()) {
  if (![base,source,tip].every(v=>/^[a-f0-9]{40}$/.test(v))) throw Error('Неверный SHA')
  const git = (...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  git('merge-base','--is-ancestor',tip,'refs/remotes/origin/'+branch)
  function chain(end) {
    git('merge-base','--is-ancestor',base,end)
    const rows = git('log','--reverse','--format=%T %P',base+'..'+end).split('\n')
    if (rows.length!==count || rows.some(row=>row.split(' ').length!==2))
      throw Error('Ожидалась линейная история по одному коммиту на задачу')
    return rows.map(row=>row.split(' ')[0]).join(',')
  }
  if (chain(source)!==chain(tip)) throw Error('Содержимое коммитов после rebase изменилось')
}

// A lightweight tag is just a reference. Never move an existing tag.
export async function ensureTag(call,tag,sha) {
  const current = await lookup(call,tag)
  const ref = current || await call('/git/refs','POST',{ref:'refs/tags/'+tag,sha})
  if (ref.object.type!=='commit' || ref.object.sha!==sha)
    throw Error('Тег '+tag+' уже занят или не указывает на коммит выпуска')
  return sha
}
