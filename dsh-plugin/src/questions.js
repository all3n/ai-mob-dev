export function interactionError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode })
}

export function validateAnswers(questions, answers) {
  if (!Array.isArray(answers) || answers.length !== questions.length) {
    throw interactionError('Answer every question exactly once')
  }
  const seen = new Set()
  return answers.map(answer => {
    const question = questions.find(item => item.id === answer?.id)
    if (!question || seen.has(answer.id)) throw interactionError('Unknown or duplicate question id')
    seen.add(answer.id)
    if (!Array.isArray(answer.selected) || answer.selected.some(value => typeof value !== 'string')) {
      throw interactionError('selected must be an array of option labels')
    }
    const selected = answer.selected
    const labels = new Set((question.options ?? []).map(option => option.label))
    if (new Set(selected).size !== selected.length || selected.some(value => !labels.has(value))) {
      throw interactionError('Select only offered options, without duplicates')
    }
    if (!question.multiSelect && selected.length > 1) throw interactionError('This question is single-select')
    if (answer.custom !== undefined && typeof answer.custom !== 'string') {
      throw interactionError('custom must be text')
    }
    const custom = answer.custom?.trim()
    if (!question.multiSelect && selected.length > 0 && custom) {
      throw interactionError('Choose an option or supply custom text for a single-select question')
    }
    if (question.intent?.kind === 'approval') {
      const declared = new Set(
        [question.intent.approve, question.intent.reject, question.intent.always].filter(
          value => typeof value === 'string' && value.length > 0
        )
      )
      if (selected.length !== 1 || custom || (declared.size > 0 && !declared.has(selected[0]))) {
        throw interactionError('Approval requires exactly one offered action and no custom text')
      }
    }
    return { id: answer.id, selected: [...selected], ...(custom ? { custom } : {}) }
  })
}
