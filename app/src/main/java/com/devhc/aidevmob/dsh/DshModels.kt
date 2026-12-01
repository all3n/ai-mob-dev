package com.devhc.aidevmob.dsh

data class DshProject(
    val id: String,
    val title: String,
    val path: String,
    val sessions: List<DshSessionSummary>
)

data class DshSessionSummary(
    val sessionId: String,
    val workspaceId: String,
    val title: String,
    val cwd: String,
    val createdAt: Long,
    val updatedAt: Long,
    val running: Boolean,
    val pendingApprovalCount: Int,
    val pendingQuestionCount: Int,
    val lastMessagePreview: String
)

data class DshTimelineItem(
    val seq: Int,
    val timestamp: Long,
    val kind: String, // "user_message", "assistant_message", "tool_call", "tool_result", "command", "error"
    val role: String,
    val text: String = "",
    val thinking: String = "",
    val interrupted: Boolean = false,
    val callId: String = "",
    val toolName: String = "",
    val commandName: String = "",
    val arguments: String = "",
    val status: String = "",
    val resultText: String = "",
    val isError: Boolean = false
)

data class DshQueuedMessage(
    val id: String,
    val mode: String, // "queue" | "steer"
    val text: String
)

data class DshPendingApproval(
    val id: String,
    val toolName: String,
    val callId: String?,
    val reason: String?,
    val displayReason: Map<String, String> = emptyMap(),
    val arguments: String = "",
    val createdAt: Long
) {
    fun localizedReason(languageTag: String): String? {
        val normalized = languageTag.trim().lowercase()
        val primary = normalized.substringBefore('-').substringBefore('_')
        displayReason[normalized]?.takeIf { it.isNotBlank() }?.let { return it }
        if (primary.isNotEmpty()) {
            displayReason[primary]?.takeIf { it.isNotBlank() }?.let { return it }
            displayReason.entries.firstOrNull { (k, v) ->
                v.isNotBlank() && k.lowercase().startsWith(primary)
            }?.value?.let { return it }
        }
        displayReason["en"]?.takeIf { it.isNotBlank() }?.let { return it }
        return reason?.takeIf { it.isNotBlank() }
    }
}

data class DshQuestionOption(
    val label: String,
    val description: String = ""
)

data class DshQuestionIntent(
    val kind: String,
    val approve: String? = null,
    val reject: String? = null,
    val always: String? = null,
    val subjectName: String? = null
) {
    val isApproval: Boolean get() = kind == "approval"

    fun declaredApprovalActions(): Set<String> {
        if (!isApproval) return emptySet()
        return linkedSetOf<String>().apply {
            approve?.takeIf { it.isNotBlank() }?.let(::add)
            always?.takeIf { it.isNotBlank() }?.let(::add)
            reject?.takeIf { it.isNotBlank() }?.let(::add)
        }
    }
}

data class DshQuestionItem(
    val id: String,
    val header: String = "",
    val question: String,
    val detail: String = "",
    val multiSelect: Boolean = false,
    val options: List<DshQuestionOption> = emptyList(),
    val intent: DshQuestionIntent? = null
) {
    val isApproval: Boolean get() = intent?.isApproval == true

    val allowsCustomText: Boolean get() = !isApproval

    /**
     * Options offered in the mobile form. For approval-intent questions, strictly restrict to the
     * caller's declared approval actions (`approve`, `always`, `reject`).
     */
    fun offeredOptions(): List<DshQuestionOption> {
        val declared = intent?.declaredApprovalActions().orEmpty()
        if (!isApproval || declared.isEmpty()) return options
        val filtered = options.filter { it.label in declared }
        if (filtered.isNotEmpty()) return filtered
        return declared.map { DshQuestionOption(label = it) }
    }
}

data class DshPendingQuestion(
    val callId: String,
    val questions: List<DshQuestionItem>,
    val createdAt: Long = 0L,
    val state: String = "open"
)

data class DshQuestionAnswer(
    val id: String,
    val selected: List<String>,
    val custom: String? = null
)

data class DshActiveStream(
    val text: String,
    val thinking: String,
    val updatedAt: Long
)

data class DshPlanModeState(
    val available: Boolean = false,
    val active: Boolean = false,
    val pending: Boolean = false
)

data class DshPermissionOption(
    val value: String,
    val name: String,
    val description: String = ""
)

data class DshPermissionCatalog(
    val options: List<DshPermissionOption>,
    val defaultPreset: String,
    val currentValue: String
)

data class DshSlashEntry(
    val kind: String, // "command" | "skill"
    val name: String,
    val aliases: List<String> = emptyList(),
    val description: String = "",
    val inputHint: String? = null
) {
    val isCommand: Boolean get() = kind == "command"
    val executesImmediatelyOnTap: Boolean get() = isCommand && inputHint.isNullOrBlank()
}

data class DshSessionCapabilities(
    val commands: List<DshSlashEntry>,
    val skills: List<DshSlashEntry>,
    val permissionCatalog: DshPermissionCatalog?,
    val planMode: DshPlanModeState
) {
    fun allSlashEntries(): List<DshSlashEntry> = commands + skills
}

data class DshCommandExecutionResult(
    val commandId: String,
    val commandName: String,
    val isError: Boolean,
    val text: String
)

data class DshModeUpdateResult(
    val permissionPreset: String?,
    val planMode: DshPlanModeState,
    val planOutcome: String? = null
)

data class DshSessionDetail(
    val sessionId: String,
    val title: String,
    val cwd: String,
    val createdAt: Long,
    val updatedAt: Long,
    val running: Boolean,
    val cursor: Int,
    val permissionPreset: String? = null,
    val planMode: DshPlanModeState = DshPlanModeState(),
    val items: List<DshTimelineItem>,
    val activeStream: DshActiveStream?,
    val queue: List<DshQueuedMessage>,
    val pendingApprovals: List<DshPendingApproval>,
    val pendingQuestions: List<DshPendingQuestion>
)
