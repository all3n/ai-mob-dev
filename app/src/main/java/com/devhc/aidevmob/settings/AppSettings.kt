package com.devhc.aidevmob.settings

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.devhc.aidevmob.dsh.DshBackend
import com.devhc.aidevmob.frp.FrpcKernel

/**
 * App-wide preferences, as opposed to the per-connection / per-tunnel config in the other stores.
 *
 * Encrypted like those stores rather than plain: [updateToken] is a GitHub token, and keeping every
 * user-supplied secret behind the same keystore-backed key is one less thing to reason about.
 */
class AppSettings(context: Context) {

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "app_settings",
        MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    /** Terminal font size in sp. Clamped so the terminal can never be rendered unusable. */
    var terminalFontSize: Int
        get() = prefs.getInt(KEY_FONT_SIZE, DEFAULT_FONT_SIZE).coerceIn(MIN_FONT_SIZE, MAX_FONT_SIZE)
        set(value) = prefs.edit()
            .putInt(KEY_FONT_SIZE, value.coerceIn(MIN_FONT_SIZE, MAX_FONT_SIZE))
            .apply()

    /** Whether the terminal keeps the screen awake, so a long build doesn't get cut off by the lock screen. */
    var keepScreenOn: Boolean
        get() = prefs.getBoolean(KEY_KEEP_SCREEN_ON, false)
        set(value) = prefs.edit().putBoolean(KEY_KEEP_SCREEN_ON, value).apply()

    /**
     * The letter of tmux's prefix key, i.e. the "b" in Ctrl-B. Stored as a letter rather than the
     * control byte because that is how tmux.conf spells it, and remapping it to Ctrl-A is common
     * enough that hardcoding the default would make the shortcuts useless for those setups.
     */
    var tmuxPrefix: Char
        get() = prefs.getString(KEY_TMUX_PREFIX, null)?.firstOrNull()?.lowercaseChar()
            ?.takeIf { it in 'a'..'z' } ?: DEFAULT_TMUX_PREFIX
        set(value) = prefs.edit().putString(KEY_TMUX_PREFIX, value.lowercaseChar().toString()).apply()

    /**
     * Colour scheme for the file preview, stored by name. Independent of the app's own theme because
     * code is read for long stretches and wanting it dark says nothing about the rest of the UI.
     */
    var previewTheme: String
        get() = prefs.getString(KEY_PREVIEW_THEME, null) ?: "SYSTEM"
        set(value) = prefs.edit().putString(KEY_PREVIEW_THEME, value).apply()

    /** Runtime used for newly started FRPC tunnels. Running tunnels keep their current kernel. */
    var frpcKernel: FrpcKernel
        get() = FrpcKernel.from(prefs.getString(KEY_FRPC_KERNEL, null))
        set(value) = prefs.edit().putString(KEY_FRPC_KERNEL, value.name).apply()

    /**
     * GitHub token used only to read the releases list. Optional: the repo is public, so this is
     * needed only to get past the anonymous rate limit.
     */
    var updateToken: String?
        get() = prefs.getString(KEY_UPDATE_TOKEN, null)?.takeIf { it.isNotBlank() }
        set(value) = prefs.edit().putString(KEY_UPDATE_TOKEN, value?.trim().orEmpty()).apply()

    /** Optional FRPC tunnel ID used by the DeepSeek Harness Agent tab. */
    var dshTunnelId: String?
        get() = prefs.getString(KEY_DSH_TUNNEL_ID, null)?.takeIf { it.isNotBlank() }
        set(value) = prefs.edit().putString(KEY_DSH_TUNNEL_ID, value?.trim().orEmpty()).apply()

    /** Direct host for the DeepSeek Harness / aidevmob-server endpoint when no tunnel is selected. */
    var dshHost: String
        get() = prefs.getString(KEY_DSH_HOST, null)?.takeIf { it.isNotBlank() } ?: DEFAULT_DSH_HOST
        set(value) = prefs.edit().putString(KEY_DSH_HOST, value.trim().ifBlank { DEFAULT_DSH_HOST }).apply()

    /** Direct port for the DeepSeek Harness / aidevmob-server endpoint when no tunnel is selected. */
    var dshPort: Int
        get() = prefs.getInt(KEY_DSH_PORT, DEFAULT_DSH_PORT).coerceIn(1, 65535)
        set(value) = prefs.edit().putInt(KEY_DSH_PORT, value.coerceIn(1, 65535)).apply()

    /** Optional bearer token for authenticating with aidevmob-server / agent-gateway. */
    var dshToken: String?
        get() = prefs.getString(KEY_DSH_TOKEN, null)?.takeIf { it.isNotBlank() }
        set(value) = prefs.edit().putString(KEY_DSH_TOKEN, value?.trim().orEmpty()).apply()

    /**
     * Selected agent backend sent as `X-Agent-Backend` to the unified gateway: `auto`, `dsh`,
     * `workbuddy`, or `doubao`. The endpoint itself stays the same single gateway port.
     */
    var dshBackend: String
        get() = DshBackend.normalize(prefs.getString(KEY_DSH_BACKEND, null))
        set(value) = prefs.edit().putString(KEY_DSH_BACKEND, DshBackend.normalize(value)).apply()

    /** Unsent composer text, keyed by session, so switching apps or reopening a session keeps it. */
    fun getSessionDraft(sessionId: String): String =
        prefs.getString("$KEY_DSH_DRAFT_PREFIX$sessionId", null).orEmpty()

    fun setSessionDraft(sessionId: String, text: String) {
        val key = "$KEY_DSH_DRAFT_PREFIX$sessionId"
        prefs.edit().apply {
            if (text.isBlank()) remove(key) else putString(key, text)
        }.apply()
    }

    companion object {
        const val MIN_FONT_SIZE = 8
        const val MAX_FONT_SIZE = 28
        const val DEFAULT_FONT_SIZE = 13
        const val DEFAULT_TMUX_PREFIX = 'b'
        const val DEFAULT_DSH_HOST = "127.0.0.1"

        /** Unified `agent-gateway` port, the single endpoint shared by DSH / WorkBuddy / Doubao. */
        const val DEFAULT_DSH_PORT = 12543

        private const val KEY_FONT_SIZE = "terminalFontSize"
        private const val KEY_KEEP_SCREEN_ON = "keepScreenOn"
        private const val KEY_UPDATE_TOKEN = "updateToken"
        private const val KEY_TMUX_PREFIX = "tmuxPrefix"
        private const val KEY_PREVIEW_THEME = "previewTheme"
        private const val KEY_FRPC_KERNEL = "frpcKernel"
        private const val KEY_DSH_TUNNEL_ID = "dshTunnelId"
        private const val KEY_DSH_HOST = "dshHost"
        private const val KEY_DSH_PORT = "dshPort"
        private const val KEY_DSH_TOKEN = "dshToken"
        private const val KEY_DSH_BACKEND = "dshBackend"
        private const val KEY_DSH_DRAFT_PREFIX = "dshDraft:"
    }
}
