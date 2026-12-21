package com.devhc.aidevmob.ui

import android.content.Context
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ItemDshTimelineBinding
import com.devhc.aidevmob.dsh.DshActiveStream
import com.devhc.aidevmob.dsh.DshMarkdownParser
import com.devhc.aidevmob.dsh.DshTimelineItem
import com.google.android.material.dialog.MaterialAlertDialogBuilder

class DshTimelineAdapter(
    private val markdownStyler: DshMarkdownStyler,
    private val thinkingPalette: MarkdownRenderer.Palette,
    private var assistantLabel: String
) : RecyclerView.Adapter<DshTimelineAdapter.Holder>() {

    private val items = ArrayList<DshTimelineItem>()
    private val expandedThinkingSeqs = HashSet<Int>()
    private val expandedToolSeqs = HashSet<Int>()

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
            val lp = binding.cardRoot.layoutParams as? ViewGroup.MarginLayoutParams
            if (lp != null) {
                if (item.kind == "user_message") {
                    lp.marginStart = (32 * density).toInt()
                    lp.marginEnd = 0
                } else {
                    lp.marginStart = 0
                    lp.marginEnd = (16 * density).toInt()
                }
                binding.cardRoot.layoutParams = lp
            }

            binding.textThinking.setOnClickListener(null)
            binding.textThinking.isClickable = false
            binding.buttonCopy.visibility = View.GONE
            binding.buttonCopy.setOnClickListener(null)
            binding.buttonCopyCode.visibility = View.GONE
            binding.buttonCopyCode.setOnClickListener(null)

            when (item.kind) {
                "user_message" -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_primary_container)
                    )
                    binding.textRole.text = ctx.getString(R.string.dsh_role_user)
                    binding.textRole.setTextColor(
                        ContextCompat.getColor(ctx, R.color.brand_on_primary_container)
                    )
                    binding.textThinking.visibility = View.GONE
                    markdownStyler.renderPlainInto(binding.textBody, item.text)
                    binding.textBody.setTextColor(
                        ContextCompat.getColor(ctx, R.color.brand_on_primary_container)
                    )
                    bindCopyTextButton(ctx, item.text)
                }

                "tool_call", "tool_result" -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_surface_variant)
                    )
                    val statusSuffix = if (item.status.isNotBlank()) " (${item.status})" else ""
                    binding.textRole.text = ctx.getString(R.string.dsh_role_tool, item.toolName + statusSuffix)
                    binding.textRole.setTextColor(
                        if (item.isError) ContextCompat.getColor(ctx, R.color.brand_error)
                        else ContextCompat.getColor(ctx, R.color.brand_primary)
                    )
                    if (item.arguments.isNotBlank()) {
                        binding.textThinking.visibility = View.VISIBLE
                        binding.textThinking.text = truncateIfCollapsed(
                            text = item.arguments,
                            expanded = item.seq in expandedThinkingSeqs,
                            maxChars = 220,
                            maxLines = 4
                        )
                        if (needsTruncation(item.arguments, 220, 4)) {
                            binding.textThinking.setOnClickListener {
                                toggleSet(expandedThinkingSeqs, item.seq)
                            }
                        }
                    } else {
                        binding.textThinking.visibility = View.GONE
                    }
                    val rawOutput = item.resultText.ifBlank { item.status }
                    val toolCollapsible = needsTruncation(rawOutput, 320, 8)
                    val expanded = item.seq in expandedToolSeqs
                    val displayOutput = if (toolCollapsible && !expanded) {
                        val preview = truncatePreview(rawOutput, 320, 8)
                        ctx.getString(R.string.dsh_tool_output_collapsed, preview)
                    } else {
                        rawOutput
                    }
                    markdownStyler.renderPlainInto(binding.textBody, displayOutput)
                    if (toolCollapsible) {
                        binding.textBody.setOnClickListener {
                            toggleSet(expandedToolSeqs, item.seq)
                        }
                    }
                    binding.textBody.setTextColor(
                        if (item.isError) ContextCompat.getColor(ctx, R.color.brand_error)
                        else ContextCompat.getColor(ctx, R.color.brand_on_surface)
                    )
                    bindCopyTextButton(ctx, rawOutput.ifBlank { item.arguments })
                }

                "command" -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_surface_variant)
                    )
                    val label = item.toolName.ifBlank {
                        if (item.commandName.isNotBlank()) "/${item.commandName}" else "/command"
                    }
                    binding.textRole.text = ctx.getString(R.string.dsh_role_command, label)
                    binding.textRole.setTextColor(
                        if (item.isError) ContextCompat.getColor(ctx, R.color.brand_error)
                        else ContextCompat.getColor(ctx, R.color.brand_primary)
                    )
                    binding.textThinking.visibility = View.GONE
                    val output = item.resultText.ifBlank { item.status }
                    markdownStyler.renderPlainInto(binding.textBody, output)
                    binding.textBody.setTextColor(
                        if (item.isError) ContextCompat.getColor(ctx, R.color.brand_error)
                        else ContextCompat.getColor(ctx, R.color.brand_on_surface)
                    )
                    bindCopyTextButton(ctx, output)
                }

                "error" -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_surface_variant)
                    )
                    binding.textRole.text = ctx.getString(R.string.dsh_role_system)
                    binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_error))
                    binding.textThinking.visibility = View.GONE
                    markdownStyler.renderPlainInto(binding.textBody, item.text)
                    binding.textBody.setTextColor(ContextCompat.getColor(ctx, R.color.brand_error))
                    bindCopyTextButton(ctx, item.text)
                }

                else -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_surface_variant)
                    )
                    binding.textRole.text = when {
                        item.seq == STREAMING_SEQ -> ctx.getString(
                            R.string.dsh_role_assistant_streaming_fmt,
                            assistantLabel
                        )
                        item.interrupted -> ctx.getString(
                            R.string.dsh_role_assistant_interrupted_fmt,
                            assistantLabel
                        )
                        else -> assistantLabel
                    }
                    binding.textRole.setTextColor(
                        ContextCompat.getColor(ctx, R.color.brand_primary)
                    )
                    if (item.thinking.isNotBlank()) {
                        binding.textThinking.visibility = View.VISIBLE
                        val isStreaming = item.seq == STREAMING_SEQ
                        val collapsible = !isStreaming && needsTruncation(item.thinking, 180, 4)
                        val expanded = isStreaming || item.seq in expandedThinkingSeqs
                        binding.textThinking.text = when {
                            !collapsible -> MarkdownRenderer.render(
                                "${ctx.getString(R.string.dsh_thinking_header)}:\n${item.thinking}",
                                thinkingPalette
                            ).trimEnd()
                            expanded -> MarkdownRenderer.render(
                                ctx.getString(R.string.dsh_thinking_expanded, item.thinking),
                                thinkingPalette
                            ).trimEnd()
                            else -> ctx.getString(
                                R.string.dsh_thinking_collapsed,
                                truncatePreview(item.thinking, 140, 2)
                            )
                        }
                        if (collapsible) {
                            binding.textThinking.setOnClickListener {
                                toggleSet(expandedThinkingSeqs, item.seq)
                            }
                        }
                    } else {
                        binding.textThinking.visibility = View.GONE
                    }

                    binding.textBody.setTextColor(
                        ContextCompat.getColor(ctx, R.color.brand_on_surface)
                    )
                    if (item.text.isNotBlank()) {
                        markdownStyler.renderInto(binding.textBody, item.text)
                        bindCopyTextButton(ctx, item.text)
                        bindCopyCodeButton(ctx, item.text)
                    } else {
                        markdownStyler.renderPlainInto(binding.textBody, "…")
                    }
                }
            }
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

        private fun toggleSet(set: MutableSet<Int>, seq: Int) {
            if (!set.remove(seq)) {
                set.add(seq)
            }
            val pos = bindingAdapterPosition
            if (pos != RecyclerView.NO_POSITION) {
                notifyItemChanged(pos)
            } else {
                notifyDataSetChanged()
            }
        }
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

    private fun truncateIfCollapsed(
        text: String,
        expanded: Boolean,
        maxChars: Int,
        maxLines: Int
    ): String {
        if (expanded || !needsTruncation(text, maxChars, maxLines)) return text
        return truncatePreview(text, maxChars, maxLines) + "…"
    }

    companion object {
        const val STREAMING_SEQ = Int.MAX_VALUE
    }
}
