package com.devhc.aidevmob.dsh

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

class DshIntegrationTest {

    @Test
    fun backendModelNormalizesAndParsesGatewayHealth() {
        assertEquals("auto", DshBackend.normalize(null))
        assertEquals("auto", DshBackend.normalize("unknown"))
        assertEquals("workbuddy", DshBackend.normalize(" WorkBuddy "))
        assertEquals("doubao", DshBackend.headerValue("DOUBAO"))
        assertTrue(DshBackend.isAuto("AUTO"))
        assertFalse(DshBackend.isAuto("dsh"))
        assertEquals(
            listOf("auto", "dsh", "workbuddy", "doubao"),
            DshBackend.ALL
        )

        val raw = JSONObject(
            """
            {
              "defaultBackend": "auto",
              "resolvedBackend": "workbuddy",
              "backendOverride": true,
              "autoPriority": ["workbuddy", "dsh", "doubao"],
              "backends": {
                "dsh": { "url": "http://127.0.0.1:12543", "available": true, "service": "dsh-plugin", "version": "0.1.0" },
                "workbuddy": { "url": "http://127.0.0.1:12544", "available": true, "service": "workbuddy-plugin", "version": "0.1.0" },
                "doubao": { "url": "http://127.0.0.1:12546", "available": false, "service": "doubao-plugin", "version": "0.1.0" }
              }
            }
            """.trimIndent()
        )
        val health = DshJsonCodec.parseGatewayHealth(raw)
        assertEquals(DshBackend.AUTO, health.defaultBackend)
        assertEquals(DshBackend.WORKBUDDY, health.resolvedBackend)
        assertTrue(health.hasBackendStatus)
        assertEquals(3, health.backends.size)
        assertEquals("dsh-plugin", health.backends["dsh"]?.service)
        assertEquals(true, health.isAvailable("dsh"))
        assertEquals(false, health.isAvailable("doubao"))
        assertEquals(true, health.isAvailable("auto"))
        assertEquals(DshBackend.WORKBUDDY, health.autoResolvedBackend())
        assertEquals(listOf("workbuddy", "dsh", "doubao"), health.autoPriority)

        // The process-level default may be a fixed backend; an `auto` request still resolves by
        // priority/availability, so the app must not display the fixed default as auto's choice.
        val fixedDefault = DshJsonCodec.parseGatewayHealth(
            JSONObject(
                """
                {
                  "defaultBackend": "dsh",
                  "resolvedBackend": "dsh",
                  "autoPriority": ["workbuddy", "dsh", "doubao"],
                  "backends": {
                    "dsh": { "available": false },
                    "workbuddy": { "available": true },
                    "doubao": { "available": false }
                  }
                }
                """.trimIndent()
            )
        )
        assertEquals(DshBackend.DSH, fixedDefault.resolvedBackend)
        assertEquals(DshBackend.WORKBUDDY, fixedDefault.autoResolvedBackend())
        assertTrue(fixedDefault.isAvailable("auto") == true)

        val noBackend = DshJsonCodec.parseGatewayHealth(
            JSONObject("""{"resolvedBackend": null, "backends": {}}""")
        )
        assertFalse(noBackend.hasBackendStatus)
        assertEquals(false, noBackend.isAvailable("auto"))
        assertNull(noBackend.resolvedBackend)
        assertNull(noBackend.autoResolvedBackend())
    }

    @Test
    fun apiClientBackendOverridePinsEndpointBackend() {
        val client = DshApiClient(
            endpointProvider = {
                DshApiClient.EndpointInfo(
                    baseUrl = "http://127.0.0.1:12545",
                    displayLabel = "gateway",
                    token = null,
                    tunnelId = null,
                    backend = DshBackend.AUTO
                )
            },
            tunnelReadyCheck = {}
        )
        assertEquals(DshBackend.AUTO, client.resolveEndpoint().backend)
        client.backendOverride = "Doubao"
        assertEquals(DshBackend.DOUBAO, client.resolveEndpoint().backend)
        client.backendOverride = null
        assertEquals(DshBackend.AUTO, client.resolveEndpoint().backend)
    }

    @Test
    fun apiClientSendsSelectedBackendHeaderAndReadsGatewayHealth() {
        val paths = ArrayList<String>()
        val capturedBackends = ArrayList<String>()
        val serverSocket = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val worker = thread(isDaemon = true) {
            repeat(2) { index ->
                serverSocket.accept().use { socket ->
                    val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
                    val requestLine = reader.readLine().orEmpty()
                    paths.add(requestLine.split(" ").getOrElse(1) { "" })
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.lowercase().startsWith("x-agent-backend:")) {
                            capturedBackends.add(line.substringAfter(':').trim())
                        }
                    }
                    val body = if (index == 0) {
                        """{"defaultBackend":"auto","resolvedBackend":"workbuddy","autoPriority":["workbuddy","dsh","doubao"],"backends":{"workbuddy":{"available":true,"service":"workbuddy-plugin","version":"0.1.0"}}}"""
                    } else {
                        """{"projects":[]}"""
                    }
                    val respBytes = body.toByteArray(Charsets.UTF_8)
                    val header = buildString {
                        append("HTTP/1.1 200 OK\r\n")
                        append("Content-Type: application/json; charset=utf-8\r\n")
                        append("Content-Length: ${respBytes.size}\r\n")
                        append("Connection: close\r\n\r\n")
                    }.toByteArray(Charsets.UTF_8)
                    socket.getOutputStream().apply {
                        write(header)
                        write(respBytes)
                        flush()
                    }
                }
            }
        }
        try {
            val port = serverSocket.localPort
            val client = DshApiClient(
                endpointProvider = {
                    DshApiClient.EndpointInfo(
                        baseUrl = "http://127.0.0.1:$port",
                        displayLabel = "127.0.0.1:$port",
                        token = null,
                        tunnelId = null,
                        backend = DshBackend.WORKBUDDY
                    )
                },
                tunnelReadyCheck = {}
            )
            val health = client.getGatewayHealth()
            assertNotNull(health)
            assertEquals("workbuddy", health!!.resolvedBackend)
            assertEquals(true, health.isAvailable("workbuddy"))
            assertEquals(0, client.listProjects().size)

            assertEquals(listOf("/api/v1/dsh/gateway/backends", "/api/v1/dsh/projects"), paths)
            assertEquals(listOf("workbuddy", "workbuddy"), capturedBackends)
            worker.join(2_000)
        } finally {
            serverSocket.close()
        }
    }

    @Test
    fun timelineMergeAppendsNewItemsAndReplacesRefinedOnes() {
        val existing = listOf(
            DshTimelineItem(seq = 1, timestamp = 10, kind = "user_message", role = "user", text = "hi"),
            DshTimelineItem(
                seq = 2, timestamp = 20, kind = "tool_call", role = "assistant",
                callId = "call-1", toolName = "bash", status = "running"
            )
        )
        val incoming = listOf(
            DshTimelineItem(
                seq = 2, timestamp = 20, kind = "tool_call", role = "assistant",
                callId = "call-1", toolName = "bash", status = "completed", resultText = "ok"
            ),
            DshTimelineItem(seq = 3, timestamp = 30, kind = "assistant_message", role = "assistant", text = "done")
        )
        val merged = DshTimelineMerge.merge(existing, incoming)
        assertEquals(listOf(1, 2, 3), merged.map { it.seq })
        assertEquals("completed", merged[1].status)
        assertEquals("done", merged[2].text)
        assertEquals(3, DshTimelineMerge.maxSeq(merged))
        // Same key must not be duplicated when a poll overlaps.
        assertEquals(3, DshTimelineMerge.merge(merged, incoming).size)
        assertEquals(merged, DshTimelineMerge.merge(merged, emptyList()))
    }

    @Test
    fun parseSessionDetailPreservesQuestionDetailIntentStateAndStream() {
        val raw = JSONObject(
            """
            {
              "session": {
                "sessionId": "session-1",
                "title": "Mobile Adapter",
                "cwd": "/work/ai-mob-dev",
                "createdAt": 100,
                "updatedAt": 200,
                "running": true,
                "cursor": 5
              },
              "items": [],
              "activeStream": {
                "text": "Streaming reply",
                "thinking": "Reasoning step",
                "updatedAt": 210
              },
              "queue": [],
              "pendingApprovals": [],
              "pendingQuestions": [
                {
                  "callId": "call-q1",
                  "createdAt": 195,
                  "state": "continued",
                  "questions": [
                    {
                      "id": "perm",
                      "header": "Sandbox",
                      "question": "Grant write access?",
                      "detail": "Write /tmp/demo",
                      "multiSelect": false,
                      "options": [
                        { "label": "Allow", "description": "Allow once" },
                        { "label": "Reject", "description": "Deny access" },
                        { "label": "Undeclared", "description": "Should be filtered out" }
                      ],
                      "intent": {
                        "kind": "approval",
                        "approve": "Allow",
                        "reject": "Reject"
                      }
                    },
                    {
                      "id": "targets",
                      "question": "Which modules?",
                      "detail": "Select one or more",
                      "multiSelect": true,
                      "options": [
                        { "label": "App" },
                        { "label": "Server" }
                      ]
                    }
                  ]
                }
              ]
            }
            """.trimIndent()
        )

        val detail = DshJsonCodec.parseSessionDetail("session-1", raw)
        assertEquals("Streaming reply", detail.activeStream?.text)
        assertEquals("Reasoning step", detail.activeStream?.thinking)
        assertEquals(1, detail.pendingQuestions.size)

        val pending = detail.pendingQuestions[0]
        assertEquals("call-q1", pending.callId)
        assertEquals("continued", pending.state)
        assertEquals(2, pending.questions.size)

        val approvalQ = pending.questions[0]
        assertTrue(approvalQ.isApproval)
        assertFalse(approvalQ.allowsCustomText)
        assertEquals("Write /tmp/demo", approvalQ.detail)
        assertEquals(listOf("Allow", "Reject"), approvalQ.offeredOptions().map { it.label })

        val multiQ = pending.questions[1]
        assertFalse(multiQ.isApproval)
        assertTrue(multiQ.allowsCustomText)
        assertTrue(multiQ.multiSelect)
        assertEquals("Select one or more", multiQ.detail)
    }

    @Test
    fun draftStoreEnforcesSingleMultiApprovalRulesAndPersistsAcrossRecreation() {
        val pending = DshPendingQuestion(
            callId = "call-batch",
            state = "open",
            createdAt = 1000L,
            questions = listOf(
                DshQuestionItem(
                    id = "mode",
                    question = "Mode?",
                    multiSelect = false,
                    options = listOf(DshQuestionOption("Safe"), DshQuestionOption("Fast"))
                ),
                DshQuestionItem(
                    id = "targets",
                    question = "Targets?",
                    multiSelect = true,
                    options = listOf(DshQuestionOption("App"), DshQuestionOption("Plugin"))
                ),
                DshQuestionItem(
                    id = "perm",
                    question = "Allow write?",
                    detail = "/tmp/out",
                    options = listOf(
                        DshQuestionOption("Allow"),
                        DshQuestionOption("Reject"),
                        DshQuestionOption("Extra")
                    ),
                    intent = DshQuestionIntent(kind = "approval", approve = "Allow", reject = "Reject")
                ),
                DshQuestionItem(
                    id = "notes",
                    question = "Anything else?",
                    detail = "Optional constraints"
                )
            )
        )

        val store = DshQuestionDraftStore()
        // Incomplete batch should not validate yet
        assertNull(store.buildAnswersOrNull(pending))

        val modeQ = pending.questions[0]
        val targetsQ = pending.questions[1]
        val permQ = pending.questions[2]
        val notesQ = pending.questions[3]

        // Single-select: picking an option then typing custom text switches to custom text cleanly
        store.toggleOption(pending.callId, modeQ, "Safe")
        assertEquals(setOf("Safe"), store.getDraft(pending.callId, "mode").selected)
        store.setCustomText(pending.callId, modeQ, "Custom mode")
        assertTrue(store.getDraft(pending.callId, "mode").selected.isEmpty())
        assertEquals("Custom mode", store.getDraft(pending.callId, "mode").customText)
        // Picking an option again clears custom text on single-select
        store.toggleOption(pending.callId, modeQ, "Fast")
        assertEquals(setOf("Fast"), store.getDraft(pending.callId, "mode").selected)
        assertEquals("", store.getDraft(pending.callId, "mode").customText)

        // Multi-select: keeps multiple selections AND optional custom text
        store.toggleOption(pending.callId, targetsQ, "App")
        store.toggleOption(pending.callId, targetsQ, "Plugin")
        store.setCustomText(pending.callId, targetsQ, "Server")

        // Approval intent: ignores undeclared options and custom text
        store.toggleOption(pending.callId, permQ, "Extra")
        assertTrue(store.getDraft(pending.callId, "perm").selected.isEmpty())
        store.setCustomText(pending.callId, permQ, "not allowed")
        assertEquals("", store.getDraft(pending.callId, "perm").customText)
        store.toggleOption(pending.callId, permQ, "Allow")

        // Free-text question
        store.setCustomText(pending.callId, notesQ, "  Keep compatibility  ")

        // Persist and restore (simulating Activity recreation & polling retention)
        store.setError("call-batch", "Stale submission")
        val savedJson = store.toJsonString()
        val restored = DshQuestionDraftStore.fromJsonString(savedJson)
        assertEquals("Stale submission", restored.lastErrorMessage)
        assertEquals("call-batch", restored.lastErrorCallId)

        // Retaining active calls preserves call-batch draft
        restored.retainActiveCalls(setOf("call-batch"))
        val answers = restored.buildAnswersOrNull(pending)
        assertNotNull(answers)
        assertEquals(4, answers!!.size)

        val encoded = DshJsonCodec.encodeQuestionAnswerRequest(pending.callId, answers)
        assertEquals("call-batch", encoded.getString("callId"))
        val arr = encoded.getJSONArray("answers")
        assertEquals(4, arr.length())

        val a0 = arr.getJSONObject(0)
        assertEquals("mode", a0.getString("id"))
        assertEquals(1, a0.getJSONArray("selected").length())
        assertEquals("Fast", a0.getJSONArray("selected").getString(0))
        assertFalse(a0.has("custom"))

        val a1 = arr.getJSONObject(1)
        assertEquals("targets", a1.getString("id"))
        assertEquals(2, a1.getJSONArray("selected").length())
        assertEquals("Server", a1.getString("custom"))

        val a2 = arr.getJSONObject(2)
        assertEquals("perm", a2.getString("id"))
        assertEquals("Allow", a2.getJSONArray("selected").getString(0))
        assertFalse(a2.has("custom"))

        val a3 = arr.getJSONObject(3)
        assertEquals("notes", a3.getString("id"))
        assertEquals(0, a3.getJSONArray("selected").length())
        assertEquals("Keep compatibility", a3.getString("custom"))
    }

    @Test
    fun apiClientSendsBatchQuestionPayloadAndSurfacesStaleErrors() {
        var capturedAuth: String? = null
        var capturedBody: JSONObject? = null
        var nextStatus = 200
        var nextResponse = """{"accepted":true,"callId":"q1"}"""

        val serverSocket = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val worker = thread(isDaemon = true) {
            repeat(2) {
                serverSocket.accept().use { socket ->
                    val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
                    var contentLength = 0
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val lower = line.lowercase()
                        if (lower.startsWith("authorization:")) {
                            capturedAuth = line.substringAfter(':').trim()
                        } else if (lower.startsWith("content-length:")) {
                            contentLength = line.substringAfter(':').trim().toIntOrNull() ?: 0
                        }
                    }
                    val chars = CharArray(contentLength)
                    var offset = 0
                    while (offset < contentLength) {
                        val read = reader.read(chars, offset, contentLength - offset)
                        if (read <= 0) break
                        offset += read
                    }
                    if (offset > 0) {
                        capturedBody = JSONObject(String(chars, 0, offset))
                    }
                    val respBytes = nextResponse.toByteArray(Charsets.UTF_8)
                    val reason = if (nextStatus == 200) "OK" else "Conflict"
                    val header = buildString {
                        append("HTTP/1.1 $nextStatus $reason\r\n")
                        append("Content-Type: application/json; charset=utf-8\r\n")
                        append("Content-Length: ${respBytes.size}\r\n")
                        append("Connection: close\r\n\r\n")
                    }.toByteArray(Charsets.UTF_8)
                    socket.getOutputStream().apply {
                        write(header)
                        write(respBytes)
                        flush()
                    }
                }
            }
        }
        try {
            val port = serverSocket.localPort
            val client = DshApiClient(
                endpointProvider = {
                    DshApiClient.EndpointInfo(
                        baseUrl = "http://127.0.0.1:$port",
                        displayLabel = "127.0.0.1:$port",
                        token = "secret-token",
                        tunnelId = null
                    )
                },
                tunnelReadyCheck = {}
            )

            val answers = listOf(
                DshQuestionAnswer(id = "mode", selected = listOf("Safe")),
                DshQuestionAnswer(id = "notes", selected = emptyList(), custom = "No breaking changes")
            )
            client.answerQuestions("s1", "q1", answers)

            assertEquals("Bearer secret-token", capturedAuth)
            assertNotNull(capturedBody)
            assertEquals("q1", capturedBody!!.getString("callId"))
            assertEquals(2, capturedBody!!.getJSONArray("answers").length())
            assertEquals(
                "No breaking changes",
                capturedBody!!.getJSONArray("answers").getJSONObject(1).getString("custom")
            )

            // Simulate 409 stale call error from bridge
            nextStatus = 409
            nextResponse = """{"error":"Question has already settled; refresh before answering"}"""
            try {
                client.answerQuestions("s1", "q1", answers)
                fail("Expected IOException for 409 response")
            } catch (e: IOException) {
                assertEquals("Question has already settled; refresh before answering", e.message)
            }
            worker.join(2_000)
        } finally {
            serverSocket.close()
        }
    }

    @Test
    fun parseCapabilitiesModesApprovalsAndMatchSlashSuggestions() {
        val capRaw = JSONObject(
            """
            {
              "commands": [
                {
                  "name": "compact",
                  "aliases": ["压缩"],
                  "description": "Compact older conversation history",
                  "inputHint": null
                },
                {
                  "name": "plan",
                  "aliases": ["计划"],
                  "description": "Enter or leave plan mode",
                  "inputHint": "[off|message]"
                }
              ],
              "skills": [
                {
                  "name": "dsh-doc",
                  "description": "DeepSeek Harness documentation",
                  "whenToUse": "Inspecting host architecture"
                }
              ],
              "permissionCatalog": {
                "options": [
                  { "value": "workspace-write", "name": "workspace-write", "description": "Workspace write + ask" },
                  { "value": "danger-full-access", "name": "danger-full-access", "description": "Full access" }
                ],
                "defaultPreset": "workspace-write",
                "currentValue": "workspace-write"
              },
              "planMode": {
                "available": true,
                "active": true,
                "pending": true
              }
            }
            """.trimIndent()
        )

        val caps = DshJsonCodec.parseCapabilities(capRaw)
        assertEquals(2, caps.commands.size)
        assertEquals(1, caps.skills.size)
        assertEquals("workspace-write", caps.permissionCatalog?.currentValue)
        assertTrue(caps.planMode.available)
        assertTrue(caps.planMode.active)
        assertTrue(caps.planMode.pending)

        val entries = caps.allSlashEntries()
        assertEquals(3, DshSlashMatcher.filter("/", entries).size)
        assertEquals(listOf("compact"), DshSlashMatcher.filter("/压", entries).map { it.name })
        assertEquals(listOf("plan"), DshSlashMatcher.filter("/pl", entries).map { it.name })
        assertEquals(listOf("dsh-doc"), DshSlashMatcher.filter("/dsh", entries).map { it.name })
        // Once arguments follow "/plan ", popup hides
        assertTrue(DshSlashMatcher.filter("/plan refactor UI", entries).isEmpty())

        val compactEntry = caps.commands.first { it.name == "compact" }
        val planEntry = caps.commands.first { it.name == "plan" }
        assertTrue(compactEntry.executesImmediatelyOnTap)
        assertFalse(planEntry.executesImmediatelyOnTap)
        assertEquals("/plan ", DshSlashMatcher.replacementText(planEntry))

        val detailRaw = JSONObject(
            """
            {
              "session": {
                "sessionId": "s1",
                "title": "Test",
                "cwd": "/tmp",
                "running": false,
                "cursor": 2,
                "permissionPreset": "danger-full-access",
                "planMode": { "available": true, "active": false, "pending": false }
              },
              "items": [
                {
                  "seq": 1,
                  "timestamp": 100,
                  "kind": "command",
                  "role": "system",
                  "callId": "cmd-1",
                  "toolName": "/compact",
                  "status": "completed",
                  "resultText": "Compacted 5 items",
                  "isError": false
                }
              ],
              "pendingApprovals": [
                {
                  "id": "ap-1",
                  "toolName": "bash",
                  "callId": "call-1",
                  "reason": "Write outside workspace",
                  "displayReason": { "en": "Write outside workspace", "zh": "写入工作区外部路径" },
                  "arguments": "{\"command\":\"rm -rf /tmp/x\"}",
                  "createdAt": 120
                }
              ],
              "pendingQuestions": []
            }
            """.trimIndent()
        )
        val detail = DshJsonCodec.parseSessionDetail("s1", detailRaw)
        assertEquals("danger-full-access", detail.permissionPreset)
        assertFalse(detail.planMode.active)
        assertEquals("command", detail.items[0].kind)
        assertEquals("Compacted 5 items", detail.items[0].resultText)
        assertEquals("写入工作区外部路径", detail.pendingApprovals[0].localizedReason("zh-CN"))
        assertEquals("Write outside workspace", detail.pendingApprovals[0].localizedReason("fr"))
        assertTrue(detail.pendingApprovals[0].arguments.contains("rm -rf /tmp/x"))
    }

    @Test
    fun parsesFullGfmMarkdownTablesCodeBlocksTaskListsAndSnakeCase() {
        val assistantReply = """
            ## 修改概览

            已更新变量 my_var_name_v2 与 snake_case_identifier（不应误识别为斜体），并支持 **加粗**、*斜体* 与 ~~废弃接口~~。

            | 模块 | 状态 | 备注 |
            | --- | --- | --- |
            | Android UI | 已完成 | 支持 `Markwon` 表格 |
            | DSH Plugin | 已验证 | [bridge.js](file:///work/dsh-plugin/src/bridge.js) |

            > 注意：流式输出未闭合代码块也能正常解析

            - [x] 支持 GFM 表格与任务列表
            - [ ] 待真机体验

            ```kotlin
            val endpoint = "http://127.0.0.1:12543"
            println(endpoint)
            ```

            ```bash
            ./gradlew :app:assembleRelease
            ```
        """.trimIndent()

        val summary = DshMarkdownParser.inspectFeatures(assistantReply)
        assertEquals(1, summary.headingCount)
        assertEquals(1, summary.tableCount)
        assertEquals(3, summary.tableRowCount)
        assertEquals(9, summary.tableCellCount)
        assertEquals(2, summary.taskListCount)
        assertEquals(1, summary.checkedTaskCount)
        assertEquals(2, summary.codeBlockCount)
        assertEquals(1, summary.inlineCodeCount)
        assertEquals(1, summary.linkCount)
        // Only "*斜体*" is italic; snake_case_identifier and my_var_name_v2 remain untouched!
        assertEquals(1, summary.emphasisCount)
        assertEquals(1, summary.strongEmphasisCount)
        assertEquals(1, summary.strikethroughCount)
        assertEquals(1, summary.blockQuoteCount)
        assertTrue(summary.plainText.contains("my_var_name_v2"))
        assertTrue(summary.plainText.contains("snake_case_identifier"))

        val blocks = DshMarkdownParser.extractCodeBlocks(assistantReply)
        assertEquals(2, blocks.size)
        assertEquals("kotlin", blocks[0].language)
        assertTrue(blocks[0].code.contains("127.0.0.1:12543"))
        assertEquals("bash", blocks[1].language)
        assertEquals("./gradlew :app:assembleRelease", blocks[1].code)

        // Streaming partial fenced code block without closing ```
        val streamingPartial = "正在生成代码：\n```python\ndef hello_world():\n    return 42"
        val streamingBlocks = DshMarkdownParser.extractCodeBlocks(streamingPartial)
        assertEquals(1, streamingBlocks.size)
        assertEquals("python", streamingBlocks[0].language)
        assertTrue(streamingBlocks[0].code.contains("def hello_world():"))
    }
}
