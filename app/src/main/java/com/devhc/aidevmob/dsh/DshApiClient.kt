package com.devhc.aidevmob.dsh

import android.content.Context
import com.devhc.aidevmob.frp.FrpcConfigStore
import com.devhc.aidevmob.frp.TunnelGate
import com.devhc.aidevmob.settings.AppSettings
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * HTTP client for the AiDevMob agent API (`/api/v1/dsh/...`), reachable through the unified
 * `agent-gateway` (port 12545) or `aidevmob-server` (port 12541). The backend (DSH / WorkBuddy /
 * Doubao) is selected with the `X-Agent-Backend` header on the same endpoint.
 */
class DshApiClient(
    private val endpointProvider: () -> EndpointInfo,
    private val tunnelReadyCheck: (EndpointInfo) -> Unit
) {

    constructor(context: Context) : this(
        endpointProvider = createContextEndpointProvider(context.applicationContext),
        tunnelReadyCheck = { endpoint ->
            val tunnelId = endpoint.tunnelId
            if (tunnelId != null) {
                val error = TunnelGate.awaitRunning(context.applicationContext, tunnelId)
                if (error != null) {
                    throw IOException(error)
                }
            }
        }
    )

    data class EndpointInfo(
        val baseUrl: String,
        val displayLabel: String,
        val token: String?,
        val tunnelId: String?,
        val backend: String = DshBackend.AUTO
    )

    /**
     * Pins every request from this client to one backend, overriding the endpoint provider's
     * value. Sessions belong to the backend that created them, so the session screen pins the
     * concrete backend instead of letting `auto` re-route mid-session.
     */
    var backendOverride: String? = null
        set(value) {
            field = value?.let { DshBackend.normalize(it) }
        }

    fun resolveEndpoint(): EndpointInfo {
        val endpoint = endpointProvider()
        val pinned = backendOverride
        return if (pinned == null) endpoint else endpoint.copy(backend = pinned)
    }

    fun listProjects(): List<DshProject> {
        val obj = requestJson("GET", "/api/v1/dsh/projects", null)
        return DshJsonCodec.parseProjects(obj)
    }

    fun getSessionDetail(sessionId: String, afterSeq: Int = -1): DshSessionDetail {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val path = if (afterSeq >= 0) {
            "/api/v1/dsh/sessions/$encoded?afterSeq=$afterSeq"
        } else {
            "/api/v1/dsh/sessions/$encoded"
        }
        val obj = requestJson("GET", path, null)
        return DshJsonCodec.parseSessionDetail(sessionId, obj)
    }

    fun createSession(workspaceId: String?, cwd: String?, prompt: String?): String {
        val body = JSONObject()
        if (!workspaceId.isNullOrBlank() && workspaceId != "__ungrouped__") {
            body.put("workspaceId", workspaceId)
        }
        if (!cwd.isNullOrBlank()) {
            body.put("cwd", cwd)
        }
        if (!prompt.isNullOrBlank()) {
            body.put("prompt", prompt)
        }
        val obj = requestJson("POST", "/api/v1/dsh/sessions", body)
        return obj.getString("sessionId")
    }

    fun sendPrompt(sessionId: String, text: String, mode: String = "queue") {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val body = JSONObject()
            .put("text", text)
            .put("mode", mode)
        requestJson("POST", "/api/v1/dsh/sessions/$encoded/prompt", body)
    }

    fun cancelSession(sessionId: String) {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        requestJson("POST", "/api/v1/dsh/sessions/$encoded/cancel", JSONObject())
    }

    fun decideApproval(sessionId: String, approvalId: String, decision: String) {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val body = JSONObject()
            .put("approvalId", approvalId)
            .put("decision", decision)
        requestJson("POST", "/api/v1/dsh/sessions/$encoded/approval", body)
    }

    fun getSessionCapabilities(sessionId: String): DshSessionCapabilities {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val obj = requestJson("GET", "/api/v1/dsh/sessions/$encoded/capabilities", null)
        return DshJsonCodec.parseCapabilities(obj)
    }

    fun executeCommand(sessionId: String, line: String): DshCommandExecutionResult {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val body = JSONObject().put("line", line)
        val obj = requestJson("POST", "/api/v1/dsh/sessions/$encoded/command", body)
        return DshJsonCodec.parseCommandExecutionResult(obj)
    }

    fun setSessionMode(
        sessionId: String,
        permissionPreset: String? = null,
        planMode: Boolean? = null
    ): DshModeUpdateResult {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val body = JSONObject()
        if (!permissionPreset.isNullOrBlank()) {
            body.put("permissionPreset", permissionPreset)
        }
        if (planMode != null) {
            body.put("planMode", planMode)
        }
        val obj = requestJson("POST", "/api/v1/dsh/sessions/$encoded/mode", body)
        return DshJsonCodec.parseModeUpdateResult(obj)
    }

    fun answerQuestions(sessionId: String, callId: String, answers: List<DshQuestionAnswer>) {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val body = DshJsonCodec.encodeQuestionAnswerRequest(callId, answers)
        requestJson("POST", "/api/v1/dsh/sessions/$encoded/question", body)
    }

    /**
     * Reads backend availability from the gateway. Returns null when the endpoint is not the
     * unified gateway (for example a direct plugin port) so callers can hide availability hints.
     */
    fun getGatewayHealth(): DshGatewayHealth? {
        return try {
            val obj = requestJson("GET", "/api/v1/dsh/gateway/backends", null)
            DshJsonCodec.parseGatewayHealth(obj)
        } catch (_: Exception) {
            null
        }
    }

    private fun requestJson(method: String, path: String, body: JSONObject?): JSONObject {
        val endpoint = resolveEndpoint()
        tunnelReadyCheck(endpoint)

        val conn = (URL(endpoint.baseUrl + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 8_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("X-Agent-Backend", DshBackend.headerValue(endpoint.backend))
            if (!endpoint.token.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer ${endpoint.token}")
            }
        }
        try {
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                conn.outputStream.use { it.write(bytes) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (code !in 200..299) {
                val errMessage = try {
                    val errJson = JSONObject(text)
                    val errField = errJson.opt("error")
                    when (errField) {
                        is JSONObject -> errField.optString("message", "HTTP $code")
                        is String -> errField
                        else -> "HTTP $code"
                    }
                } catch (_: Exception) {
                    text.ifBlank { "HTTP $code" }
                }
                throw IOException(errMessage)
            }
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        private fun createContextEndpointProvider(appContext: Context): () -> EndpointInfo {
            val settings = AppSettings(appContext)
            val tunnelStore = FrpcConfigStore(appContext)
            return provider@{
                val tunnelId = settings.dshTunnelId
                val token = settings.dshToken
                val backend = DshBackend.normalize(settings.dshBackend)
                if (!tunnelId.isNullOrBlank()) {
                    val tunnel = tunnelStore.get(tunnelId)
                    if (tunnel != null) {
                        return@provider EndpointInfo(
                            baseUrl = "http://127.0.0.1:${tunnel.bindPort}",
                            displayLabel = "${tunnel.displayName} (127.0.0.1:${tunnel.bindPort})",
                            token = token,
                            tunnelId = tunnel.id,
                            backend = backend
                        )
                    }
                }
                val host = settings.dshHost.ifBlank { AppSettings.DEFAULT_DSH_HOST }
                val port = settings.dshPort
                EndpointInfo(
                    baseUrl = "http://$host:$port",
                    displayLabel = "$host:$port",
                    token = token,
                    tunnelId = null,
                    backend = backend
                )
            }
        }
    }
}
