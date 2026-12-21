package com.devhc.aidevmob.ui

import android.content.Context
import com.devhc.aidevmob.R
import com.devhc.aidevmob.dsh.DshBackend
import com.devhc.aidevmob.dsh.DshGatewayHealth

/** Maps backend ids from [DshBackend] to localized display names. */
object DshBackendUi {

    fun label(context: Context, backendId: String): String = when (DshBackend.normalize(backendId)) {
        DshBackend.DSH -> context.getString(R.string.dsh_backend_dsh)
        DshBackend.WORKBUDDY -> context.getString(R.string.dsh_backend_workbuddy)
        DshBackend.DOUBAO -> context.getString(R.string.dsh_backend_doubao)
        else -> context.getString(R.string.dsh_backend_auto)
    }

    /** Name shown as the assistant role in the timeline. */
    fun assistantLabel(context: Context, backendId: String): String = when (DshBackend.normalize(backendId)) {
        DshBackend.DSH -> context.getString(R.string.dsh_assistant_dsh)
        DshBackend.WORKBUDDY -> context.getString(R.string.dsh_assistant_workbuddy)
        DshBackend.DOUBAO -> context.getString(R.string.dsh_assistant_doubao)
        else -> context.getString(R.string.dsh_assistant_auto)
    }

    /**
     * Chip text for a backend selector. When the gateway reports backend health, online backends
     * get a filled dot and offline ones a hollow dot; the auto chip shows what it currently resolves to.
     */
    fun chipLabel(
        context: Context,
        backendId: String,
        health: DshGatewayHealth?
    ): String {
        val id = DshBackend.normalize(backendId)
        val base = label(context, id)
        val resolved = health?.autoResolvedBackend()
        if (id == DshBackend.AUTO) {
            if (resolved != null) {
                return context.getString(R.string.dsh_backend_auto_resolved_fmt, label(context, resolved))
            }
            return if (health != null && health.hasBackendStatus) {
                context.getString(R.string.dsh_backend_status_offline_fmt, base)
            } else {
                base
            }
        }
        if (health != null && health.hasBackendStatus) {
            val available = health.isAvailable(id) == true
            return context.getString(
                if (available) R.string.dsh_backend_status_online_fmt
                else R.string.dsh_backend_status_offline_fmt,
                base
            )
        }
        return base
    }
}
