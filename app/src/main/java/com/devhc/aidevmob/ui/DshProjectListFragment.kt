package com.devhc.aidevmob.ui

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Toast
import androidx.fragment.app.Fragment
import androidx.recyclerview.widget.LinearLayoutManager
import com.devhc.aidevmob.R
import com.devhc.aidevmob.databinding.DialogDshEndpointBinding
import com.devhc.aidevmob.databinding.DialogDshNewSessionBinding
import com.devhc.aidevmob.databinding.FragmentDshProjectListBinding
import com.devhc.aidevmob.dsh.DshApiClient
import com.devhc.aidevmob.dsh.DshProject
import com.devhc.aidevmob.dsh.DshSessionSummary
import com.devhc.aidevmob.frp.FrpcConfigStore
import com.devhc.aidevmob.settings.AppSettings
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import java.util.concurrent.Executors

class DshProjectListFragment : Fragment() {

    private var _binding: FragmentDshProjectListBinding? = null
    private val binding get() = _binding!!

    private lateinit var apiClient: DshApiClient
    private lateinit var settings: AppSettings
    private lateinit var adapter: DshProjectAdapter
    private var currentProjects: List<DshProject> = emptyList()

    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var polling = false

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (!polling || _binding == null) return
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
    }

    override fun onResume() {
        super.onResume()
        polling = true
        updateEndpointLabel()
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
        val endpoint = apiClient.resolveEndpoint()
        b.textSubtitle.text = getString(R.string.dsh_endpoint_format, endpoint.displayLabel)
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
                updateEndpointLabel()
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
        executor.execute {
            try {
                val sessionId = apiClient.createSession(workspaceId, cwd, prompt)
                mainHandler.post {
                    val bindingNow = _binding ?: return@post
                    bindingNow.swipeRefresh.isRefreshing = false
                    startActivity(
                        Intent(requireContext(), DshSessionActivity::class.java)
                            .putExtra(DshSessionActivity.EXTRA_SESSION_ID, sessionId)
                            .putExtra(DshSessionActivity.EXTRA_SESSION_TITLE, prompt?.takeIf { it.isNotBlank() } ?: projectTitle)
                            .putExtra(DshSessionActivity.EXTRA_SESSION_CWD, cwd.orEmpty())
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

    private fun openSession(session: DshSessionSummary) {
        startActivity(
            Intent(requireContext(), DshSessionActivity::class.java)
                .putExtra(DshSessionActivity.EXTRA_SESSION_ID, session.sessionId)
                .putExtra(DshSessionActivity.EXTRA_SESSION_TITLE, session.title)
                .putExtra(DshSessionActivity.EXTRA_SESSION_CWD, session.cwd)
        )
    }

    companion object {
        private const val POLL_INTERVAL_MS = 3_000L
    }
}
