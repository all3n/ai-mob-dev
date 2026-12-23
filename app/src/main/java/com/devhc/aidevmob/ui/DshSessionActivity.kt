package com.devhc.aidevmob.ui

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ActivityDshSessionBinding
import com.devhc.aidevmob.dsh.DshApiClient
import com.devhc.aidevmob.dsh.DshBackend
import com.devhc.aidevmob.dsh.DshPendingApproval
import com.devhc.aidevmob.dsh.DshPendingQuestion
import com.devhc.aidevmob.dsh.DshPermissionOption
import com.devhc.aidevmob.dsh.DshPlanModeState
import com.devhc.aidevmob.dsh.DshQuestionDraftStore
import com.devhc.aidevmob.dsh.DshQuestionOption
import com.devhc.aidevmob.dsh.DshSessionCapabilities
import com.devhc.aidevmob.dsh.DshSessionDetail
import com.devhc.aidevmob.dsh.DshSlashEntry
import com.devhc.aidevmob.dsh.DshSlashMatcher
import com.devhc.aidevmob.dsh.DshTimelineItem
import com.devhc.aidevmob.dsh.DshTimelineMerge
import com.devhc.aidevmob.settings.AppSettings
import com.google.android.material.button.MaterialButton
import com.google.android.material.checkbox.MaterialCheckBox
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.radiobutton.MaterialRadioButton
import org.json.JSONObject
import java.util.concurrent.Executors

class DshSessionActivity : AppCompatActivity() {

    private lateinit var binding: ActivityDshSessionBinding
    private lateinit var apiClient: DshApiClient
    private lateinit var adapter: DshTimelineAdapter
    private lateinit var slashAdapter: DshSlashAdapter
    private lateinit var markdownStyler: DshMarkdownStyler
    private lateinit var markdownPalette: MarkdownRenderer.Palette

    private var sessionId: String = ""
    private lateinit var settings: AppSettings
    private var backend: String = DshBackend.AUTO
    private var lastItemCount: Int = 0
    private var lastStreamLength: Int = 0
    private var isRunning: Boolean = false
    private var isSendingPrompt: Boolean = false
    private var isExecutingCommand: Boolean = false
    private var hasPendingInteraction: Boolean = false
    private var accumulatedItems: List<DshTimelineItem> = emptyList()
    private var lastSeq: Int = -1
    private var hasLoadedOnce: Boolean = false
    private var consecutiveFailures: Int = 0
    private var detailInFlight: Boolean = false

    private var capabilities: DshSessionCapabilities? = null
    private var currentPermissionPreset: String? = null
    private var currentPlanMode: DshPlanModeState = DshPlanModeState()
    private var isUpdatingMode: Boolean = false
    private var suppressSlashPopupOnce: Boolean = false

    private var draftStore = DshQuestionDraftStore()
    private var standaloneError: String? = null
    private var renderedInteractionSignature: String = ""
    private var isSubmittingInteraction: Boolean = false
    private var submittingCallId: String? = null
    private val activeInteractiveControls = ArrayList<View>()
    private var activeSubmitButton: MaterialButton? = null

    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var polling = false

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (!polling) return
            loadSessionDetail(showSpinner = false)
            scheduleNextPoll()
        }
    }

    /** Poll fast while a turn is running, has a live stream, or is waiting for input. */
    private fun pollDelayMs(): Long {
        return if (isRunning || lastStreamLength > 0 || hasPendingInteraction || isSendingPrompt) {
            POLL_INTERVAL_ACTIVE_MS
        } else {
            POLL_INTERVAL_IDLE_MS
        }
    }

    private fun scheduleNextPoll() {
        if (!polling) return
        mainHandler.removeCallbacks(pollRunnable)
        mainHandler.postDelayed(pollRunnable, pollDelayMs())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityDshSessionBinding.inflate(layoutInflater)
        setContentView(binding.root)
        applyContentInsets(binding.root)

        sessionId = intent.getStringExtra(EXTRA_SESSION_ID).orEmpty()
        if (sessionId.isBlank()) {
            finish()
            return
        }
        settings = AppSettings(applicationContext)
        backend = DshBackend.normalize(
            intent.getStringExtra(EXTRA_BACKEND) ?: settings.dshBackend
        )

        if (savedInstanceState != null) {
            draftStore = DshQuestionDraftStore.fromJsonString(
                savedInstanceState.getString(STATE_QUESTION_DRAFTS)
            )
            standaloneError = savedInstanceState.getString(STATE_STANDALONE_ERROR)
        }

        binding.scrollInteraction.maxHeightPx =
            (resources.displayMetrics.heightPixels * 0.42f).toInt().coerceAtLeast(dp(180))

        binding.textSessionTitle.text =
            intent.getStringExtra(EXTRA_SESSION_TITLE).orEmpty().ifBlank { sessionId }
        binding.textSessionCwd.text = intent.getStringExtra(EXTRA_SESSION_CWD).orEmpty()

        apiClient = DshApiClient(applicationContext)
        if (backend != DshBackend.AUTO) {
            apiClient.backendOverride = backend
        }

        markdownStyler = DshMarkdownStyler(this)
        markdownPalette = MarkdownRenderer.Palette(
            heading = ContextCompat.getColor(this, R.color.brand_primary),
            code = ContextCompat.getColor(this, R.color.brand_on_surface),
            codeBackground = ContextCompat.getColor(this, R.color.brand_surface),
            quote = ContextCompat.getColor(this, R.color.brand_on_surface_variant),
            link = ContextCompat.getColor(this, R.color.brand_primary),
            rule = ContextCompat.getColor(this, R.color.brand_outline)
        )
        adapter = DshTimelineAdapter(
            markdownStyler,
            markdownPalette,
            DshBackendUi.assistantLabel(this, backend)
        )
        binding.recyclerTimeline.layoutManager = LinearLayoutManager(this)
        binding.recyclerTimeline.adapter = adapter
        binding.fastScroll.attachTo(binding.recyclerTimeline)
        binding.recyclerTimeline.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
                updateScrollBottomButton()
            }
        })
        binding.buttonScrollBottom.setOnClickListener {
            val lastPosition = adapter.itemCount - 1
            if (lastPosition >= 0) {
                binding.recyclerTimeline.smoothScrollToPosition(lastPosition)
            }
            binding.buttonScrollBottom.visibility = View.GONE
        }

        slashAdapter = DshSlashAdapter(onSelect = ::onSlashSuggestionPicked)
        binding.recyclerSlashSuggestions.layoutManager = LinearLayoutManager(this)
        binding.recyclerSlashSuggestions.adapter = slashAdapter

        binding.buttonBack.setOnClickListener { finish() }

        binding.buttonPermissionMode.setOnClickListener {
            showPermissionModeDialog()
        }

        binding.buttonPlanMode.setOnClickListener {
            togglePlanMode()
        }

        binding.buttonSlash.setOnClickListener {
            onSlashButtonClicked()
        }

        binding.editPrompt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (suppressSlashPopupOnce) {
                    suppressSlashPopupOnce = false
                    binding.cardSlashPopup.visibility = View.GONE
                    return
                }
                updateSlashPopup(s?.toString().orEmpty())
            }
        })

        if (savedInstanceState != null) {
            restoreDraft(savedInstanceState.getString(STATE_PROMPT_DRAFT))
        } else {
            restoreDraft(settings.getSessionDraft(sessionId))
        }

        binding.buttonDismissError.setOnClickListener {
            draftStore.clearError()
            standaloneError = null
            if (renderedInteractionSignature == "error_only") {
                renderedInteractionSignature = ""
                binding.cardInteraction.visibility = View.GONE
            } else {
                updateInteractionErrorBanner(null)
            }
        }

        binding.swipeRefresh.setOnRefreshListener {
            loadCapabilities()
            loadSessionDetail(showSpinner = true)
        }

        binding.buttonSend.setOnClickListener {
            submitPrompt(mode = "queue")
        }

        binding.buttonSteer.setOnClickListener {
            submitPrompt(mode = "steer")
        }

        binding.buttonStop.setOnClickListener {
            cancelRunningTurn()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_QUESTION_DRAFTS, draftStore.toJsonString())
        outState.putString(STATE_PROMPT_DRAFT, binding.editPrompt.text?.toString().orEmpty())
        if (!standaloneError.isNullOrBlank()) {
            outState.putString(STATE_STANDALONE_ERROR, standaloneError)
        }
    }

    override fun onResume() {
        super.onResume()
        polling = true
        loadCapabilities()
        loadSessionDetail(showSpinner = lastItemCount == 0)
        resolveAutoBackendLabel()
        scheduleNextPoll()
    }

    override fun onPause() {
        super.onPause()
        polling = false
        mainHandler.removeCallbacks(pollRunnable)
        if (::settings.isInitialized) {
            settings.setSessionDraft(sessionId, binding.editPrompt.text?.toString().orEmpty())
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        polling = false
        mainHandler.removeCallbacks(pollRunnable)
        executor.shutdownNow()
    }

    private fun loadCapabilities() {
        executor.execute {
            try {
                val caps = apiClient.getSessionCapabilities(sessionId)
                mainHandler.post {
                    capabilities = caps
                    if (currentPermissionPreset == null) {
                        currentPermissionPreset = caps.permissionCatalog?.currentValue
                    }
                    if (!currentPlanMode.available && caps.planMode.available) {
                        currentPlanMode = caps.planMode
                    }
                    renderModeBar()
                    updateSlashPopup(binding.editPrompt.text?.toString().orEmpty())
                }
            } catch (_: Exception) {
                // Capabilities are optional; detail polling handles connectivity feedback.
            }
        }
    }

    private fun loadSessionDetail(showSpinner: Boolean) {
        // Network calls are slow (up to 15s) while active polling is 1s: never queue overlapping
        // requests on the single-thread executor.
        if (detailInFlight) {
            scheduleNextPoll()
            return
        }
        detailInFlight = true
        if (showSpinner) {
            binding.swipeRefresh.isRefreshing = true
        }
        val incremental = hasLoadedOnce && lastSeq >= 0
        val afterSeq = if (incremental) lastSeq else -1
        executor.execute {
            try {
                val detail = apiClient.getSessionDetail(sessionId, afterSeq)
                mainHandler.post {
                    detailInFlight = false
                    binding.swipeRefresh.isRefreshing = false
                    if (incremental && detail.cursor >= 0 && detail.cursor < lastSeq) {
                        // History was rewritten (compaction/reset): drop the cache and refetch.
                        hasLoadedOnce = false
                        lastSeq = -1
                        accumulatedItems = emptyList()
                        loadSessionDetail(showSpinner = false)
                        return@post
                    }
                    consecutiveFailures = 0
                    binding.textConnectionBanner.visibility = View.GONE
                    val mergedItems = if (incremental) {
                        DshTimelineMerge.merge(accumulatedItems, detail.items)
                    } else {
                        detail.items
                    }
                    accumulatedItems = mergedItems
                    // The cursor, not the highest item seq, is what the next afterSeq must use:
                    // an updated item keeps its original seq while its updatedSeq advances.
                    lastSeq = if (detail.cursor >= 0) detail.cursor else DshTimelineMerge.maxSeq(mergedItems)
                    hasLoadedOnce = true
                    renderDetail(detail, mergedItems)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    detailInFlight = false
                    binding.swipeRefresh.isRefreshing = false
                    consecutiveFailures++
                    if (consecutiveFailures >= 2 || lastItemCount > 0) {
                        binding.textConnectionBanner.visibility = View.VISIBLE
                    }
                    if (!hasLoadedOnce && lastItemCount == 0 && consecutiveFailures == 1) {
                        Toast.makeText(
                            this,
                            getString(R.string.dsh_error_load, e.message ?: getString(R.string.error_unknown)),
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                    scheduleNextPoll()
                }
            }
        }
    }

    private fun renderDetail(detail: DshSessionDetail, items: List<DshTimelineItem>) {
        binding.textSessionTitle.text = detail.title
        if (detail.cwd.isNotBlank()) {
            binding.textSessionCwd.text = detail.cwd
        }

        if (detail.permissionPreset != null) {
            currentPermissionPreset = detail.permissionPreset
        }
        if (detail.planMode.available || capabilities?.planMode?.available == true) {
            currentPlanMode = detail.planMode.copy(
                available = detail.planMode.available || capabilities?.planMode?.available == true
            )
        }
        renderModeBar()

        isRunning = detail.running
        val pendingCount = detail.pendingApprovals.size + detail.pendingQuestions.size
        hasPendingInteraction = pendingCount > 0
        applyStatusBadge(pendingCount, detail.running)

        binding.buttonStop.visibility = if (detail.running) View.VISIBLE else View.GONE
        binding.buttonStop.isEnabled = true
        binding.buttonSteer.visibility = if (detail.running) View.VISIBLE else View.GONE
        updateComposerButtons()

        if (detail.queue.isNotEmpty()) {
            binding.textQueueBanner.visibility = View.VISIBLE
            val preview = detail.queue.joinToString(" | ") { "[${it.mode}] ${it.text}" }
            binding.textQueueBanner.text = getString(
                R.string.dsh_queue_banner,
                detail.queue.size,
                preview
            )
        } else {
            binding.textQueueBanner.visibility = View.GONE
        }

        val activeCallIds = detail.pendingQuestions.mapTo(HashSet()) { it.callId }
        draftStore.retainActiveCalls(activeCallIds, pinnedCallId = submittingCallId)

        renderInteractionCard(
            approval = detail.pendingApprovals.firstOrNull(),
            question = detail.pendingQuestions.firstOrNull()
        )

        val wasAtBottom = !binding.recyclerTimeline.canScrollVertically(1)
        val prevCount = lastItemCount
        val prevStreamLen = lastStreamLength
        val newStreamLen = (detail.activeStream?.text?.length ?: 0) +
            (detail.activeStream?.thinking?.length ?: 0)

        adapter.submit(items, detail.activeStream)
        lastItemCount = adapter.itemCount
        lastStreamLength = newStreamLen
        binding.textEmpty.visibility = if (lastItemCount == 0) View.VISIBLE else View.GONE

        val grew = lastItemCount > prevCount || (newStreamLen > prevStreamLen && wasAtBottom)
        if (grew && lastItemCount > 0 && (prevCount == 0 || wasAtBottom)) {
            binding.recyclerTimeline.scrollToPosition(lastItemCount - 1)
        }
        binding.recyclerTimeline.post { updateScrollBottomButton() }
        scheduleNextPoll()
    }

    private fun applyStatusBadge(pendingCount: Int, running: Boolean) {
        val badge = binding.textStatusBadge
        badge.visibility = View.VISIBLE
        when {
            pendingCount > 0 -> {
                badge.text = getString(R.string.dsh_session_status_waiting, pendingCount)
                badge.backgroundTintList = ColorStateList.valueOf(
                    ContextCompat.getColor(this, R.color.agent_status_pending_bg)
                )
                badge.setTextColor(ContextCompat.getColor(this, R.color.agent_status_pending_fg))
            }
            running -> {
                badge.text = getString(R.string.dsh_session_status_running)
                badge.backgroundTintList = ColorStateList.valueOf(
                    ContextCompat.getColor(this, R.color.agent_status_run_bg)
                )
                badge.setTextColor(ContextCompat.getColor(this, R.color.agent_status_run_fg))
            }
            else -> {
                badge.text = getString(R.string.dsh_session_status_idle)
                badge.backgroundTintList = ColorStateList.valueOf(
                    ContextCompat.getColor(this, R.color.agent_status_neutral_bg)
                )
                badge.setTextColor(ContextCompat.getColor(this, R.color.agent_status_neutral_fg))
            }
        }
    }

    private fun updateComposerButtons() {
        val busy = isSendingPrompt || isExecutingCommand
        binding.buttonSend.isEnabled = !busy
        binding.buttonSteer.isEnabled = !busy
        binding.buttonSend.contentDescription = getString(
            when {
                isSendingPrompt -> R.string.dsh_action_sending
                isRunning -> R.string.dsh_action_queue
                else -> R.string.dsh_action_send
            }
        )
    }

    private fun updateScrollBottomButton() {
        val hasItems = adapter.itemCount > 0
        val canScrollDown = binding.recyclerTimeline.canScrollVertically(1)
        binding.buttonScrollBottom.visibility = if (hasItems && canScrollDown) View.VISIBLE else View.GONE
    }

    private fun restoreDraft(draft: String?) {
        val text = draft.orEmpty()
        if (text.isBlank()) return
        suppressSlashPopupOnce = true
        binding.editPrompt.setText(text)
        binding.editPrompt.setSelection(text.length)
    }

    /** When the user picked `auto`, pin and mirror the backend the gateway resolved for this session. */
    private fun resolveAutoBackendLabel() {
        if (backend != DshBackend.AUTO) return
        executor.execute {
            val resolved = apiClient.getGatewayHealth()?.autoResolvedBackend()
            if (resolved != null) {
                mainHandler.post {
                    if (isFinishing || isDestroyed) return@post
                    if (backend == DshBackend.AUTO) {
                        backend = DshBackend.normalize(resolved)
                        apiClient.backendOverride = backend
                        adapter.updateAssistantLabel(DshBackendUi.assistantLabel(this, backend))
                    }
                }
            }
        }
    }

    private fun renderModeBar() {
        val preset = currentPermissionPreset
        val hasPermission = !preset.isNullOrBlank() || capabilities?.permissionCatalog != null
        val hasPlan = currentPlanMode.available

        if (!hasPermission && !hasPlan) {
            binding.modeBar.visibility = View.GONE
            return
        }
        binding.modeBar.visibility = View.VISIBLE

        if (hasPermission) {
            binding.buttonPermissionMode.visibility = View.VISIBLE
            val effective = preset ?: capabilities?.permissionCatalog?.currentValue.orEmpty()
            binding.buttonPermissionMode.text = getString(
                R.string.dsh_mode_permission_format,
                displayPresetLabel(effective)
            )
            binding.buttonPermissionMode.isEnabled = !isUpdatingMode
        } else {
            binding.buttonPermissionMode.visibility = View.GONE
        }

        if (hasPlan) {
            binding.buttonPlanMode.visibility = View.VISIBLE
            binding.buttonPlanMode.text = when {
                currentPlanMode.active && currentPlanMode.pending -> getString(R.string.dsh_mode_plan_pending_on)
                !currentPlanMode.active && currentPlanMode.pending -> getString(R.string.dsh_mode_plan_pending_off)
                currentPlanMode.active -> getString(R.string.dsh_mode_plan_on)
                else -> getString(R.string.dsh_mode_plan_off)
            }
            val bgColor = if (currentPlanMode.active) {
                ContextCompat.getColor(this, R.color.brand_primary_container)
            } else {
                android.graphics.Color.TRANSPARENT
            }
            val textColor = if (currentPlanMode.active) {
                ContextCompat.getColor(this, R.color.brand_on_primary_container)
            } else {
                ContextCompat.getColor(this, R.color.brand_primary)
            }
            binding.buttonPlanMode.backgroundTintList = ColorStateList.valueOf(bgColor)
            binding.buttonPlanMode.setTextColor(textColor)
            binding.buttonPlanMode.isEnabled = !isUpdatingMode
        } else {
            binding.buttonPlanMode.visibility = View.GONE
        }
    }

    private fun displayPresetLabel(preset: String): String {
        return when (preset) {
            "workspace-write" -> getString(R.string.dsh_mode_preset_workspace_write)
            "danger-full-access" -> getString(R.string.dsh_mode_preset_danger_full_access)
            "read-only" -> getString(R.string.dsh_mode_preset_read_only)
            "auto" -> getString(R.string.dsh_mode_preset_auto)
            "custom" -> getString(R.string.dsh_mode_preset_custom)
            else -> {
                capabilities?.permissionCatalog?.options
                    ?.firstOrNull { it.value == preset }
                    ?.name
                    ?.ifBlank { preset }
                    ?: preset
            }
        }
    }

    private fun showPermissionModeDialog() {
        val catalog = capabilities?.permissionCatalog
        val options: List<DshPermissionOption> = if (catalog != null && catalog.options.isNotEmpty()) {
            catalog.options
        } else {
            listOf(
                DshPermissionOption("workspace-write", "workspace-write"),
                DshPermissionOption("danger-full-access", "danger-full-access")
            )
        }

        val mutedColor = ContextCompat.getColor(this, R.color.brand_on_surface_variant)
        val labels = Array<CharSequence>(options.size) { i ->
            val opt = options[i]
            val title = displayPresetLabel(opt.value)
            if (opt.description.isBlank()) {
                title
            } else {
                SpannableStringBuilder().apply {
                    append(title)
                    append('\n')
                    val start = length
                    append(opt.description)
                    setSpan(ForegroundColorSpan(mutedColor), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    setSpan(RelativeSizeSpan(0.84f), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
        }

        val checkedIndex = options.indexOfFirst { it.value == currentPermissionPreset }

        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.dsh_mode_permission_dialog_title)
            .setSingleChoiceItems(labels, checkedIndex) { dialog, which ->
                dialog.dismiss()
                val picked = options.getOrNull(which) ?: return@setSingleChoiceItems
                if (picked.value != currentPermissionPreset) {
                    switchSessionMode(permissionPreset = picked.value, planMode = null)
                }
            }
            .setNegativeButton(R.string.action_cancel, null)
            .show()
    }

    private fun togglePlanMode() {
        if (!currentPlanMode.available || isUpdatingMode) return
        val nextActive = !currentPlanMode.active
        switchSessionMode(permissionPreset = null, planMode = nextActive)
    }

    private fun switchSessionMode(permissionPreset: String?, planMode: Boolean?) {
        if (isUpdatingMode) return
        isUpdatingMode = true
        renderModeBar()

        executor.execute {
            try {
                val updated = apiClient.setSessionMode(
                    sessionId = sessionId,
                    permissionPreset = permissionPreset,
                    planMode = planMode
                )
                mainHandler.post {
                    isUpdatingMode = false
                    if (updated.permissionPreset != null) {
                        currentPermissionPreset = updated.permissionPreset
                    }
                    if (updated.planMode.available) {
                        currentPlanMode = updated.planMode
                    }
                    renderModeBar()
                    loadSessionDetail(showSpinner = false)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    isUpdatingMode = false
                    renderModeBar()
                    Toast.makeText(
                        this,
                        getString(R.string.dsh_error_action, e.message ?: getString(R.string.error_unknown)),
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }

    private fun onSlashButtonClicked() {
        val current = binding.editPrompt.text?.toString().orEmpty()
        if (current.trim() == "/" && binding.cardSlashPopup.visibility == View.VISIBLE) {
            binding.editPrompt.setText("")
            binding.cardSlashPopup.visibility = View.GONE
            return
        }
        if (!current.trimStart().startsWith("/")) {
            val next = if (current.isBlank()) "/" else "/$current"
            binding.editPrompt.setText(next)
            binding.editPrompt.setSelection(next.length)
        } else {
            updateSlashPopup(current)
        }
        binding.editPrompt.requestFocus()
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.showSoftInput(binding.editPrompt, InputMethodManager.SHOW_IMPLICIT)
    }

    private fun updateSlashPopup(input: String) {
        val all = capabilities?.allSlashEntries().orEmpty()
        if (all.isEmpty()) {
            binding.cardSlashPopup.visibility = View.GONE
            return
        }
        val matches = DshSlashMatcher.filter(input, all)
        if (matches.isEmpty()) {
            binding.cardSlashPopup.visibility = View.GONE
        } else {
            slashAdapter.submit(matches)
            binding.cardSlashPopup.visibility = View.VISIBLE
        }
    }

    private fun onSlashSuggestionPicked(entry: DshSlashEntry) {
        binding.cardSlashPopup.visibility = View.GONE
        if (entry.executesImmediatelyOnTap) {
            suppressSlashPopupOnce = true
            binding.editPrompt.setText("")
            executeSlashCommand("/${entry.name}")
        } else {
            val replacement = DshSlashMatcher.replacementText(entry)
            suppressSlashPopupOnce = true
            binding.editPrompt.setText(replacement)
            binding.editPrompt.setSelection(replacement.length)
            binding.editPrompt.requestFocus()
        }
    }

    private fun executeSlashCommand(line: String) {
        isExecutingCommand = true
        updateComposerButtons()
        executor.execute {
            try {
                val res = apiClient.executeCommand(sessionId, line)
                mainHandler.post {
                    isExecutingCommand = false
                    updateComposerButtons()
                    if (res.isError && res.text.isNotBlank()) {
                        Toast.makeText(this, res.text, Toast.LENGTH_LONG).show()
                    }
                    loadCapabilities()
                    loadSessionDetail(showSpinner = false)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    isExecutingCommand = false
                    updateComposerButtons()
                    Toast.makeText(
                        this,
                        getString(R.string.dsh_error_action, e.message ?: getString(R.string.error_unknown)),
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }

    private fun renderInteractionCard(
        approval: DshPendingApproval?,
        question: DshPendingQuestion?
    ) {
        if (approval != null) {
            val sig = "approval:${approval.id}:${approval.toolName}:${approval.callId.orEmpty()}:${approval.reason.orEmpty()}:${approval.arguments}"
            binding.cardInteraction.visibility = View.VISIBLE
            if (sig != renderedInteractionSignature) {
                renderedInteractionSignature = sig
                buildApprovalViews(approval)
            }
            updateInteractionErrorBanner(standaloneError)
            applySubmittingState()
            return
        }

        if (question != null && question.questions.isNotEmpty()) {
            val qSchema = question.questions.joinToString("|") { q ->
                val opts = q.offeredOptions().joinToString(",") { "${it.label}:${it.description}" }
                "${q.id}:${q.header}:${q.question}:${q.detail}:${q.multiSelect}:${q.isApproval}:$opts"
            }
            val sig = "question:${question.callId}:${question.state}:$qSchema"
            binding.cardInteraction.visibility = View.VISIBLE
            if (sig != renderedInteractionSignature) {
                renderedInteractionSignature = sig
                buildQuestionBatchViews(question)
            }
            val err = if (draftStore.lastErrorCallId == question.callId) {
                draftStore.lastErrorMessage
            } else {
                standaloneError
            }
            updateInteractionErrorBanner(err)
            applySubmittingState()
            return
        }

        val lingeringError = standaloneError ?: draftStore.lastErrorMessage
        if (!lingeringError.isNullOrBlank()) {
            binding.cardInteraction.visibility = View.VISIBLE
            if (renderedInteractionSignature != "error_only") {
                renderedInteractionSignature = "error_only"
                activeInteractiveControls.clear()
                activeSubmitButton = null
                binding.textInteractionTitle.text = getString(R.string.dsh_interaction_error_title)
                binding.textInteractionBadge.visibility = View.GONE
                binding.layoutInteractionForm.removeAllViews()
                binding.layoutInteractionButtons.removeAllViews()
            }
            updateInteractionErrorBanner(lingeringError)
            return
        }

        renderedInteractionSignature = ""
        activeInteractiveControls.clear()
        activeSubmitButton = null
        binding.cardInteraction.visibility = View.GONE
    }

    private fun buildApprovalViews(approval: DshPendingApproval) {
        activeInteractiveControls.clear()
        activeSubmitButton = null
        binding.layoutInteractionForm.removeAllViews()
        binding.layoutInteractionButtons.removeAllViews()

        binding.textInteractionTitle.text = getString(R.string.dsh_approval_title, approval.toolName)
        binding.textInteractionBadge.visibility = View.GONE

        val langTag = resources.configuration.locales.let {
            if (it.isEmpty) "en" else it[0].toLanguageTag()
        }
        val reasonText = approval.localizedReason(langTag) ?: approval.toolName

        val bodyText = TextView(this).apply {
            text = reasonText
            setTextColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_on_surface))
            textSize = 13.5f
            setTextIsSelectable(true)
        }
        binding.layoutInteractionForm.addView(bodyText)

        if (approval.arguments.isNotBlank()) {
            val labelView = TextView(this).apply {
                text = getString(R.string.dsh_approval_arguments_label)
                setTextColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_on_surface_variant))
                textSize = 11.5f
                setTypeface(typeface, Typeface.BOLD)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(8) }
            }
            binding.layoutInteractionForm.addView(labelView)

            val formattedArgs = formatToolArguments(approval.arguments)
            val argsView = TextView(this).apply {
                text = formattedArgs
                typeface = Typeface.MONOSPACE
                textSize = 12f
                setTextColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_on_surface))
                setBackgroundColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_surface))
                setPadding(dp(10), dp(8), dp(10), dp(8))
                setTextIsSelectable(true)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(4) }
            }
            binding.layoutInteractionForm.addView(argsView)
        }

        val rejectBtn = MaterialButton(
            this,
            null,
            com.google.android.material.R.attr.materialButtonOutlinedStyle
        ).apply {
            text = getString(R.string.dsh_action_reject)
            setOnClickListener { decideApproval(approval.id, "rejected") }
        }
        val allowBtn = MaterialButton(this).apply {
            text = getString(R.string.dsh_action_allow_once)
            val lp = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = dp(8) }
            layoutParams = lp
            setOnClickListener { decideApproval(approval.id, "allowed-once") }
        }
        activeInteractiveControls.add(rejectBtn)
        activeInteractiveControls.add(allowBtn)
        binding.layoutInteractionButtons.addView(rejectBtn)
        binding.layoutInteractionButtons.addView(allowBtn)
    }

    private fun formatToolArguments(raw: String): String {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("{")) return trimmed
        return try {
            val obj = JSONObject(trimmed)
            if (obj.length() == 1 && obj.has("command")) {
                obj.getString("command")
            } else {
                obj.toString(2)
            }
        } catch (_: Exception) {
            trimmed
        }
    }

    private fun buildQuestionBatchViews(pending: DshPendingQuestion) {
        activeInteractiveControls.clear()
        binding.layoutInteractionForm.removeAllViews()
        binding.layoutInteractionButtons.removeAllViews()

        val count = pending.questions.size
        binding.textInteractionTitle.text = if (count > 1) {
            getString(R.string.dsh_question_batch_title, count)
        } else {
            val singleHeader = pending.questions[0].header
            singleHeader.ifBlank { getString(R.string.dsh_question_title) }
        }

        if (pending.state == "continued") {
            binding.textInteractionBadge.visibility = View.VISIBLE
            binding.textInteractionBadge.text = getString(R.string.dsh_question_continued_badge)
        } else {
            binding.textInteractionBadge.visibility = View.GONE
        }

        val onSecondary = ContextCompat.getColor(this, R.color.brand_on_surface)
        val mutedColor = ContextCompat.getColor(this, R.color.brand_on_surface_variant)

        pending.questions.forEachIndexed { index, q ->
            if (index > 0) {
                val divider = View(this).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        dp(1)
                    ).apply {
                        topMargin = dp(10)
                        bottomMargin = dp(10)
                    }
                    setBackgroundColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_outline))
                    alpha = 0.4f
                }
                binding.layoutInteractionForm.addView(divider)
            }

            if (count > 1 && q.header.isNotBlank()) {
                val headerView = TextView(this).apply {
                    text = "${index + 1}. ${q.header}"
                    setTextColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_primary))
                    setTypeface(typeface, Typeface.BOLD)
                    textSize = 12f
                }
                binding.layoutInteractionForm.addView(headerView)
            }

            val promptView = TextView(this).apply {
                text = if (count > 1 && q.header.isBlank()) "${index + 1}. ${q.question}" else q.question
                setTextColor(onSecondary)
                setTypeface(typeface, Typeface.BOLD)
                textSize = 14f
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(2) }
            }
            binding.layoutInteractionForm.addView(promptView)

            val offered = q.offeredOptions()
            val modeHint = when {
                q.isApproval -> getString(R.string.dsh_question_approval_hint)
                q.multiSelect && offered.isNotEmpty() -> getString(R.string.dsh_question_multi_hint)
                offered.isNotEmpty() -> getString(R.string.dsh_question_single_hint)
                else -> null
            }
            if (modeHint != null) {
                val hintView = TextView(this).apply {
                    text = modeHint
                    setTextColor(mutedColor)
                    textSize = 11f
                }
                binding.layoutInteractionForm.addView(hintView)
            }

            if (q.detail.isNotBlank()) {
                val detailView = TextView(this).apply {
                    setTextColor(onSecondary)
                    textSize = 12.5f
                    setBackgroundColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_surface))
                    setPadding(dp(10), dp(8), dp(10), dp(8))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply {
                        topMargin = dp(6)
                        bottomMargin = dp(4)
                    }
                }
                markdownStyler.renderInto(detailView, q.detail)
                binding.layoutInteractionForm.addView(detailView)
            }

            val initialDraft = draftStore.getDraft(pending.callId, q.id)
            var syncingUi = false
            val radioButtons = ArrayList<Pair<String, MaterialRadioButton>>()
            var customInput: EditText? = null

            if (q.multiSelect && !q.isApproval) {
                for (opt in offered) {
                    val checkBox = MaterialCheckBox(this).apply {
                        text = formatOptionText(opt, mutedColor)
                        isChecked = opt.label in initialDraft.selected
                        minHeight = dp(40)
                        setOnCheckedChangeListener { _, _ ->
                            if (syncingUi) return@setOnCheckedChangeListener
                            draftStore.toggleOption(pending.callId, q, opt.label)
                            clearInlineValidationWarning(pending.callId)
                        }
                    }
                    activeInteractiveControls.add(checkBox)
                    binding.layoutInteractionForm.addView(checkBox)
                }
            } else {
                for (opt in offered) {
                    val radio = MaterialRadioButton(this).apply {
                        text = formatOptionText(opt, mutedColor)
                        isChecked = opt.label in initialDraft.selected
                        minHeight = dp(40)
                        setOnClickListener {
                            if (syncingUi) return@setOnClickListener
                            syncingUi = true
                            try {
                                draftStore.selectSingleOption(pending.callId, q, opt.label)
                                for ((otherLabel, btn) in radioButtons) {
                                    btn.isChecked = (otherLabel == opt.label)
                                }
                                if (customInput != null && !customInput?.text.isNullOrEmpty()) {
                                    customInput?.setText("")
                                }
                                clearInlineValidationWarning(pending.callId)
                            } finally {
                                syncingUi = false
                            }
                        }
                    }
                    radioButtons.add(opt.label to radio)
                    activeInteractiveControls.add(radio)
                    binding.layoutInteractionForm.addView(radio)
                }
            }

            if (q.allowsCustomText) {
                val edit = EditText(this).apply {
                    hint = getString(
                        if (offered.isEmpty()) R.string.dsh_question_free_text_hint
                        else R.string.dsh_question_custom_hint
                    )
                    setText(initialDraft.customText)
                    setTextColor(onSecondary)
                    setHintTextColor(mutedColor)
                    textSize = 13.5f
                    minHeight = dp(42)
                    maxLines = 4
                    imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI
                    setBackgroundColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_surface))
                    setPadding(dp(10), dp(8), dp(10), dp(8))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(4) }

                    addTextChangedListener(object : TextWatcher {
                        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                        override fun afterTextChanged(s: Editable?) {
                            if (syncingUi) return
                            val value = s?.toString().orEmpty()
                            syncingUi = true
                            try {
                                draftStore.setCustomText(pending.callId, q, value)
                                if (!q.multiSelect && value.trim().isNotEmpty()) {
                                    for ((_, btn) in radioButtons) {
                                        btn.isChecked = false
                                    }
                                }
                                clearInlineValidationWarning(pending.callId)
                            } finally {
                                syncingUi = false
                            }
                        }
                    })
                }
                customInput = edit
                activeInteractiveControls.add(edit)
                binding.layoutInteractionForm.addView(edit)
            }
        }

        val submitBtn = MaterialButton(this).apply {
            text = getString(R.string.dsh_action_submit_answers)
            setOnClickListener { submitQuestionBatch(pending) }
        }
        activeSubmitButton = submitBtn
        activeInteractiveControls.add(submitBtn)
        binding.layoutInteractionButtons.addView(submitBtn)
    }

    private fun formatOptionText(opt: DshQuestionOption, mutedColor: Int): CharSequence {
        if (opt.description.isBlank()) return opt.label
        val sb = SpannableStringBuilder()
        sb.append(opt.label)
        sb.append('\n')
        val start = sb.length
        sb.append(opt.description)
        sb.setSpan(ForegroundColorSpan(mutedColor), start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        sb.setSpan(RelativeSizeSpan(0.86f), start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return sb
    }

    private fun clearInlineValidationWarning(callId: String) {
        val incompleteMsg = getString(R.string.dsh_question_incomplete)
        if (draftStore.lastErrorCallId == callId && draftStore.lastErrorMessage == incompleteMsg) {
            draftStore.clearError()
            updateInteractionErrorBanner(standaloneError)
        }
    }

    private fun updateInteractionErrorBanner(errorMessage: String?) {
        if (errorMessage.isNullOrBlank()) {
            binding.layoutInteractionError.visibility = View.GONE
        } else {
            binding.layoutInteractionError.visibility = View.VISIBLE
            binding.textInteractionError.text = errorMessage
        }
    }

    private fun applySubmittingState() {
        for (control in activeInteractiveControls) {
            control.isEnabled = !isSubmittingInteraction
        }
        activeSubmitButton?.text = getString(
            if (isSubmittingInteraction) R.string.dsh_action_submitting
            else R.string.dsh_action_submit_answers
        )
    }

    private fun submitPrompt(mode: String) {
        val text = binding.editPrompt.text?.toString()?.trim().orEmpty()
        if (text.isBlank()) return
        if (isSendingPrompt || isExecutingCommand) return
        binding.cardSlashPopup.visibility = View.GONE
        suppressSlashPopupOnce = true
        binding.editPrompt.setText("")
        settings.setSessionDraft(sessionId, "")
        isSendingPrompt = true
        updateComposerButtons()
        scheduleNextPoll()

        executor.execute {
            try {
                apiClient.sendPrompt(sessionId, text, mode)
                mainHandler.post {
                    isSendingPrompt = false
                    updateComposerButtons()
                    loadCapabilities()
                    loadSessionDetail(showSpinner = false)
                    scheduleNextPoll()
                }
            } catch (e: Exception) {
                mainHandler.post {
                    isSendingPrompt = false
                    updateComposerButtons()
                    suppressSlashPopupOnce = true
                    binding.editPrompt.setText(text)
                    binding.editPrompt.setSelection(text.length)
                    settings.setSessionDraft(sessionId, text)
                    Toast.makeText(
                        this,
                        getString(R.string.dsh_error_action, e.message ?: getString(R.string.error_unknown)),
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }

    private fun cancelRunningTurn() {
        binding.buttonStop.isEnabled = false
        executor.execute {
            try {
                apiClient.cancelSession(sessionId)
                mainHandler.post {
                    binding.buttonStop.isEnabled = true
                    loadSessionDetail(showSpinner = false)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    binding.buttonStop.isEnabled = true
                    Toast.makeText(
                        this,
                        getString(R.string.dsh_error_action, e.message ?: getString(R.string.error_unknown)),
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        }
    }

    private fun decideApproval(approvalId: String, decision: String) {
        if (isSubmittingInteraction) return
        isSubmittingInteraction = true
        standaloneError = null
        updateInteractionErrorBanner(null)
        applySubmittingState()

        executor.execute {
            try {
                apiClient.decideApproval(sessionId, approvalId, decision)
                mainHandler.post {
                    isSubmittingInteraction = false
                    standaloneError = null
                    renderedInteractionSignature = ""
                    loadSessionDetail(showSpinner = false)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    isSubmittingInteraction = false
                    val msg = getString(
                        R.string.dsh_interaction_error_format,
                        e.message ?: getString(R.string.error_unknown)
                    )
                    standaloneError = msg
                    updateInteractionErrorBanner(msg)
                    applySubmittingState()
                    loadSessionDetail(showSpinner = false)
                }
            }
        }
    }

    private fun submitQuestionBatch(pending: DshPendingQuestion) {
        if (isSubmittingInteraction) return
        val answers = draftStore.buildAnswersOrNull(pending)
        if (answers == null) {
            val incomplete = getString(R.string.dsh_question_incomplete)
            draftStore.setError(pending.callId, incomplete)
            updateInteractionErrorBanner(incomplete)
            return
        }

        isSubmittingInteraction = true
        submittingCallId = pending.callId
        draftStore.clearError()
        standaloneError = null
        updateInteractionErrorBanner(null)
        applySubmittingState()

        executor.execute {
            try {
                apiClient.answerQuestions(sessionId, pending.callId, answers)
                mainHandler.post {
                    isSubmittingInteraction = false
                    submittingCallId = null
                    draftStore.clearCall(pending.callId)
                    standaloneError = null
                    renderedInteractionSignature = ""
                    loadSessionDetail(showSpinner = false)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    isSubmittingInteraction = false
                    submittingCallId = null
                    val msg = getString(
                        R.string.dsh_interaction_error_format,
                        e.message ?: getString(R.string.error_unknown)
                    )
                    draftStore.setError(pending.callId, msg)
                    standaloneError = msg
                    updateInteractionErrorBanner(msg)
                    applySubmittingState()
                    loadSessionDetail(showSpinner = false)
                }
            }
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val EXTRA_SESSION_ID = "session_id"
        const val EXTRA_SESSION_TITLE = "session_title"
        const val EXTRA_SESSION_CWD = "session_cwd"
        const val EXTRA_BACKEND = "backend"

        /** Fast poll while a turn is active so streaming output stays smooth. */
        private const val POLL_INTERVAL_ACTIVE_MS = 1_000L

        /** Slow poll while the session is idle to save battery and gateway load. */
        private const val POLL_INTERVAL_IDLE_MS = 5_000L

        private const val STATE_QUESTION_DRAFTS = "state_question_drafts"
        private const val STATE_STANDALONE_ERROR = "state_standalone_error"
        private const val STATE_PROMPT_DRAFT = "state_prompt_draft"
    }
}
