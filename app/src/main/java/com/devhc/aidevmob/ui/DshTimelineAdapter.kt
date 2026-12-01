package com.devhc.aidevmob.ui

import android.text.method.LinkMovementMethod
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ItemDshTimelineBinding
import com.devhc.aidevmob.dsh.DshActiveStream
import com.devhc.aidevmob.dsh.DshTimelineItem

class DshTimelineAdapter(
    private val markdownPalette: MarkdownRenderer.Palette
) : RecyclerView.Adapter<DshTimelineAdapter.Holder>() {

    private val items = ArrayList<DshTimelineItem>()
    private val expandedThinkingSeqs = HashSet<Int>()
    private val expandedToolSeqs = HashSet<Int>()

    fun submit(timeline: List<DshTimelineItem>, activeStream: DshActiveStream?) {
        items.clear()
        items.addAll(timeline)
        if (activeStream != null && (activeStream.text.isNotBlank() || activeStream.thinking.isNotBlank())) {
            items.add(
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
        notifyDataSetChanged()
    }

    override fun getItemCount(): Int = items.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val binding = ItemDshTimelineBinding.inflate(
            LayoutInflater.from(parent.context),
            parent,
            false
        )
        binding.textBody.movementMethod = LinkMovementMethod.getInstance()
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
            binding.textBody.setOnClickListener(null)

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
                    binding.textBody.text = item.text
                    binding.textBody.setTextColor(
                        ContextCompat.getColor(ctx, R.color.brand_on_primary_container)
                    )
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
                    binding.textBody.text = if (toolCollapsible && !expanded) {
                        val preview = truncatePreview(rawOutput, 320, 8)
                        ctx.getString(R.string.dsh_tool_output_collapsed, preview)
                    } else {
                        rawOutput
                    }
                    if (toolCollapsible) {
                        binding.textBody.setOnClickListener {
                            toggleSet(expandedToolSeqs, item.seq)
                        }
                    }
                    binding.textBody.setTextColor(
                        if (item.isError) ContextCompat.getColor(ctx, R.color.brand_error)
                        else ContextCompat.getColor(ctx, R.color.brand_on_surface)
                    )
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
                    binding.textBody.text = item.resultText.ifBlank { item.status }
                    binding.textBody.setTextColor(
                        if (item.isError) ContextCompat.getColor(ctx, R.color.brand_error)
                        else ContextCompat.getColor(ctx, R.color.brand_on_surface)
                    )
                }

                "error" -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_surface_variant)
                    )
                    binding.textRole.text = ctx.getString(R.string.dsh_role_system)
                    binding.textRole.setTextColor(ContextCompat.getColor(ctx, R.color.brand_error))
                    binding.textThinking.visibility = View.GONE
                    binding.textBody.text = item.text
                    binding.textBody.setTextColor(ContextCompat.getColor(ctx, R.color.brand_error))
                }

                else -> {
                    binding.cardRoot.setCardBackgroundColor(
                        ContextCompat.getColor(ctx, R.color.brand_surface_variant)
                    )
                    binding.textRole.text = when {
                        item.seq == STREAMING_SEQ -> ctx.getString(R.string.dsh_role_assistant_streaming)
                        item.interrupted -> ctx.getString(R.string.dsh_role_assistant_interrupted)
                        else -> ctx.getString(R.string.dsh_role_assistant)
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
                            !collapsible -> "${ctx.getString(R.string.dsh_thinking_header)}:\n${item.thinking}"
                            expanded -> ctx.getString(R.string.dsh_thinking_expanded, item.thinking)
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
                    binding.textBody.text = if (item.text.isNotBlank()) {
                        MarkdownRenderer.render(item.text, markdownPalette)
                    } else {
                        "…"
                    }
                    binding.textBody.setTextColor(
                        ContextCompat.getColor(ctx, R.color.brand_on_surface)
                    )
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
