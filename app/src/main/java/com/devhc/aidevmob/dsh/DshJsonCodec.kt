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

    fun parseGatewayHealth(obj: JSONObject): DshGatewayHealth {
        val backends = LinkedHashMap<String, DshBackendStatus>()
        val backendsObj = obj.optJSONObject("backends")
        if (backendsObj != null) {
            val keys = backendsObj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val item = backendsObj.optJSONObject(key) ?: continue
                backends[key] = DshBackendStatus(
                    id = key,
                    url = item.optString("url", ""),
                    available = item.optBoolean("available", false),
                    service = item.optString("service", ""),
                    version = item.optString("version", "")
                )
            }
        }
        val priority = ArrayList<String>()
        val priorityArr = obj.optJSONArray("autoPriority")
        if (priorityArr != null) {
            for (i in 0 until priorityArr.length()) {
                val value = priorityArr.optString(i)
                if (value.isNotBlank()) priority.add(DshBackend.normalize(value))
            }
        }
        val resolvedRaw = obj.optString("resolvedBackend", "")
        val resolved = resolvedRaw
            .takeIf { it.isNotBlank() && it != "null" }
            ?.let { DshBackend.normalize(it) }
        val defaultRaw = obj.optString("defaultBackend", obj.optString("backend", DshBackend.AUTO))
        return DshGatewayHealth(
            defaultBackend = DshBackend.normalize(defaultRaw),
            resolvedBackend = resolved,
            backendOverride = obj.optBoolean("backendOverride", true),
            autoPriority = priority.ifEmpty {
                DshBackend.ALL.filter { it != DshBackend.AUTO }
            },
            backends = backends
        )
    }

    fun parsePlanMode(obj: JSONObject?): DshPlanModeState {
        if (obj == null) return DshPlanModeState()
        return DshPlanModeState(
            available = obj.optBoolean("available", false),
            active = obj.optBoolean("active", false),
            pending = obj.optBoolean("pending", false)
        )
    }

    fun parseCapabilities(obj: JSONObject): DshSessionCapabilities {
        val commandsArr = obj.optJSONArray("commands") ?: JSONArray()
        val commands = ArrayList<DshSlashEntry>(commandsArr.length())
        for (i in 0 until commandsArr.length()) {
            val cObj = commandsArr.optJSONObject(i) ?: continue
            val aliasesArr = cObj.optJSONArray("aliases") ?: JSONArray()
            val aliases = ArrayList<String>(aliasesArr.length())
            for (j in 0 until aliasesArr.length()) {
                val a = aliasesArr.optString(j)
                if (a.isNotBlank()) aliases.add(a)
            }
            val hint = if (cObj.isNull("inputHint")) null else cObj.optString("inputHint").takeIf { it.isNotBlank() }
            commands.add(
                DshSlashEntry(
                    kind = "command",
                    name = cObj.optString("name"),
                    aliases = aliases,
                    description = cObj.optString("description", ""),
                    inputHint = hint
                )
            )
        }

        val skillsArr = obj.optJSONArray("skills") ?: JSONArray()
        val skills = ArrayList<DshSlashEntry>(skillsArr.length())
        for (i in 0 until skillsArr.length()) {
            val skObj = skillsArr.optJSONObject(i) ?: continue
            skills.add(
                DshSlashEntry(
                    kind = "skill",
                    name = skObj.optString("name"),
                    description = skObj.optString("description", ""),
                    inputHint = skObj.optString("whenToUse").takeIf { it.isNotBlank() }
                )
            )
        }

        val catObj = obj.optJSONObject("permissionCatalog")
        val permissionCatalog = if (catObj != null) {
            val optsArr = catObj.optJSONArray("options") ?: JSONArray()
            val opts = ArrayList<DshPermissionOption>(optsArr.length())
            for (i in 0 until optsArr.length()) {
                val oObj = optsArr.optJSONObject(i) ?: continue
                opts.add(
                    DshPermissionOption(
                        value = oObj.optString("value"),
                        name = oObj.optString("name", oObj.optString("value")),
                        description = oObj.optString("description", "")
                    )
                )
            }
            DshPermissionCatalog(
                options = opts,
                defaultPreset = catObj.optString("defaultPreset", ""),
                currentValue = catObj.optString("currentValue", catObj.optString("defaultPreset", ""))
            )
        } else {
            null
        }

        return DshSessionCapabilities(
            commands = commands,
            skills = skills,
            permissionCatalog = permissionCatalog,
            planMode = parsePlanMode(obj.optJSONObject("planMode"))
        )
    }

    fun parseCommandExecutionResult(obj: JSONObject): DshCommandExecutionResult {
        val resObj = obj.optJSONObject("result") ?: JSONObject()
        return DshCommandExecutionResult(
            commandId = obj.optString("commandId", ""),
            commandName = obj.optString("commandName", ""),
            isError = resObj.optString("kind") == "error",
            text = resObj.optString("text", "")
        )
    }

    fun parseModeUpdateResult(obj: JSONObject): DshModeUpdateResult {
        val preset = if (obj.isNull("permissionPreset")) null else obj.optString("permissionPreset").takeIf { it.isNotBlank() }
        val outcome = if (obj.isNull("planOutcome")) null else obj.optString("planOutcome").takeIf { it.isNotBlank() }
        return DshModeUpdateResult(
            permissionPreset = preset,
            planMode = parsePlanMode(obj.optJSONObject("planMode")),
            planOutcome = outcome
        )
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
                    commandName = itemObj.optString("commandName", ""),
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
            val displayObj = aObj.optJSONObject("displayReason")
            val displayMap = LinkedHashMap<String, String>()
            if (displayObj != null) {
                val keys = displayObj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val v = displayObj.optString(key)
                    if (v.isNotBlank()) displayMap[key] = v
                }
            }
            approvals.add(
                DshPendingApproval(
                    id = aObj.optString("id"),
                    toolName = aObj.optString("toolName", "tool"),
                    callId = aObj.optString("callId").takeIf { it.isNotBlank() },
                    reason = aObj.optString("reason").takeIf { it.isNotBlank() },
                    displayReason = displayMap,
                    arguments = aObj.optString("arguments", ""),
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

        val permissionPreset = if (sObj.isNull("permissionPreset")) {
            null
        } else {
            sObj.optString("permissionPreset").takeIf { it.isNotBlank() }
        }

        return DshSessionDetail(
            sessionId = sObj.optString("sessionId", fallbackSessionId),
            title = sObj.optString("title", "Session"),
            cwd = sObj.optString("cwd", ""),
            createdAt = sObj.optLong("createdAt", 0L),
            updatedAt = sObj.optLong("updatedAt", 0L),
            running = sObj.optBoolean("running", false),
            cursor = sObj.optInt("cursor", -1),
            permissionPreset = permissionPreset,
            planMode = parsePlanMode(sObj.optJSONObject("planMode")),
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
