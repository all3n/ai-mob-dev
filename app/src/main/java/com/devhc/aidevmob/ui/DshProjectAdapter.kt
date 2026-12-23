package com.devhc.aidevmob.ui

import android.content.Context
import android.content.res.ColorStateList
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.RecyclerView
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.ItemDshProjectHeaderBinding
import com.devhc.aidevmob.databinding.ItemDshSessionBinding
import com.devhc.aidevmob.dsh.DshProject
import com.devhc.aidevmob.dsh.DshSessionSummary
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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
        val next = ArrayList<Row>()
        for (project in projects) {
            next.add(Row.ProjectHeader(project))
            for (session in project.sessions) {
                next.add(Row.SessionItem(session))
            }
        }
        // Diff so the 3s background poll does not rebind the whole list and jump the scroll position.
        val diff = DiffUtil.calculateDiff(object : DiffUtil.Callback() {
            override fun getOldListSize(): Int = rows.size

            override fun getNewListSize(): Int = next.size

            override fun areItemsTheSame(oldItemPosition: Int, newItemPosition: Int): Boolean {
                val old = rows[oldItemPosition]
                val new = next[newItemPosition]
                return when {
                    old is Row.ProjectHeader && new is Row.ProjectHeader -> old.project.id == new.project.id
                    old is Row.SessionItem && new is Row.SessionItem -> old.session.sessionId == new.session.sessionId
                    else -> false
                }
            }

            override fun areContentsTheSame(oldItemPosition: Int, newItemPosition: Int): Boolean {
                return rows[oldItemPosition] == next[newItemPosition]
            }
        })
        rows.clear()
        rows.addAll(next)
        diff.dispatchUpdatesTo(this)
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
            val ctx = binding.root.context
            binding.textProjectTitle.text = project.title
            binding.textProjectPath.text = project.path
            binding.textProjectPath.visibility = if (project.path.isBlank()) View.GONE else View.VISIBLE
            binding.textSessionCount.text = ctx.getString(R.string.dsh_sessions_count_fmt, project.sessions.size)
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
            val time = relativeTime(ctx, session.updatedAt)
            binding.textSessionTime.text = time
            binding.textSessionTime.visibility = if (time.isBlank()) View.GONE else View.VISIBLE
            binding.textSessionPreview.text = session.lastMessagePreview.ifBlank {
                session.cwd.ifBlank { ctx.getString(R.string.dsh_session_no_messages) }
            }

            val pendingCount = session.pendingApprovalCount + session.pendingQuestionCount
            val statusText: String
            val bgRes: Int
            val fgRes: Int
            val iconBgRes: Int
            when {
                pendingCount > 0 -> {
                    statusText = ctx.getString(R.string.dsh_session_status_waiting, pendingCount)
                    bgRes = R.color.agent_status_pending_bg
                    fgRes = R.color.agent_status_pending_fg
                    iconBgRes = R.color.agent_status_pending_bg
                }
                session.running -> {
                    statusText = ctx.getString(R.string.dsh_session_status_running)
                    bgRes = R.color.agent_status_run_bg
                    fgRes = R.color.agent_status_run_fg
                    iconBgRes = R.color.agent_icon_bg_agent
                }
                else -> {
                    statusText = ctx.getString(R.string.dsh_session_status_idle)
                    bgRes = R.color.agent_status_neutral_bg
                    fgRes = R.color.agent_status_neutral_fg
                    iconBgRes = R.color.agent_icon_bg_agent
                }
            }
            val fg = ContextCompat.getColor(ctx, fgRes)
            binding.textSessionStatus.text = statusText
            binding.textSessionStatus.backgroundTintList = ColorStateList.valueOf(ContextCompat.getColor(ctx, bgRes))
            binding.textSessionStatus.setTextColor(fg)
            binding.imageSessionIcon.backgroundTintList = ColorStateList.valueOf(ContextCompat.getColor(ctx, iconBgRes))
            binding.imageSessionIcon.imageTintList = ColorStateList.valueOf(
                if (pendingCount > 0) fg else ContextCompat.getColor(ctx, R.color.brand_primary)
            )

            binding.root.setOnClickListener {
                onOpenSession(session)
            }
        }
    }

    private fun relativeTime(ctx: Context, timestamp: Long): String {
        if (timestamp <= 0) return ""
        val now = System.currentTimeMillis()
        val diff = now - timestamp
        if (diff < 0) {
            return SimpleDateFormat("MM-dd", Locale.getDefault()).format(Date(timestamp))
        }
        val minutes = diff / 60_000L
        val hours = diff / 3_600_000L
        val days = diff / 86_400_000L
        return when {
            diff < 60_000L -> ctx.getString(R.string.dsh_time_just_now)
            minutes < 60 -> ctx.getString(R.string.dsh_time_minutes_fmt, minutes)
            hours < 24 -> ctx.getString(R.string.dsh_time_hours_fmt, hours)
            days == 1L -> ctx.getString(R.string.dsh_time_yesterday)
            days < 7 -> ctx.getString(R.string.dsh_time_days_fmt, days)
            else -> SimpleDateFormat("MM-dd", Locale.getDefault()).format(Date(timestamp))
        }
    }

    companion object {
        private const val VIEW_TYPE_HEADER = 1
        private const val VIEW_TYPE_SESSION = 2
    }
}
