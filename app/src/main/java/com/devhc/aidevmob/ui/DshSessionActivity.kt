package com.devhc.aidevmob.ui

import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextWatcher
import android.text.method.LinkMovementMethod
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.LinearLayoutManager
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ActivityDshSessionBinding
import com.devhc.aidevmob.dsh.DshApiClient
import com.devhc.aidevmob.dsh.DshPendingApproval
import com.devhc.aidevmob.dsh.DshPendingQuestion
import com.devhc.aidevmob.dsh.DshQuestionDraftStore
import com.devhc.aidevmob.dsh.DshQuestionItem
import com.devhc.aidevmob.dsh.DshQuestionOption
import com.devhc.aidevmob.dsh.DshSessionDetail
import com.google.android.material.button.MaterialButton
import com.google.android.material.checkbox.MaterialCheckBox
import com.google.android.material.radiobutton.MaterialRadioButton
import java.util.concurrent.Executors

class DshSessionActivity : AppCompatActivity() {

    private lateinit var binding: ActivityDshSessionBinding
    private lateinit var apiClient: DshApiClient
    private lateinit var adapter: DshTimelineAdapter
    private lateinit var markdownPalette: MarkdownRenderer.Palette

    private var sessionId: String = ""
    private var lastItemCount: Int = 0
    private var lastStreamLength: Int = 0
    private var isRunning: Boolean = false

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
            mainHandler.postDelayed(this, POLL_INTERVAL_MS)
        }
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

        markdownPalette = MarkdownRenderer.Palette(
            heading = ContextCompat.getColor(this, R.color.brand_primary),
            code = ContextCompat.getColor(this, R.color.brand_on_surface),
            codeBackground = ContextCompat.getColor(this, R.color.brand_surface),
            quote = ContextCompat.getColor(this, R.color.brand_on_surface_variant),
            link = ContextCompat.getColor(this, R.color.brand_primary),
            rule = ContextCompat.getColor(this, R.color.brand_outline)
        )
        adapter = DshTimelineAdapter(markdownPalette)
        binding.recyclerTimeline.layoutManager = LinearLayoutManager(this)
        binding.recyclerTimeline.adapter = adapter
        binding.fastScroll.attachTo(binding.recyclerTimeline)

        binding.buttonBack.setOnClickListener { finish() }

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
        if (!standaloneError.isNullOrBlank()) {
            outState.putString(STATE_STANDALONE_ERROR, standaloneError)
        }
    }

    override fun onResume() {
        super.onResume()
        polling = true
        loadSessionDetail(showSpinner = lastItemCount == 0)
        mainHandler.removeCallbacks(pollRunnable)
        mainHandler.postDelayed(pollRunnable, POLL_INTERVAL_MS)
    }

    override fun onPause() {
        super.onPause()
        polling = false
        mainHandler.removeCallbacks(pollRunnable)
    }

    override fun onDestroy() {
        super.onDestroy()
        polling = false
        mainHandler.removeCallbacks(pollRunnable)
        executor.shutdownNow()
    }

    private fun loadSessionDetail(showSpinner: Boolean) {
        if (showSpinner) {
            binding.swipeRefresh.isRefreshing = true
        }
        executor.execute {
            try {
                val detail = apiClient.getSessionDetail(sessionId)
                mainHandler.post {
                    binding.swipeRefresh.isRefreshing = false
                    renderDetail(detail)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    binding.swipeRefresh.isRefreshing = false
                    if (lastItemCount == 0) {
                        Toast.makeText(
                            this,
                            getString(R.string.dsh_error_load, e.message ?: getString(R.string.error_unknown)),
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                }
            }
        }
    }

    private fun renderDetail(detail: DshSessionDetail) {
        binding.textSessionTitle.text = detail.title
        if (detail.cwd.isNotBlank()) {
            binding.textSessionCwd.text = detail.cwd
        }

        isRunning = detail.running
        val pendingCount = detail.pendingApprovals.size + detail.pendingQuestions.size
        binding.textStatusBadge.text = when {
            pendingCount > 0 -> getString(R.string.dsh_session_status_waiting, pendingCount)
            detail.running -> getString(R.string.dsh_session_status_running)
            else -> getString(R.string.dsh_session_status_idle)
        }

        binding.buttonStop.visibility = if (detail.running) View.VISIBLE else View.GONE
        binding.buttonSteer.visibility = if (detail.running) View.VISIBLE else View.GONE
        binding.buttonSend.text = getString(
            if (detail.running) R.string.dsh_action_queue else R.string.dsh_action_send
        )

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

        adapter.submit(detail.items, detail.activeStream)
        lastItemCount = adapter.itemCount
        lastStreamLength = newStreamLen
        binding.textEmpty.visibility = if (lastItemCount == 0) View.VISIBLE else View.GONE

        val grew = lastItemCount > prevCount || (newStreamLen > prevStreamLen && wasAtBottom)
        if (grew && lastItemCount > 0 && (prevCount == 0 || wasAtBottom)) {
            binding.recyclerTimeline.scrollToPosition(lastItemCount - 1)
        }
    }

    private fun renderInteractionCard(
        approval: DshPendingApproval?,
        question: DshPendingQuestion?
    ) {
        if (approval != null) {
            val sig = "approval:${approval.id}:${approval.toolName}:${approval.callId.orEmpty()}:${approval.reason.orEmpty()}"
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

        // Neither approval nor question is active anymore, but if a submission failed (e.g. 404/409
        // stale call or rejected answer), keep the error card visible until the user dismisses it.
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

        val bodyText = TextView(this).apply {
            text = approval.reason ?: approval.toolName
            setTextColor(ContextCompat.getColor(this@DshSessionActivity, R.color.brand_on_surface))
            textSize = 13f
            setTextIsSelectable(true)
        }
        binding.layoutInteractionForm.addView(bodyText)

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
                    text = MarkdownRenderer.render(q.detail, markdownPalette)
                    movementMethod = LinkMovementMethod.getInstance()
                    setTextColor(onSecondary)
                    textSize = 12.5f
                    setTextIsSelectable(true)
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
        binding.editPrompt.setText("")
        binding.buttonSend.isEnabled = false
        binding.buttonSteer.isEnabled = false

        executor.execute {
            try {
                apiClient.sendPrompt(sessionId, text, mode)
                mainHandler.post {
                    binding.buttonSend.isEnabled = true
                    binding.buttonSteer.isEnabled = true
                    loadSessionDetail(showSpinner = false)
                }
            } catch (e: Exception) {
                mainHandler.post {
                    binding.buttonSend.isEnabled = true
                    binding.buttonSteer.isEnabled = true
                    binding.editPrompt.setText(text)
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
        private const val POLL_INTERVAL_MS = 2_000L
        private const val STATE_QUESTION_DRAFTS = "state_question_drafts"
        private const val STATE_STANDALONE_ERROR = "state_standalone_error"
    }
}
