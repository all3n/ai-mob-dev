package com.devhc.aidevmob.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ItemDshSlashSuggestionBinding
import com.devhc.aidevmob.dsh.DshSlashEntry

class DshSlashAdapter(
    private val onSelect: (DshSlashEntry) -> Unit
) : RecyclerView.Adapter<DshSlashAdapter.Holder>() {

    private val entries = ArrayList<DshSlashEntry>()

    fun submit(list: List<DshSlashEntry>) {
        entries.clear()
        entries.addAll(list)
        notifyDataSetChanged()
    }

    override fun getItemCount(): Int = entries.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val binding = ItemDshSlashSuggestionBinding.inflate(
            LayoutInflater.from(parent.context),
            parent,
            false
        )
        return Holder(binding)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        holder.bind(entries[position])
    }

    inner class Holder(
        private val binding: ItemDshSlashSuggestionBinding
    ) : RecyclerView.ViewHolder(binding.root) {

        fun bind(entry: DshSlashEntry) {
            val ctx = binding.root.context
            binding.textSlashName.text = "/${entry.name}"

            val hintParts = ArrayList<String>(2)
            if (entry.aliases.isNotEmpty()) {
                hintParts.add(entry.aliases.joinToString(", ") { "/$it" })
            }
            if (!entry.inputHint.isNullOrBlank() && entry.isCommand) {
                hintParts.add(entry.inputHint)
            }
            val hintText = hintParts.joinToString(" · ")
            if (hintText.isNotEmpty()) {
                binding.textSlashHint.visibility = View.VISIBLE
                binding.textSlashHint.text = hintText
            } else {
                binding.textSlashHint.visibility = View.INVISIBLE
                binding.textSlashHint.text = ""
            }

            binding.textSlashBadge.text = ctx.getString(
                if (entry.isCommand) R.string.dsh_slash_badge_command
                else R.string.dsh_slash_badge_skill
            )

            if (entry.description.isNotBlank()) {
                binding.textSlashDescription.visibility = View.VISIBLE
                binding.textSlashDescription.text = entry.description
            } else {
                binding.textSlashDescription.visibility = View.GONE
            }

            binding.root.setOnClickListener {
                onSelect(entry)
            }
        }
    }
}
