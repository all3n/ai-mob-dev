package com.devhc.aidevmob.ui

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.core.view.updateLayoutParams
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ItemDshTimelineBinding
import com.devhc.aidevmob.dsh.DshActiveStream
import com.devhc.aidevmob.dsh.DshMarkdownParser
import com.devhc.aidevmob.dsh.DshTimelineItem
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import org.json.JSONArray
import org.json.JSONObject

class DshTimelineAdapter(
    private val markdownStyler: DshMarkdownStyler,
    private val thinkingPalette: MarkdownRenderer.Palette,
    private var assistantLabel: String
) : RecyclerView.Adapter<DshTimelineAdapter.Holder>() {

    private val items = ArrayList<DshTimelineItem>()
    private val expandedThinkingSeqs = HashSet<Int>()
    private val expandedToolSeqs = HashSet<Int>()
    private val collapsedToolSeqs = HashSet<Int>()

    /** Updates the assistant role label (e.g. after `auto` resolves to a different backend). */
    fun updateAssistantLabel(label: String) {
        if (label == assistantLabel) return
        assistantLabel = label
        notifyDataSetChanged()
    }

    fun submit(timeline: List<DshTimelineItem>, activeStream: DshActiveStream?) {
        val next = ArrayList<DshTimelineItem>(timeline.size + 1)
        next.addAll(timeline)
        if (activeStream != null && (activeStream.text.isNotBlank() || activeStream.thinking.isNotBlank())) {
            next.add(
                DshTimelineItem(
                    seq = STREAMING_SEQ,
                    timestamp = activeStream.updatedAt,
                    kind = "assistant_message",
                    role = "assistant",
                    text = activeStream.text,
                    thinking = activeStream.thinking
                )
            )
        }

        if (items == next) {
            return
        }

        val diff = DiffUtil.calculateDiff(object : DiffUtil.Callback() {
            override fun getOldListSize(): Int = items.size

            override fun getNewListSize(): Int = next.size

            override fun areItemsTheSame(oldItemPosition: Int, newItemPosition: Int): Boolean {
                val old = items[oldItemPosition]
                val cur = next[newItemPosition]
                return old.seq == cur.seq && old.kind == cur.kind && old.callId == cur.callId
            }

            override fun areContentsTheSame(oldItemPosition: Int, newItemPosition: Int): Boolean {
                return items[oldItemPosition] == next[newItemPosition]
            }
        })

        items.clear()
        items.addAll(next)
        diff.dispatchUpdatesTo(this)
    }

    override fun getItemCount(): Int = items.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val binding = ItemDshTimelineBinding.inflate(
            LayoutInflater.from(parent.context),
            parent,
            false
        )
        return Holder(binding)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        holder.bind(items[position])
    }

    inner class Holder(
        private val binding: ItemDshTimelineBinding
    ) : RecyclerView.ViewHolder(binding.root) {

        fun bind(item: DshTimelineItem) {
            val ctx = binding.root.context
            val density = ctx.resources.displayMetrics.density

            reset(ctx, density)

            when (item.kind) {
                "user_message" -> bindUser(ctx, item, density)
                "tool_call", "tool_result" -> bindTool(ctx, item, density)
                "command" -> bindCommand(ctx, item, density)
                "error" -> bindError(ctx, item, density)
                else -> bindAssistant(ctx, item, density)
            }
            refreshActionsVisibility()
        }

        private fun reset(ctx: Context, density: Float) {
            binding.headerRow.visibility = View.VISIBLE
            binding.headerRow.setOnClickListener(null)
            binding.headerRow.isClickable = false
            binding.iconBadge.visibility = View.VISIBLE
            binding.iconBadge.setImageDrawable(null)
            binding.iconBadge.backgroundTintList = null
            binding.iconBadge.imageTintList = null
            binding.textRole.visibility = View.VISIBLE
            binding.textRole.text = ""
            binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_on_surface))
            binding.textSubtitle.visibility = View.GONE
            binding.textSubtitle.text = ""
            binding.textStatus.visibility = View.GONE
            binding.textStatus.text = ""
            binding.buttonToggle.visibility = View.GONE
            binding.buttonToggle.setOnClickListener(null)
            binding.buttonToggle.rotation = 0f
            binding.containerThinking.visibility = View.GONE
            binding.containerThinking.setOnClickListener(null)
            binding.containerThinking.isClickable = false
            binding.containerThinking.isFocusable = false
            binding.textThinkingHeader.text = ctx.getString(R.string.dsh_thinking_header)
            binding.imageThinkingToggle.visibility = View.GONE
            binding.imageThinkingToggle.rotation = 0f
            binding.textThinking.text = ""
            binding.containerArguments.visibility = View.GONE
            binding.textArguments.text = ""
            binding.textArguments.setTextColor(ContextCompat.getColor(ctx, R.color.brand_on_surface))
            binding.containerResult.visibility = View.GONE
            binding.textResult.text = ""
            binding.textResult.setTextColor(ContextCompat.getColor(ctx, R.color.brand_on_surface))
            binding.textBody.visibility = View.GONE
            binding.textBody.setOnClickListener(null)
            binding.textBody.isClickable = false
            binding.textBody.text = ""
            binding.textBody.updateLayoutParams<ViewGroup.MarginLayoutParams> {
                topMargin = dp(ctx, 8f)
            }
            binding.layoutActions.visibility = View.GONE
            binding.buttonCopy.visibility = View.GONE
            binding.buttonCopy.setOnClickListener(null)
            binding.buttonCopyCode.visibility = View.GONE
            binding.buttonCopyCode.setOnClickListener(null)
            setCardMargins(density, 0, 0)
        }

        private fun bindUser(ctx: Context, item: DshTimelineItem, density: Float) {
            setCardMargins(density, 40, 0)
            styleCard(
                background = ContextCompat.getColor(ctx, R.color.brand_primary_container),
                stroke = Color.TRANSPARENT,
                strokeWidthDp = 0f,
                radiusDp = 20f
            )
            // A user message reads best as a plain right-aligned bubble: no avatar, title or pill.
            binding.headerRow.visibility = View.GONE
            binding.textBody.visibility = View.VISIBLE
            binding.textBody.updateLayoutParams<ViewGroup.MarginLayoutParams> {
                topMargin = 0
            }
            markdownStyler.renderPlainInto(binding.textBody, item.text)
            binding.textBody.setTextColor(
                ContextCompat.getColor(ctx, R.color.brand_on_primary_container)
            )
            bindCopyTextButton(ctx, item.text)
        }

        private fun bindAssistant(ctx: Context, item: DshTimelineItem, density: Float) {
            setCardMargins(density, 0, 0)
            styleCard(
                background = ContextCompat.getColor(ctx, R.color.brand_surface),
                stroke = Color.TRANSPARENT,
                strokeWidthDp = 0f,
                radiusDp = 0f
            )
            setIcon(
                R.drawable.ic_agent_spark,
                R.color.agent_icon_bg_agent,
                R.color.brand_primary
            )
            binding.textRole.text = assistantLabel
            binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_primary))

            when {
                item.seq == STREAMING_SEQ -> setStatusPill(
                    ctx,
                    ctx.getString(R.string.dsh_assistant_streaming_badge),
                    R.color.agent_status_run_bg,
                    R.color.agent_status_run_fg
                )

                item.interrupted -> setStatusPill(
                    ctx,
                    ctx.getString(R.string.dsh_assistant_interrupted_badge),
                    R.color.agent_status_neutral_bg,
                    R.color.agent_status_neutral_fg
                )
            }

            if (item.thinking.isNotBlank()) {
                bindThinking(ctx, item)
            }

            binding.textBody.visibility = View.VISIBLE
            binding.textBody.setTextColor(ContextCompat.getColor(ctx, R.color.brand_on_surface))
            if (item.text.isNotBlank()) {
                markdownStyler.renderInto(binding.textBody, item.text)
                bindCopyTextButton(ctx, item.text)
                bindCopyCodeButton(ctx, item.text)
            } else {
                markdownStyler.renderPlainInto(binding.textBody, "…")
                binding.textBody.setTextColor(
                    ContextCompat.getColor(ctx, R.color.brand_on_surface_variant)
                )
            }
        }

        private fun bindThinking(ctx: Context, item: DshTimelineItem) {
            binding.containerThinking.visibility = View.VISIBLE
            val isStreaming = item.seq == STREAMING_SEQ
            val collapsible = !isStreaming && needsTruncation(item.thinking, 180, 4)
            val expanded = isStreaming || item.seq in expandedThinkingSeqs
            binding.textThinkingHeader.text = ctx.getString(
                if (isStreaming) R.string.dsh_thinking_streaming_header
                else R.string.dsh_thinking_header
            )
            binding.imageThinkingToggle.visibility = if (collapsible) View.VISIBLE else View.GONE
            binding.imageThinkingToggle.rotation = if (expanded) 180f else 0f
            binding.textThinking.text = if (expanded) {
                binding.textThinking.setTextColor(
                    ContextCompat.getColor(ctx, R.color.brand_on_surface)
                )
                MarkdownRenderer.render(item.thinking, thinkingPalette).trimEnd()
            } else {
                binding.textThinking.setTextColor(
                    ContextCompat.getColor(ctx, R.color.brand_on_surface_variant)
                )
                val preview = truncatePreview(item.thinking, 140, 2)
                if (preview.endsWith("…")) preview else "$preview…"
            }
            if (collapsible) {
                binding.containerThinking.isClickable = true
                binding.containerThinking.setOnClickListener {
                    if (!expandedThinkingSeqs.remove(item.seq)) {
                        expandedThinkingSeqs.add(item.seq)
                    }
                    refreshCurrent()
                }
            }
        }

        private fun bindTool(ctx: Context, item: DshTimelineItem, density: Float) {
            setCardMargins(density, 34, 0)
            val backgroundRes = if (item.isError) R.color.agent_error_bg else R.color.agent_tool_bg
            val strokeRes = if (item.isError) R.color.brand_error else R.color.agent_card_stroke
            val iconBgRes = if (item.isError) R.color.agent_icon_bg_error else R.color.agent_icon_bg_tool
            val accentRes = if (item.isError) R.color.brand_error else R.color.brand_primary
            styleCard(
                background = ContextCompat.getColor(ctx, backgroundRes),
                stroke = ContextCompat.getColor(ctx, strokeRes),
                strokeWidthDp = 1f,
                radiusDp = 14f
            )
            setIcon(toolIcon(item.toolName), iconBgRes, accentRes)

            val displayName = item.toolName.ifBlank { ctx.getString(R.string.dsh_role_tool_fallback) }
            binding.textRole.text = displayName
            binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_on_surface))
            val summary = toolSummary(item)
            if (summary.isNotBlank()) {
                binding.textSubtitle.visibility = View.VISIBLE
                binding.textSubtitle.text = summary
            }
            applyStatus(ctx, item.status, item.isError)

            val args = clampBlockText(ctx, formatToolBody(item.arguments))
            val output = if (item.resultText.isNotBlank()) {
                clampBlockText(ctx, formatToolBody(item.resultText))
            } else {
                ""
            }
            val hasDetails = args.isNotBlank() || output.isNotBlank()
            if (hasDetails) {
                val expanded = when {
                    item.seq in expandedToolSeqs -> true
                    item.seq in collapsedToolSeqs -> false
                    item.isError -> true
                    else -> false
                }
                bindDetailsToggle(item, expanded)
                if (expanded) {
                    bindToolDetails(ctx, args, output, item.isError, true)
                }
            }
            bindCopyTextButton(ctx, item.resultText.ifBlank { item.arguments })
        }

        private fun bindCommand(ctx: Context, item: DshTimelineItem, density: Float) {
            setCardMargins(density, 34, 0)
            styleCard(
                background = ContextCompat.getColor(ctx, R.color.agent_tool_bg),
                stroke = ContextCompat.getColor(ctx, R.color.agent_card_stroke),
                strokeWidthDp = 1f,
                radiusDp = 14f
            )
            setIcon(
                R.drawable.ic_agent_terminal,
                if (item.isError) R.color.agent_icon_bg_error else R.color.agent_icon_bg_tool,
                if (item.isError) R.color.brand_error else R.color.brand_primary
            )
            val label = item.toolName.ifBlank {
                if (item.commandName.isNotBlank()) "/${item.commandName}" else "/command"
            }
            binding.textRole.text = label
            binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_on_surface))
            applyStatus(ctx, item.status, item.isError)

            val args = clampBlockText(ctx, formatToolBody(item.arguments))
            val output = clampBlockText(
                ctx,
                formatToolBody(item.resultText.ifBlank { item.status })
            )
            val hasDetails = args.isNotBlank() || output.isNotBlank()
            if (hasDetails) {
                val expanded = when {
                    item.seq in expandedToolSeqs -> true
                    item.seq in collapsedToolSeqs -> false
                    else -> true
                }
                bindDetailsToggle(item, expanded)
                if (expanded) {
                    bindToolDetails(ctx, args, output, item.isError, true)
                }
            }
            bindCopyTextButton(ctx, item.resultText.ifBlank { item.arguments })
        }

        /** Wires the header + chevron as an expand/collapse control for arguments/result blocks. */
        private fun bindDetailsToggle(item: DshTimelineItem, expanded: Boolean) {
            binding.buttonToggle.visibility = View.VISIBLE
            binding.buttonToggle.rotation = if (expanded) 180f else 0f
            binding.headerRow.isClickable = true
            val toggle = View.OnClickListener {
                if (expanded) {
                    expandedToolSeqs.remove(item.seq)
                    collapsedToolSeqs.add(item.seq)
                } else {
                    collapsedToolSeqs.remove(item.seq)
                    expandedToolSeqs.add(item.seq)
                }
                refreshCurrent()
            }
            binding.headerRow.setOnClickListener(toggle)
            binding.buttonToggle.setOnClickListener(toggle)
        }

        private fun bindToolDetails(
            ctx: Context,
            args: String,
            output: String,
            isError: Boolean,
            expanded: Boolean
        ) {
            if (!expanded) return
            if (args.isNotBlank()) {
                binding.containerArguments.visibility = View.VISIBLE
                binding.textArguments.text = args
            }
            if (output.isNotBlank() || isError) {
                binding.containerResult.visibility = View.VISIBLE
                binding.textResult.text = output.ifBlank { ctx.getString(R.string.dsh_tool_no_output) }
                binding.textResult.setTextColor(
                    ContextCompat.getColor(
                        ctx,
                        if (isError) R.color.brand_error else R.color.brand_on_surface
                    )
                )
            }
        }

        private fun bindError(ctx: Context, item: DshTimelineItem, density: Float) {
            setCardMargins(density, 0, 0)
            styleCard(
                background = ContextCompat.getColor(ctx, R.color.agent_error_bg),
                stroke = ContextCompat.getColor(ctx, R.color.brand_error),
                strokeWidthDp = 1f,
                radiusDp = 14f
            )
            setIcon(
                R.drawable.ic_agent_error,
                R.color.agent_icon_bg_error,
                R.color.brand_error
            )
            binding.textRole.text = ctx.getString(R.string.dsh_role_system)
            binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_error))
            setStatusPill(
                ctx,
                ctx.getString(R.string.dsh_tool_status_failed),
                R.color.agent_status_error_bg,
                R.color.agent_status_error_fg
            )
            binding.textBody.visibility = View.VISIBLE
            markdownStyler.renderPlainInto(binding.textBody, item.text)
            binding.textBody.setTextColor(ContextCompat.getColor(ctx, R.color.brand_error))
            bindCopyTextButton(ctx, item.text)
        }

        private fun styleCard(background: Int, stroke: Int, strokeWidthDp: Float, radiusDp: Float) {
            val ctx = binding.root.context
            val density = ctx.resources.displayMetrics.density
            binding.cardRoot.setCardBackgroundColor(background)
            binding.cardRoot.strokeWidth = (strokeWidthDp * density).toInt()
            binding.cardRoot.strokeColor = stroke
            binding.cardRoot.radius = radiusDp * density
            binding.cardRoot.cardElevation = 0f
        }

        private fun setCardMargins(density: Float, startDp: Int, endDp: Int) {
            binding.cardRoot.updateLayoutParams<ViewGroup.MarginLayoutParams> {
                marginStart = (startDp * density).toInt()
                marginEnd = (endDp * density).toInt()
            }
        }

        private fun setIcon(iconRes: Int, backgroundRes: Int, tintRes: Int) {
            val ctx = binding.root.context
            binding.iconBadge.visibility = View.VISIBLE
            binding.iconBadge.setImageResource(iconRes)
            binding.iconBadge.backgroundTintList =
                ColorStateList.valueOf(ContextCompat.getColor(ctx, backgroundRes))
            binding.iconBadge.imageTintList =
                ColorStateList.valueOf(ContextCompat.getColor(ctx, tintRes))
        }

        private fun setStatusPill(ctx: Context, label: String, backgroundRes: Int, foregroundRes: Int) {
            binding.textStatus.visibility = View.VISIBLE
            binding.textStatus.text = label
            binding.textStatus.backgroundTintList =
                ColorStateList.valueOf(ContextCompat.getColor(ctx, backgroundRes))
            binding.textStatus.setTextColor(ContextCompat.getColor(ctx, foregroundRes))
        }

        private fun applyStatus(ctx: Context, status: String, isError: Boolean) {
            val normalized = status.trim().lowercase()
            val failed = isError || normalized in ERROR_STATUSES
            val label: String
            val backgroundRes: Int
            val foregroundRes: Int
            when {
                failed -> {
                    label = ctx.getString(R.string.dsh_tool_status_failed)
                    backgroundRes = R.color.agent_status_error_bg
                    foregroundRes = R.color.agent_status_error_fg
                }

                normalized in SUCCESS_STATUSES -> {
                    label = ctx.getString(R.string.dsh_tool_status_completed)
                    backgroundRes = R.color.agent_status_ok_bg
                    foregroundRes = R.color.agent_status_ok_fg
                }

                normalized in RUNNING_STATUSES -> {
                    label = ctx.getString(R.string.dsh_tool_status_running)
                    backgroundRes = R.color.agent_status_run_bg
                    foregroundRes = R.color.agent_status_run_fg
                }

                normalized in PENDING_STATUSES -> {
                    label = ctx.getString(R.string.dsh_tool_status_pending)
                    backgroundRes = R.color.agent_status_pending_bg
                    foregroundRes = R.color.agent_status_pending_fg
                }

                normalized in CANCELLED_STATUSES -> {
                    label = ctx.getString(R.string.dsh_tool_status_cancelled)
                    backgroundRes = R.color.agent_status_neutral_bg
                    foregroundRes = R.color.agent_status_neutral_fg
                }

                normalized.isEmpty() -> return

                else -> {
                    label = status.trim()
                    backgroundRes = R.color.agent_status_neutral_bg
                    foregroundRes = R.color.agent_status_neutral_fg
                }
            }
            setStatusPill(ctx, label, backgroundRes, foregroundRes)
        }

        private fun bindCopyTextButton(ctx: Context, content: String) {
            if (content.isBlank()) return
            binding.buttonCopy.visibility = View.VISIBLE
            binding.buttonCopy.setOnClickListener {
                DshMarkdownStyler.copyToClipboard(
                    ctx,
                    content,
                    ctx.getString(R.string.dsh_copied_reply)
                )
            }
        }

        private fun bindCopyCodeButton(ctx: Context, markdown: String) {
            val codeBlocks = DshMarkdownParser.extractCodeBlocks(markdown)
            if (codeBlocks.isEmpty()) return
            binding.buttonCopyCode.visibility = View.VISIBLE
            binding.buttonCopyCode.setOnClickListener {
                if (codeBlocks.size == 1) {
                    DshMarkdownStyler.copyToClipboard(
                        ctx,
                        codeBlocks[0].code,
                        ctx.getString(R.string.dsh_copied_code)
                    )
                } else {
                    val labels = Array(codeBlocks.size) { index ->
                        val block = codeBlocks[index]
                        val langPrefix = if (block.language.isNotBlank()) "[${block.language}] " else "[#${index + 1}] "
                        val firstLine = block.code.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
                        val snippet = if (firstLine.length > 44) firstLine.take(44) + "…" else firstLine
                        langPrefix + snippet
                    }
                    MaterialAlertDialogBuilder(ctx)
                        .setTitle(R.string.dsh_copy_code_picker_title)
                        .setItems(labels) { _, which ->
                            val picked = codeBlocks.getOrNull(which) ?: return@setItems
                            DshMarkdownStyler.copyToClipboard(
                                ctx,
                                picked.code,
                                ctx.getString(R.string.dsh_copied_code)
                            )
                        }
                        .setNegativeButton(R.string.action_cancel, null)
                        .show()
                }
            }
        }

        private fun refreshActionsVisibility() {
            val visible =
                binding.buttonCopy.visibility == View.VISIBLE ||
                    binding.buttonCopyCode.visibility == View.VISIBLE
            binding.layoutActions.visibility = if (visible) View.VISIBLE else View.GONE
        }

        private fun refreshCurrent() {
            val pos = bindingAdapterPosition
            if (pos != RecyclerView.NO_POSITION) {
                notifyItemChanged(pos)
            } else {
                notifyDataSetChanged()
            }
        }
    }

    private fun dp(ctx: Context, value: Float): Int = (ctx.resources.displayMetrics.density * value).toInt()

    private fun toolIcon(toolName: String): Int {
        val name = toolName.trim().lowercase()
        return when {
            name.contains("terminal") || name.contains("bash") || name.contains("shell") ||
                name.contains("command") || name.contains("exec") || name.contains("run") ||
                name.contains("终端") || name.contains("命令") -> R.drawable.ic_agent_terminal

            name.contains("file") || name.contains("read") || name.contains("write") ||
                name.contains("edit") || name.contains("patch") || name.contains("list") ||
                name.contains("glob") || name.contains("directory") ||
                name.contains("文件") || name.contains("读取") || name.contains("写入") ||
                name.contains("编辑") -> R.drawable.ic_agent_file

            name.contains("search") || name.contains("grep") || name.contains("find") ||
                name.contains("web") || name.contains("fetch") || name.contains("http") ||
                name.contains("搜索") || name.contains("查找") -> R.drawable.ic_agent_search

            else -> R.drawable.ic_agent_tool
        }
    }

    private fun toolSummary(item: DshTimelineItem): String {
        val args = item.arguments.trim()
        val raw = if (args.isNotEmpty()) summarizeArguments(args) else {
            item.resultText.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
        }
        val singleLine = raw.replace(Regex("\\s+"), " ").trim()
        return if (singleLine.length > 140) singleLine.take(137).trimEnd() + "…" else singleLine
    }

    private fun summarizeArguments(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.startsWith("{")) {
            try {
                val obj = JSONObject(trimmed)
                for (key in SUMMARY_ARG_KEYS) {
                    val value = obj.optString(key, "").trim()
                    if (value.isNotEmpty()) {
                        val line = value.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
                        return if (key == "command" || key == "cmd") "$ $line" else line
                    }
                }
            } catch (_: Exception) {
                // Not valid JSON - fall through to the plain first line below.
            }
        }
        return trimmed.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
    }

    private fun formatToolBody(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            return try {
                if (trimmed.startsWith("{")) {
                    JSONObject(trimmed).toString(2)
                } else {
                    JSONArray(trimmed).toString(2)
                }
            } catch (_: Exception) {
                raw
            }
        }
        return raw
    }

    private fun clampBlockText(ctx: Context, raw: String): String {
        val text = raw.trimEnd()
        if (text.length <= MAX_BLOCK_CHARS) return text
        val omitted = text.length - MAX_BLOCK_CHARS
        return text.take(MAX_BLOCK_CHARS) + "\n" + ctx.getString(R.string.dsh_tool_truncated_fmt, omitted)
    }

    private fun needsTruncation(text: String, maxChars: Int, maxLines: Int): Boolean {
        if (text.length > maxChars) return true
        var lines = 1
        for (ch in text) {
            if (ch == '\n' && ++lines > maxLines) return true
        }
        return false
    }

    private fun truncatePreview(text: String, maxChars: Int, maxLines: Int): String {
        val lines = text.lineSequence().take(maxLines).joinToString("\n")
        return if (lines.length > maxChars) lines.take(maxChars).trimEnd() + "…" else lines.trimEnd()
    }

    companion object {
        const val STREAMING_SEQ = Int.MAX_VALUE
        private const val MAX_BLOCK_CHARS = 12_000

        private val SUMMARY_ARG_KEYS = listOf(
            "command", "cmd", "file_path", "path", "absolute_path", "target_file",
            "pattern", "query", "url", "description", "prompt", "input"
        )
        private val SUCCESS_STATUSES = setOf("completed", "complete", "success", "succeeded", "done", "ok")
        private val ERROR_STATUSES = setOf("failed", "error", "fail")
        private val RUNNING_STATUSES = setOf("running", "in_progress", "inprogress", "started", "streaming", "executing")
        private val PENDING_STATUSES = setOf("pending", "queued", "waiting", "awaiting")
        private val CANCELLED_STATUSES = setOf("cancelled", "canceled", "interrupted", "aborted", "stopped")
    }
}
