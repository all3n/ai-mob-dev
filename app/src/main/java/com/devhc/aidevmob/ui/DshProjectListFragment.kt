package com.devhc.aidevmob.ui

import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.fragment.app.Fragment
import androidx.recyclerview.widget.LinearLayoutManager
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.DialogDshEndpointBinding
import com.devhc.aidevmob.databinding.DialogDshNewSessionBinding
import com.devhc.aidevmob.databinding.FragmentDshProjectListBinding
import com.devhc.aidevmob.dsh.DshApiClient
import com.devhc.aidevmob.dsh.DshBackend
import com.devhc.aidevmob.dsh.DshGatewayHealth
import com.devhc.aidevmob.dsh.DshProject
import com.devhc.aidevmob.dsh.DshSessionSummary
import com.devhc.aidevmob.frp.FrpcConfigStore
import com.devhc.aidevmob.settings.AppSettings
import com.google.android.material.chip.Chip
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import java.util.concurrent.Executors

class DshProjectListFragment : Fragment() {

    private var _binding: FragmentDshProjectListBinding? = null
    private val binding get() = _binding!!

    private lateinit var apiClient: DshApiClient
    private lateinit var settings: AppSettings
    private lateinit var adapter: DshProjectAdapter
    private var currentProjects: List<DshProject> = emptyList()
    private var gatewayHealth: DshGatewayHealth? = null
    private var lastResolvedBackend: String? = null

    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var polling = false
    private var pollTick = 0

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (!polling || _binding == null) return
            pollTick++
            if (pollTick % HEALTH_EVERY_POLLS == 1) {
                loadGatewayHealth()
            }
            loadProjects(showSpinner = false)
            mainHandler.postDelayed(this, POLL_INTERVAL_MS)
        }
    }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View {
        _binding = FragmentDshProjectListBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        val appContext = requireContext().applicationContext
        apiClient = DshApiClient(appContext)
        settings = AppSettings(appContext)

        adapter = DshProjectAdapter(
            onOpenSession = ::openSession,
            onNewSessionInProject = ::showNewSessionDialog
        )
        binding.recyclerProjects.layoutManager = LinearLayoutManager(requireContext())
        binding.recyclerProjects.adapter = adapter
        binding.fastScroll.attachTo(binding.recyclerProjects)

        binding.swipeRefresh.setOnRefreshListener {
            loadProjects(showSpinner = true)
        }

        binding.buttonEndpoint.setOnClickListener {
            showEndpointDialog()
        }

        binding.fabNewSession.setOnClickListener {
            val defaultProject = currentProjects.firstOrNull()
            showNewSessionDialog(defaultProject)
        }

        updateEndpointLabel()
        renderBackendChips()
    }

    override fun onResume() {
        super.onResume()
        polling = true
        updateEndpointLabel()
        renderBackendChips()
        loadGatewayHealth()
        loadProjects(showSpinner = currentProjects.isEmpty())
        mainHandler.removeCallbacks(pollRunnable)
        mainHandler.postDelayed(pollRunnable, POLL_INTERVAL_MS)
    }

    override fun onPause() {
        super.onPause()
        polling = false
        mainHandler.removeCallbacks(pollRunnable)
    }

    override fun onDestroyView() {
        super.onDestroyView()
        polling = false
        mainHandler.removeCallbacks(pollRunnable)
        _binding = null
    }

    override fun onDestroy() {
        super.onDestroy()
        executor.shutdownNow()
    }

    private fun updateEndpointLabel() {
        val b = _binding ?: return
        val ctx = b.root.context
        val endpoint = apiClient.resolveEndpoint()
        val backend = DshBackend.normalize(settings.dshBackend)
        val resolved = gatewayHealth?.autoResolvedBackend()
        val backendLabel = when {
            backend == DshBackend.AUTO && resolved != null ->
                ctx.getString(R.string.dsh_backend_auto_resolved_fmt, DshBackendUi.label(ctx, resolved))
            backend == DshBackend.AUTO && gatewayHealth?.hasBackendStatus == true ->
                ctx.getString(R.string.dsh_backend_auto_unavailable)
            else -> DshBackendUi.label(ctx, backend)
        }
        b.textSubtitle.text = getString(
            R.string.dsh_endpoint_format,
            "${endpoint.displayLabel} · $backendLabel"
        )
    }

    private fun renderBackendChips() {
        val b = _binding ?: return
        val ctx = b.root.context
        val selected = DshBackend.normalize(settings.dshBackend)
        val health = gatewayHealth
        val hasHealth = health != null && health.hasBackendStatus
        val density = ctx.resources.displayMetrics.density
        b.layoutBackendChips.removeAllViews()
        for (id in DshBackend.ALL) {
            val selectedChip = id == selected
            val online: Boolean? = when {
                !hasHealth -> null
                DshBackend.isAuto(id) -> health?.autoResolvedBackend() != null
                else -> health?.isAvailable(id) == true
            }
            val label = if (DshBackend.isAuto(id)) {
                DshBackendUi.chipLabel(ctx, id, health)
            } else {
                DshBackendUi.label(ctx, id)
            }
            val chip = Chip(ctx).apply {
                text = label
                isCheckable = true
                isChecked = selectedChip
                setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 13f)
                chipMinHeight = 32f * density
                chipStartPadding = 10f * density
                chipEndPadding = 12f * density
                textStartPadding = 6f * density
                textEndPadding = 0f
                setEnsureMinTouchTargetSize(false)
                chipBackgroundColor = ColorStateList.valueOf(
                    ContextCompat.getColor(
                        ctx,
                        if (selectedChip) R.color.brand_primary_container else R.color.brand_surface
                    )
                )
                setTextColor(
                    ContextCompat.getColor(
                        ctx,
                        if (selectedChip) R.color.brand_on_primary_container else R.color.brand_on_surface
                    )
                )
                if (selectedChip) {
                    chipStrokeWidth = 0f
                } else {
                    chipStrokeWidth = 1f * density
                    chipStrokeColor = ColorStateList.valueOf(ContextCompat.getColor(ctx, R.color.agent_card_stroke))
                }
                setChipIconVisible(true)
                setChipIcon(
                    ContextCompat.getDrawable(
                        ctx,
                        if (online == false) R.drawable.ic_agent_status_dot_outline else R.drawable.ic_agent_status_dot
                    )
                )
                setChipIconTint(
                    ColorStateList.valueOf(
                        ContextCompat.getColor(
                            ctx,
                            if (online == true) R.color.agent_dot_online else R.color.agent_dot_offline
                        )
                    )
                )
                layoutParams = android.view.ViewGroup.MarginLayoutParams(
                    android.view.ViewGroup.MarginLayoutParams.WRAP_CONTENT,
                    android.view.ViewGroup.MarginLayoutParams.WRAP_CONTENT
                ).apply {
                    marginEnd = (8f * density).toInt()
                }
                setOnClickListener { selectBackend(id) }
            }
            b.layoutBackendChips.addView(chip)
        }
    }

    private fun selectBackend(id: String) {
        val normalized = DshBackend.normalize(id)
        val previous = DshBackend.normalize(settings.dshBackend)
        if (normalized == previous) {
            renderBackendChips()
            return
        }
        settings.dshBackend = normalized
        currentProjects = emptyList()
        adapter.submit(emptyList())
        renderBackendChips()
        updateEndpointLabel()

        val ctx = _binding?.root?.context ?: return
        val health = gatewayHealth
        if (normalized != DshBackend.AUTO &&
            health != null &&
            health.hasBackendStatus &&
            health.isAvailable(normalized) == false
        ) {
            Toast.makeText(
                ctx,
                getString(
                    R.string.dsh_backend_offline_warning,
                    DshBackendUi.label(ctx, normalized)
                ),
                Toast.LENGTH_SHORT
            ).show()
        }
        loadGatewayHealth()
        loadProjects(showSpinner = true)
    }

    private fun loadGatewayHealth() {
        executor.execute {
            val health = apiClient.getGatewayHealth()
            mainHandler.post {
                if (_binding == null) return@post
                val previousResolved = lastResolvedBackend
                val resolved = health?.autoResolvedBackend()
                gatewayHealth = health
                lastResolvedBackend = resolved
                renderBackendChips()
                updateEndpointLabel()
                if (DshBackend.isAuto(settings.dshBackend) &&
                    previousResolved != null &&
                    resolved != null &&
                    previousResolved != resolved
                ) {
                    currentProjects = emptyList()
                    adapter.submit(emptyList())
                    loadProjects(showSpinner = true)
                }
            }
        }
    }

    private fun loadProjects(showSpinner: Boolean) {
        val b = _binding ?: return
        if (showSpinner) {
            b.swipeRefresh.isRefreshing = true
        }
        executor.execute {
            try {
                val projects = apiClient.listProjects()
                mainHandler.post {
                    val bindingNow = _binding ?: return@post
                    bindingNow.swipeRefresh.isRefreshing = false
                    currentProjects = projects
                    adapter.submit(projects)
                    val totalSessions = projects.sumOf { it.sessions.size }
                    bindingNow.textEmpty.visibility =
                        if (projects.isEmpty() || (projects.size == 1 && totalSessions == 0 && projects[0].id == "__ungrouped__")) {
                            View.VISIBLE
                        } else {
                            View.GONE
                        }
                    updateEndpointLabel()
                }
            } catch (e: Exception) {
                mainHandler.post {
                    val bindingNow = _binding ?: return@post
                    bindingNow.swipeRefresh.isRefreshing = false
                    val errText = e.message ?: getString(R.string.error_unknown)
                    bindingNow.textSubtitle.text = getString(R.string.dsh_error_load, errText)
                    if (currentProjects.isEmpty()) {
                        bindingNow.textEmpty.visibility = View.VISIBLE
                    }
                }
            }
        }
    }

    private fun showEndpointDialog() {
        val ctx = requireContext()
        val dialogBinding = DialogDshEndpointBinding.inflate(layoutInflater)
        val tunnels = FrpcConfigStore(ctx.applicationContext).list()
        val labels = ArrayList<String>(tunnels.size + 1)
        labels.add(getString(R.string.dsh_endpoint_direct))
        for (tunnel in tunnels) {
            labels.add("${tunnel.displayName} (127.0.0.1:${tunnel.bindPort})")
        }
        dialogBinding.spinnerTunnel.adapter = ArrayAdapter(
            ctx,
            android.R.layout.simple_spinner_dropdown_item,
            labels
        )

        val currentTunnelId = settings.dshTunnelId
        val selectedIndex = if (currentTunnelId != null) {
            tunnels.indexOfFirst { it.id == currentTunnelId }.let { if (it >= 0) it + 1 else 0 }
        } else {
            0
        }
        dialogBinding.spinnerTunnel.setSelection(selectedIndex)
        dialogBinding.editHost.setText(settings.dshHost)
        dialogBinding.editPort.setText(settings.dshPort.toString())
        dialogBinding.editToken.setText(settings.dshToken.orEmpty())

        fun updateDirectFieldsVisibility(position: Int) {
            val isDirect = position == 0
            dialogBinding.layoutHost.visibility = if (isDirect) View.VISIBLE else View.GONE
            dialogBinding.layoutPort.visibility = if (isDirect) View.VISIBLE else View.GONE
        }
        updateDirectFieldsVisibility(selectedIndex)

        dialogBinding.spinnerTunnel.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                updateDirectFieldsVisibility(position)
            }

            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }

        MaterialAlertDialogBuilder(ctx)
            .setTitle(R.string.dsh_endpoint_dialog_title)
            .setView(dialogBinding.root)
            .setNegativeButton(R.string.action_cancel, null)
            .setPositiveButton(R.string.action_save) { _, _ ->
                val pos = dialogBinding.spinnerTunnel.selectedItemPosition
                if (pos > 0 && pos - 1 < tunnels.size) {
                    settings.dshTunnelId = tunnels[pos - 1].id
                } else {
                    settings.dshTunnelId = null
                    settings.dshHost = dialogBinding.editHost.text?.toString()?.trim()
                        ?.ifBlank { AppSettings.DEFAULT_DSH_HOST } ?: AppSettings.DEFAULT_DSH_HOST
                    val parsedPort = dialogBinding.editPort.text?.toString()?.trim()?.toIntOrNull()
                        ?: AppSettings.DEFAULT_DSH_PORT
                    settings.dshPort = parsedPort
                }
                settings.dshToken = dialogBinding.editToken.text?.toString()?.trim()
                gatewayHealth = null
                updateEndpointLabel()
                renderBackendChips()
                loadGatewayHealth()
                loadProjects(showSpinner = true)
            }
            .show()
    }

    private fun showNewSessionDialog(project: DshProject?) {
        val ctx = requireContext()
        val dialogBinding = DialogDshNewSessionBinding.inflate(layoutInflater)
        val projectTitle = project?.title ?: getString(R.string.dsh_title)
        dialogBinding.editCwd.setText(project?.path.orEmpty())

        MaterialAlertDialogBuilder(ctx)
            .setTitle(getString(R.string.dsh_new_session_title, projectTitle))
            .setView(dialogBinding.root)
            .setNegativeButton(R.string.action_cancel, null)
            .setPositiveButton(R.string.dsh_action_create) { _, _ ->
                val cwd = dialogBinding.editCwd.text?.toString()?.trim()
                val prompt = dialogBinding.editPrompt.text?.toString()?.trim()
                val workspaceId = project?.id?.takeIf { it != "__ungrouped__" && cwd == project.path }
                createNewSession(workspaceId, cwd, prompt, projectTitle)
            }
            .show()
    }

    private fun createNewSession(workspaceId: String?, cwd: String?, prompt: String?, projectTitle: String) {
        val b = _binding ?: return
        b.swipeRefresh.isRefreshing = true
        val targetBackend = sessionBackendForIntent()
        val appContext = requireContext().applicationContext
        // Create the session on the same concrete backend that the session screen pins, so an
        // `auto` switch right after creation cannot route the new session id to another backend.
        val createClient = if (targetBackend == DshBackend.AUTO) {
            apiClient
        } else {
            DshApiClient(appContext).apply { backendOverride = targetBackend }
        }
        executor.execute {
            try {
                val sessionId = createClient.createSession(workspaceId, cwd, prompt)
                mainHandler.post {
                    val bindingNow = _binding ?: return@post
                    bindingNow.swipeRefresh.isRefreshing = false
                    startActivity(
                        Intent(requireContext(), DshSessionActivity::class.java)
                            .putExtra(DshSessionActivity.EXTRA_SESSION_ID, sessionId)
                            .putExtra(DshSessionActivity.EXTRA_SESSION_TITLE, prompt?.takeIf { it.isNotBlank() } ?: projectTitle)
                            .putExtra(DshSessionActivity.EXTRA_SESSION_CWD, cwd.orEmpty())
                            .putExtra(DshSessionActivity.EXTRA_BACKEND, targetBackend)
                    )
                }
            } catch (e: Exception) {
                mainHandler.post {
                    val bindingNow = _binding ?: return@post
                    bindingNow.swipeRefresh.isRefreshing = false
                    Toast.makeText(
                        requireContext(),
                        getString(R.string.dsh_error_action, e.message ?: getString(R.string.error_unknown)),
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }

    /** Concrete backend to pin for a session; in `auto` mode uses the currently resolved one. */
    private fun sessionBackendForIntent(): String {
        val selected = DshBackend.normalize(settings.dshBackend)
        if (selected != DshBackend.AUTO) return selected
        return gatewayHealth?.autoResolvedBackend() ?: DshBackend.AUTO
    }

    private fun openSession(session: DshSessionSummary) {
        startActivity(
            Intent(requireContext(), DshSessionActivity::class.java)
                .putExtra(DshSessionActivity.EXTRA_SESSION_ID, session.sessionId)
                .putExtra(DshSessionActivity.EXTRA_SESSION_TITLE, session.title)
                .putExtra(DshSessionActivity.EXTRA_SESSION_CWD, session.cwd)
                .putExtra(DshSessionActivity.EXTRA_BACKEND, sessionBackendForIntent())
        )
    }

    companion object {
        private const val POLL_INTERVAL_MS = 3_000L
        private const val HEALTH_EVERY_POLLS = 3
    }
}
