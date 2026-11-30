package com.devhc.aidevmob.dsh

import org.json.JSONArray
import org.json.JSONObject

data class DshQuestionDraft(
    val selected: Set<String> = emptySet(),
    val customText: String = ""
)

/**
 * Holds in-progress mobile question drafts keyed by `callId` and `questionId`, plus any visible
 * interaction submission error so rejected/stale submissions remain visible across polling ticks
 * and Activity configuration changes.
 */
class DshQuestionDraftStore {

    private val draftsByCall = LinkedHashMap<String, LinkedHashMap<String, MutableDraft>>()

    var lastErrorCallId: String? = null
        private set

    var lastErrorMessage: String? = null
        private set

    private class MutableDraft(
        val selected: LinkedHashSet<String> = LinkedHashSet(),
        var customText: String = ""
    )

    fun getDraft(callId: String, questionId: String): DshQuestionDraft {
        val entry = draftsByCall[callId]?.get(questionId)
            ?: return DshQuestionDraft()
        return DshQuestionDraft(
            selected = LinkedHashSet(entry.selected),
            customText = entry.customText
        )
    }

    fun toggleOption(callId: String, question: DshQuestionItem, label: String) {
        val allowedLabels = question.offeredOptions().mapTo(HashSet()) { it.label }
        if (label !in allowedLabels) return

        val entry = ensureDraft(callId, question.id)
        if (question.multiSelect && !question.isApproval) {
            if (!entry.selected.remove(label)) {
                entry.selected.add(label)
            }
        } else {
            if (label in entry.selected) {
                entry.selected.remove(label)
            } else {
                entry.selected.clear()
                entry.selected.add(label)
                entry.customText = ""
            }
        }
    }

    fun selectSingleOption(callId: String, question: DshQuestionItem, label: String) {
        val allowedLabels = question.offeredOptions().mapTo(HashSet()) { it.label }
        if (label !in allowedLabels) return

        val entry = ensureDraft(callId, question.id)
        entry.selected.clear()
        entry.selected.add(label)
        entry.customText = ""
    }

    fun setCustomText(callId: String, question: DshQuestionItem, text: String) {
        if (!question.allowsCustomText) return
        val entry = ensureDraft(callId, question.id)
        entry.customText = text
        if (!question.multiSelect && text.trim().isNotEmpty()) {
            entry.selected.clear()
        }
    }

    fun setError(callId: String?, message: String?) {
        lastErrorCallId = callId?.takeIf { it.isNotBlank() }
        lastErrorMessage = message?.trim()?.takeIf { it.isNotBlank() }
    }

    fun clearError() {
        lastErrorCallId = null
        lastErrorMessage = null
    }

    fun clearCall(callId: String) {
        draftsByCall.remove(callId)
        if (lastErrorCallId == callId) {
            clearError()
        }
    }

    /**
     * Prunes drafts for calls that have already settled, while keeping active calls and any call
     * currently pinned by an in-flight submission or unacknowledged error.
     */
    fun retainActiveCalls(activeCallIds: Set<String>, pinnedCallId: String? = null) {
        val keep = HashSet(activeCallIds)
        pinnedCallId?.takeIf { it.isNotBlank() }?.let(keep::add)
        lastErrorCallId?.takeIf { it.isNotBlank() }?.let(keep::add)
        val iterator = draftsByCall.keys.iterator()
        while (iterator.hasNext()) {
            if (iterator.next() !in keep) {
                iterator.remove()
            }
        }
    }

    /**
     * Validates and builds the complete ordered answer batch for [pending], or returns `null` when
     * one or more questions still require user input.
     */
    fun buildAnswersOrNull(pending: DshPendingQuestion): List<DshQuestionAnswer>? {
        if (pending.questions.isEmpty()) return null
        val answers = ArrayList<DshQuestionAnswer>(pending.questions.size)
        for (q in pending.questions) {
            val draft = getDraft(pending.callId, q.id)
            val offeredSet = q.offeredOptions().mapTo(LinkedHashSet()) { it.label }
            val cleanSelected = draft.selected.filter { it in offeredSet }
            val cleanCustom = if (q.allowsCustomText) {
                draft.customText.trim().takeIf { it.isNotEmpty() }
            } else {
                null
            }

            if (q.isApproval) {
                if (cleanSelected.size != 1 || cleanCustom != null) return null
                answers.add(DshQuestionAnswer(id = q.id, selected = cleanSelected))
                continue
            }

            if (!q.multiSelect && cleanSelected.size > 1) return null
            if (!q.multiSelect && cleanSelected.isNotEmpty() && cleanCustom != null) return null

            val offeredHasChoices = offeredSet.isNotEmpty()
            if (offeredHasChoices && cleanSelected.isEmpty() && cleanCustom == null) {
                return null
            }
            if (!offeredHasChoices && pending.questions.size == 1 && cleanCustom == null) {
                return null
            }

            answers.add(
                DshQuestionAnswer(
                    id = q.id,
                    selected = cleanSelected,
                    custom = cleanCustom
                )
            )
        }
        return answers
    }

    fun toJsonString(): String {
        val root = JSONObject()
        val callsObj = JSONObject()
        for ((callId, qMap) in draftsByCall) {
            val questionsObj = JSONObject()
            for ((qId, draft) in qMap) {
                val selArr = JSONArray()
                for (item in draft.selected) {
                    selArr.put(item)
                }
                questionsObj.put(
                    qId,
                    JSONObject()
                        .put("selected", selArr)
                        .put("customText", draft.customText)
                )
            }
            callsObj.put(callId, questionsObj)
        }
        root.put("calls", callsObj)
        if (!lastErrorCallId.isNullOrBlank()) {
            root.put("lastErrorCallId", lastErrorCallId)
        }
        if (!lastErrorMessage.isNullOrBlank()) {
            root.put("lastErrorMessage", lastErrorMessage)
        }
        return root.toString()
    }

    private fun ensureDraft(callId: String, questionId: String): MutableDraft {
        val callMap = draftsByCall.getOrPut(callId) { LinkedHashMap() }
        return callMap.getOrPut(questionId) { MutableDraft() }
    }

    companion object {
        fun fromJsonString(raw: String?): DshQuestionDraftStore {
            val store = DshQuestionDraftStore()
            if (raw.isNullOrBlank()) return store
            return try {
                val root = JSONObject(raw)
                val callsObj = root.optJSONObject("calls")
                if (callsObj != null) {
                    val callKeys = callsObj.keys()
                    while (callKeys.hasNext()) {
                        val callId = callKeys.next()
                        val qObj = callsObj.optJSONObject(callId) ?: continue
                        val qKeys = qObj.keys()
                        while (qKeys.hasNext()) {
                            val qId = qKeys.next()
                            val dObj = qObj.optJSONObject(qId) ?: continue
                            val entry = store.ensureDraft(callId, qId)
                            val selArr = dObj.optJSONArray("selected") ?: JSONArray()
                            for (i in 0 until selArr.length()) {
                                val label = selArr.optString(i)
                                if (label.isNotEmpty()) entry.selected.add(label)
                            }
                            entry.customText = dObj.optString("customText", "")
                        }
                    }
                }
                store.setError(
                    callId = root.optString("lastErrorCallId").takeIf { it.isNotBlank() },
                    message = root.optString("lastErrorMessage").takeIf { it.isNotBlank() }
                )
                store
            } catch (_: Exception) {
                DshQuestionDraftStore()
            }
        }
    }
}
