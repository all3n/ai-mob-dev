package com.devhc.aidevmob.ui

import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ItemDshProjectHeaderBinding
import com.devhc.aidevmob.databinding.ItemDshSessionBinding
import com.devhc.aidevmob.dsh.DshProject
import com.devhc.aidevmob.dsh.DshSessionSummary

class DshProjectAdapter(
    private val onOpenSession: (DshSessionSummary) -> Unit,
    private val onNewSessionInProject: (DshProject) -> Unit
) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {

    sealed class Row {
        data class ProjectHeader(val project: DshProject) : Row()
        data class SessionItem(val session: DshSessionSummary) : Row()
    }

    private val rows = ArrayList<Row>()

    fun submit(projects: List<DshProject>) {
        rows.clear()
        for (project in projects) {
            rows.add(Row.ProjectHeader(project))
            for (session in project.sessions) {
                rows.add(Row.SessionItem(session))
            }
        }
        notifyDataSetChanged()
    }

    override fun getItemCount(): Int = rows.size

    override fun getItemViewType(position: Int): Int = when (rows[position]) {
        is Row.ProjectHeader -> VIEW_TYPE_HEADER
        is Row.SessionItem -> VIEW_TYPE_SESSION
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val inflater = LayoutInflater.from(parent.context)
        return when (viewType) {
            VIEW_TYPE_HEADER -> HeaderHolder(
                ItemDshProjectHeaderBinding.inflate(inflater, parent, false)
            )
            else -> SessionHolder(
                ItemDshSessionBinding.inflate(inflater, parent, false)
            )
        }
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        when (val row = rows[position]) {
            is Row.ProjectHeader -> (holder as HeaderHolder).bind(row.project)
            is Row.SessionItem -> (holder as SessionHolder).bind(row.session)
        }
    }

    private inner class HeaderHolder(
        private val binding: ItemDshProjectHeaderBinding
    ) : RecyclerView.ViewHolder(binding.root) {
        fun bind(project: DshProject) {
            binding.textProjectTitle.text = project.title
            binding.textProjectPath.text = project.path
            binding.buttonNewSessionInProject.setOnClickListener {
                onNewSessionInProject(project)
            }
        }
    }

    private inner class SessionHolder(
        private val binding: ItemDshSessionBinding
    ) : RecyclerView.ViewHolder(binding.root) {
        fun bind(session: DshSessionSummary) {
            val ctx = binding.root.context
            binding.textSessionTitle.text = session.title
            val pendingCount = session.pendingApprovalCount + session.pendingQuestionCount
            binding.textSessionStatus.text = when {
                pendingCount > 0 -> ctx.getString(R.string.dsh_session_status_waiting, pendingCount)
                session.running -> ctx.getString(R.string.dsh_session_status_running)
                else -> ctx.getString(R.string.dsh_session_status_idle)
            }
            binding.textSessionPreview.text = session.lastMessagePreview.ifBlank {
                session.cwd.ifBlank { ctx.getString(R.string.dsh_session_no_messages) }
            }
            binding.root.setOnClickListener {
                onOpenSession(session)
            }
        }
    }

    companion object {
        private const val VIEW_TYPE_HEADER = 1
        private const val VIEW_TYPE_SESSION = 2
    }
}
