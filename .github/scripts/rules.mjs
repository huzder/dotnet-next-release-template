const name = 'Next Release - managed merge checks'
export async function protect(call, base, target) {
  const refs = ['~DEFAULT_BRANCH']
  if (target !== undefined && target !== base) {
    if (!/^(task\/\d+-\d+|stage\/\d+)$/.test(target)) throw Error('Unexpected target')
    refs.push('refs/heads/' + target)
  }
  const settings = {
    name, target:'branch', enforcement:'active', bypass_actors:[],
    conditions:{ref_name:{include:refs,exclude:[]}},
    rules:[
      {type:'pull_request',parameters:{
        allowed_merge_methods:['rebase'], required_approving_review_count:0, dismiss_stale_reviews_on_push:false,
        require_code_owner_review:false, require_last_push_approval:false,
        required_review_thread_resolution:false
      }},
      {type:'required_status_checks',parameters:{
        strict_required_status_checks_policy:true,
        required_status_checks:['Review / PR policy','CI / dotnet test'].map(context=>({context,integration_id:15368}))
      }},
      {type:'required_linear_history'}, {type:'non_fast_forward'}, {type:'deletion'}
    ]
  }
  const matches = (await call('/rulesets?includes_parents=false&per_page=100')).filter(r=>r.name===name)
  if (matches.length>1) throw Error('Несколько правил Next Release')
  const rule = matches[0]
  if (rule && target===undefined) {
    const previous = await call('/rulesets/'+rule.id)
    for (const ref of previous.conditions.ref_name.include)
      if (/^refs\/heads\/(task|stage)\//.test(ref)) refs.push(ref)
  }
  if (rule) await call('/rulesets/'+rule.id,'PUT',settings)
  else await call('/rulesets','POST',settings)
}
