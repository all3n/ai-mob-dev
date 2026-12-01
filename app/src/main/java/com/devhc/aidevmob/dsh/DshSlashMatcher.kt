package com.devhc.aidevmob.dsh

object DshSlashMatcher {

    /**
     * Extracts the active slash token being typed if [input] starts with `/` and has not yet
     * moved into trailing arguments (whitespace after the first token).
     */
    fun queryTokenOrNull(input: String): String? {
        val trimmedStart = input.trimStart()
        if (!trimmedStart.startsWith("/")) return null
        val afterSlash = trimmedStart.substring(1)
        if (afterSlash.any { it.isWhitespace() }) return null
        return afterSlash
    }

    /**
     * Filters and ranks slash commands and skills matching the user's `/` prefix.
     */
    fun filter(input: String, entries: List<DshSlashEntry>): List<DshSlashEntry> {
        val rawQuery = queryTokenOrNull(input) ?: return emptyList()
        val q = rawQuery.trim().lowercase()
        if (q.isEmpty()) return entries

        val prefixMatches = ArrayList<DshSlashEntry>()
        val substringMatches = ArrayList<DshSlashEntry>()

        for (entry in entries) {
            val nameLower = entry.name.lowercase()
            val aliasLowers = entry.aliases.map { it.lowercase() }
            val isPrefix = nameLower.startsWith(q) || aliasLowers.any { it.startsWith(q) }
            if (isPrefix) {
                prefixMatches.add(entry)
                continue
            }
            val isSubstring = nameLower.contains(q) ||
                aliasLowers.any { it.contains(q) } ||
                entry.description.lowercase().contains(q)
            if (isSubstring) {
                substringMatches.add(entry)
            }
        }
        return prefixMatches + substringMatches
    }

    fun replacementText(entry: DshSlashEntry): String {
        return if (entry.executesImmediatelyOnTap) {
            "/${entry.name}"
        } else {
            "/${entry.name} "
        }
    }
}
