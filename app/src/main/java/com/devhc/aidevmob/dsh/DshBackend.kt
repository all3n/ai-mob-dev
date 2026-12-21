package com.devhc.aidevmob.dsh

/**
 * Agent backend identifiers understood by the unified API gateway. The phone always connects to
 * one gateway endpoint and selects the backend per request with the `X-Agent-Backend` header.
 */
object DshBackend {
    const val AUTO = "auto"
    const val DSH = "dsh"
    const val WORKBUDDY = "workbuddy"
    const val DOUBAO = "doubao"

    val ALL: List<String> = listOf(AUTO, DSH, WORKBUDDY, DOUBAO)

    fun normalize(value: String?): String {
        val candidate = value?.trim()?.lowercase().orEmpty()
        return if (candidate in ALL) candidate else AUTO
    }

    fun headerValue(selected: String?): String = normalize(selected)

    fun isAuto(value: String?): Boolean = normalize(value) == AUTO
}

data class DshBackendStatus(
    val id: String,
    val url: String = "",
    val available: Boolean = false,
    val service: String = "",
    val version: String = ""
)

data class DshGatewayHealth(
    val defaultBackend: String = DshBackend.AUTO,
    val resolvedBackend: String? = null,
    val backendOverride: Boolean = true,
    val autoPriority: List<String> = DshBackend.ALL.filter { it != DshBackend.AUTO },
    val backends: Map<String, DshBackendStatus> = emptyMap()
) {
    val hasBackendStatus: Boolean get() = backends.isNotEmpty()

    /**
     * Backend an `X-Agent-Backend: auto` request would actually hit, computed from the reported
     * availability and priority. The gateway's `resolvedBackend` only reflects the process-level
     * default, which may be a fixed backend and therefore disagree with a per-request `auto`.
     */
    fun autoResolvedBackend(): String? {
        if (!hasBackendStatus) return resolvedBackend
        return autoPriority.firstOrNull { backends[it]?.available == true }
    }

    fun isAvailable(id: String): Boolean? {
        val normalized = DshBackend.normalize(id)
        if (normalized == DshBackend.AUTO) return autoResolvedBackend() != null
        return backends[normalized]?.available
    }
}
