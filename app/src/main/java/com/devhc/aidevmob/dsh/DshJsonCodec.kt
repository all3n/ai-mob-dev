package com.devhc.aidevmob.dsh

import org.json.JSONArray
import org.json.JSONObject

object DshJsonCodec {

    fun parseProjects(obj: JSONObject): List<DshProject> {
        val projectsArr = obj.optJSONArray("projects") ?: JSONArray()
        val projects = ArrayList<DshProject>(projectsArr.length())
        for (i in 0 until projectsArr.length()) {
            val pObj = projectsArr.optJSONObject(i) ?: continue
            val sessionsArr = pObj.optJSONArray("sessions") ?: JSONArray()
            val sessions = ArrayList<DshSessionSummary>(sessionsArr.length())
            for (j in 0 until sessionsArr.length()) {
                val sObj = sessionsArr.optJSONObject(j) ?: continue
                sessions.add(
                    DshSessionSummary(
                        sessionId = sObj.optString("sessionId"),
                        workspaceId = sObj.optString("workspaceId"),
                        title = sObj.optString("title", "New Session"),
                        cwd = sObj.optString("cwd"),
                        createdAt = sObj.optLong("createdAt", 0L),
                        updatedAt = sObj.optLong("updatedAt", 0L),
                        running = sObj.optBoolean("running", false),
                        pendingApprovalCount = sObj.optInt("pendingApprovalCount", 0),
                        pendingQuestionCount = sObj.optInt("pendingQuestionCount", 0),
                        lastMessagePreview = sObj.optString("lastMessagePreview", "")
                    )
                )
            }
            projects.add(
                DshProject(
                    id = pObj.optString("id"),
                    title = pObj.optString("title", "Project"),
                    path = pObj.optString("path"),
                    sessions = sessions
                )
            )
        }
        return projects
    }

    fun parseSessionDetail(fallbackSessionId: String, obj: JSONObject): DshSessionDetail {
        val sObj = obj.optJSONObject("session") ?: JSONObject()

        val itemsArr = obj.optJSONArray("items") ?: JSONArray()
        val items = ArrayList<DshTimelineItem>(itemsArr.length())
        for (i in 0 until itemsArr.length()) {
            val itemObj = itemsArr.optJSONObject(i) ?: continue
            items.add(
                DshTimelineItem(
                    seq = itemObj.optInt("seq", i),
                    timestamp = itemObj.optLong("timestamp", 0L),
                    kind = itemObj.optString("kind", "assistant_message"),
                    role = itemObj.optString("role", "assistant"),
                    text = itemObj.optString("text", ""),
                    thinking = itemObj.optString("thinking", ""),
                    interrupted = itemObj.optBoolean("interrupted", false),
                    callId = itemObj.optString("callId", ""),
                    toolName = itemObj.optString("toolName", ""),
                    arguments = itemObj.optString("arguments", ""),
                    status = itemObj.optString("status", ""),
                    resultText = itemObj.optString("resultText", ""),
                    isError = itemObj.optBoolean("isError", false)
                )
            )
        }

        val streamObj = obj.optJSONObject("activeStream")
        val activeStream = if (streamObj != null) {
            DshActiveStream(
                text = streamObj.optString("text", ""),
                thinking = streamObj.optString("thinking", ""),
                updatedAt = streamObj.optLong("updatedAt", 0L)
            )
        } else {
            null
        }

        val queueArr = obj.optJSONArray("queue") ?: JSONArray()
        val queue = ArrayList<DshQueuedMessage>(queueArr.length())
        for (i in 0 until queueArr.length()) {
            val qObj = queueArr.optJSONObject(i) ?: continue
            queue.add(
                DshQueuedMessage(
                    id = qObj.optString("id"),
                    mode = qObj.optString("mode", "queue"),
                    text = qObj.optString("text")
                )
            )
        }

        val approvalsArr = obj.optJSONArray("pendingApprovals") ?: JSONArray()
        val approvals = ArrayList<DshPendingApproval>(approvalsArr.length())
        for (i in 0 until approvalsArr.length()) {
            val aObj = approvalsArr.optJSONObject(i) ?: continue
            approvals.add(
                DshPendingApproval(
                    id = aObj.optString("id"),
                    toolName = aObj.optString("toolName", "tool"),
                    callId = aObj.optString("callId").takeIf { it.isNotBlank() },
                    reason = aObj.optString("reason").takeIf { it.isNotBlank() },
                    createdAt = aObj.optLong("createdAt", 0L)
                )
            )
        }

        val questionsArr = obj.optJSONArray("pendingQuestions") ?: JSONArray()
        val questions = ArrayList<DshPendingQuestion>(questionsArr.length())
        for (i in 0 until questionsArr.length()) {
            val pqObj = questionsArr.optJSONObject(i) ?: continue
            val qItemsArr = pqObj.optJSONArray("questions") ?: JSONArray()
            val qItems = ArrayList<DshQuestionItem>(qItemsArr.length())
            for (j in 0 until qItemsArr.length()) {
                val qiObj = qItemsArr.optJSONObject(j) ?: continue
                val optsArr = qiObj.optJSONArray("options") ?: JSONArray()
                val opts = ArrayList<DshQuestionOption>(optsArr.length())
                for (k in 0 until optsArr.length()) {
                    val optObj = optsArr.optJSONObject(k) ?: continue
                    opts.add(
                        DshQuestionOption(
                            label = optObj.optString("label"),
                            description = optObj.optString("description", "")
                        )
                    )
                }
                val intentObj = qiObj.optJSONObject("intent")
                val intent = if (intentObj != null && intentObj.optString("kind").isNotBlank()) {
                    DshQuestionIntent(
                        kind = intentObj.optString("kind"),
                        approve = intentObj.optString("approve").takeIf { it.isNotBlank() },
                        reject = intentObj.optString("reject").takeIf { it.isNotBlank() },
                        always = intentObj.optString("always").takeIf { it.isNotBlank() },
                        subjectName = intentObj.optJSONObject("subject")
                            ?.optString("name")
                            ?.takeIf { it.isNotBlank() }
                    )
                } else {
                    null
                }

                qItems.add(
                    DshQuestionItem(
                        id = qiObj.optString("id", "q$j"),
                        header = qiObj.optString("header", ""),
                        question = qiObj.optString("question", ""),
                        detail = qiObj.optString("detail", ""),
                        multiSelect = qiObj.optBoolean("multiSelect", false),
                        options = opts,
                        intent = intent
                    )
                )
            }
            questions.add(
                DshPendingQuestion(
                    callId = pqObj.optString("callId"),
                    questions = qItems,
                    createdAt = pqObj.optLong("createdAt", 0L),
                    state = pqObj.optString("state", "open").ifBlank { "open" }
                )
            )
        }

        return DshSessionDetail(
            sessionId = sObj.optString("sessionId", fallbackSessionId),
            title = sObj.optString("title", "Session"),
            cwd = sObj.optString("cwd", ""),
            createdAt = sObj.optLong("createdAt", 0L),
            updatedAt = sObj.optLong("updatedAt", 0L),
            running = sObj.optBoolean("running", false),
            cursor = sObj.optInt("cursor", -1),
            items = items,
            activeStream = activeStream,
            queue = queue,
            pendingApprovals = approvals,
            pendingQuestions = questions
        )
    }

    fun encodeQuestionAnswerRequest(callId: String, answers: List<DshQuestionAnswer>): JSONObject {
        val arr = JSONArray()
        for (ans in answers) {
            val selectedArr = JSONArray()
            for (label in ans.selected) {
                selectedArr.put(label)
            }
            val item = JSONObject()
                .put("id", ans.id)
                .put("selected", selectedArr)
            val customTrimmed = ans.custom?.trim()
            if (!customTrimmed.isNullOrEmpty()) {
                item.put("custom", customTrimmed)
            }
            arr.put(item)
        }
        return JSONObject()
            .put("callId", callId)
            .put("answers", arr)
    }
}
