export function reviewer(repo, configured) {
  const login = configured?.trim() || (repo.owner.type === 'User' ? repo.owner.login : '')
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(login))
    throw Error('Задайте MAIN_APPROVER — логин владельца без @ в переменных Actions')
  return login.toLowerCase()
}

export function managed(pr,repo) {
  return pr.user.login === 'github-actions[bot]' && pr.head.repo?.id === repo.id &&
    /^(task\/\d+-\d+|release\/\d+)$/.test(pr.head.ref)
}

export async function ordinary(call,pr,repo,configured) {
  if (pr.base.ref !== repo.default_branch) throw Error('Только стек может менять промежуточную цель')
  const owner = reviewer(repo,configured)
  if (pr.user.login.toLowerCase() === owner) return
  const reviews = await call('/pulls/'+pr.number+'/reviews','LIST')
  const decision = reviews.findLast(review=>review.user?.login.toLowerCase()===owner &&
    ['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state))
  if (decision?.state!=='APPROVED' || decision.commit_id!==pr.head.sha)
    throw Error('Требуется Approve от @'+owner+' для текущего коммита')
}
