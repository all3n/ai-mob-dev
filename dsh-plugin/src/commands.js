export const BUILTIN_COMMAND_ALIASES = {
  '@deepseek-ai/dsh-command-goal': ['目标'],
  '@deepseek-ai/dsh-plan-mode': ['计划'],
  '@deepseek-ai/dsh-command-feedback': ['反馈'],
  '@deepseek-ai/dsh-command-compact': ['压缩'],
  '@deepseek-ai/dsh-permission-presets': ['权限'],
  '@deepseek-ai/dsh-session-log-export': ['导出'],
}

export function aliasesForDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') return []
  const list = BUILTIN_COMMAND_ALIASES[descriptor.definitionId]
  return Array.isArray(list) ? [...list] : []
}

/**
 * Parse a leading `/token` and trailing raw input from a candidate command line.
 */
export function parseSlashInput(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('/')) return null
  const match = /^\/([^\s]+)(.*)$/su.exec(trimmed)
  if (!match) return null
  return {
    token: match[1],
    rawInput: match[2] ?? '',
  }
}

/**
 * Resolve a slash line against effective CommandDescriptors (exact name first, then built-in aliases).
 */
export function resolveSlashCommand(line, descriptors = []) {
  const parsed = parseSlashInput(line)
  if (!parsed || !Array.isArray(descriptors) || descriptors.length === 0) return null

  const exact = descriptors.find(d => d?.name === parsed.token)
  if (exact) {
    return {
      descriptor: exact,
      canonicalLine: `/${exact.name}${parsed.rawInput}`,
    }
  }

  const byAlias = descriptors.find(d => aliasesForDescriptor(d).includes(parsed.token))
  if (byAlias) {
    return {
      descriptor: byAlias,
      canonicalLine: `/${byAlias.name}${parsed.rawInput}`,
    }
  }

  return null
}
