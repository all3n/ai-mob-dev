package com.devhc.aidevmob.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.View
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import com.devhc.aidevmob.R
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.LinkResolver
import io.noties.markwon.Markwon
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.MarkwonSpansFactory
import io.noties.markwon.SoftBreakAddsNewLinePlugin
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TableAwareMovementMethod
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.ext.tables.TableTheme
import io.noties.markwon.ext.tasklist.TaskListPlugin
import io.noties.markwon.linkify.LinkifyPlugin
import io.noties.markwon.movement.MovementMethodPlugin
import org.commonmark.node.Heading

/**
 * Full CommonMark + GFM (Tables, Task Lists, Strikethrough, Linkify, Code Blocks, Soft Breaks)
 * renderer for DeepSeek Harness assistant replies and question details.
 */
class DshMarkdownStyler(context: Context) {

    private val appContext = context.applicationContext
    private val markwon: Markwon

    init {
        val density = context.resources.displayMetrics.density
        fun dp(v: Float): Int = (v * density + 0.5f).toInt()
        fun sp(v: Float): Int = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            v,
            context.resources.displayMetrics
        ).toInt()

        val primaryColor = ContextCompat.getColor(context, R.color.brand_primary)
        val primaryContainer = ContextCompat.getColor(context, R.color.brand_primary_container)
        val surfaceColor = ContextCompat.getColor(context, R.color.brand_surface)
        val onSurfaceColor = ContextCompat.getColor(context, R.color.brand_on_surface)
        val outlineColor = ContextCompat.getColor(context, R.color.brand_outline)

        val tableTheme = TableTheme.Builder()
            .tableCellPadding(dp(8f))
            .tableBorderWidth(dp(1f))
            .tableBorderColor(ColorUtils.setAlphaComponent(outlineColor, 120))
            .tableHeaderRowBackgroundColor(ColorUtils.setAlphaComponent(primaryContainer, 150))
            .tableOddRowBackgroundColor(ColorUtils.setAlphaComponent(surfaceColor, 150))
            .tableEvenRowBackgroundColor(ColorUtils.setAlphaComponent(surfaceColor, 80))
            .build()

        markwon = Markwon.builder(context)
            .usePlugin(SoftBreakAddsNewLinePlugin.create())
            .usePlugin(StrikethroughPlugin.create())
            .usePlugin(TablePlugin.create(tableTheme))
            .usePlugin(TaskListPlugin.create(primaryColor, outlineColor, surfaceColor))
            .usePlugin(LinkifyPlugin.create())
            .usePlugin(MovementMethodPlugin.create(TableAwareMovementMethod.create()))
            .usePlugin(object : AbstractMarkwonPlugin() {
                override fun configureTheme(builder: MarkwonTheme.Builder) {
                    builder
                        .headingBreakHeight(0)
                        .headingTypeface(Typeface.DEFAULT_BOLD)
                        .headingTextSizeMultipliers(
                            floatArrayOf(1.36f, 1.22f, 1.12f, 1.05f, 1.0f, 0.95f)
                        )
                        .linkColor(primaryColor)
                        .isLinkUnderlined(true)
                        .blockMargin(dp(10f))
                        .blockQuoteColor(primaryColor)
                        .blockQuoteWidth(dp(3f))
                        .listItemColor(primaryColor)
                        .bulletWidth(dp(6f))
                        .codeTextColor(onSurfaceColor)
                        .codeBackgroundColor(ColorUtils.setAlphaComponent(surfaceColor, 225))
                        .codeBlockTextColor(onSurfaceColor)
                        .codeBlockBackgroundColor(surfaceColor)
                        .codeBlockMargin(dp(10f))
                        .codeTypeface(Typeface.MONOSPACE)
                        .codeBlockTypeface(Typeface.MONOSPACE)
                        .codeTextSize(sp(12.5f))
                        .codeBlockTextSize(sp(12.5f))
                        .thematicBreakColor(ColorUtils.setAlphaComponent(outlineColor, 110))
                        .thematicBreakHeight(dp(1f))
                }

                override fun configureSpansFactory(builder: MarkwonSpansFactory.Builder) {
                    builder.appendFactory(Heading::class.java) { _, _ ->
                        ForegroundColorSpan(primaryColor)
                    }
                }

                override fun configureConfiguration(builder: MarkwonConfiguration.Builder) {
                    builder.linkResolver(SafeLinkResolver(appContext))
                }
            })
            .build()
    }

    fun renderInto(textView: TextView, markdown: String) {
        textView.setOnClickListener(null)
        textView.isClickable = false
        textView.setTextIsSelectable(false)
        markwon.setMarkdown(textView, markdown)
    }

    fun renderPlainInto(textView: TextView, text: String) {
        textView.movementMethod = null
        textView.setOnClickListener(null)
        textView.isClickable = false
        textView.setTextIsSelectable(false)
        textView.text = text
    }

    private class SafeLinkResolver(
        private val appContext: Context
    ) : LinkResolver {
        override fun resolve(view: View, link: String) {
            val trimmed = link.trim()
            if (trimmed.isEmpty()) return
            val uri = runCatching { Uri.parse(trimmed) }.getOrNull()
            val scheme = uri?.scheme?.lowercase()
            if (uri != null && (scheme == "http" || scheme == "https" || scheme == "mailto")) {
                val opened = runCatching {
                    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    view.context.startActivity(intent)
                }.isSuccess
                if (opened) return
            }

            // Local file:// links or non-browser URIs emitted by coding agents are copied safely.
            val copyValue = if (scheme == "file") uri.path ?: trimmed else trimmed
            copyToClipboard(view.context, copyValue, appContext.getString(R.string.dsh_copied_link, copyValue))
        }
    }

    companion object {
        fun copyToClipboard(context: Context, value: String, toastMessage: String) {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            clipboard?.setPrimaryClip(ClipData.newPlainText("dsh", value))
            Toast.makeText(context, toastMessage, Toast.LENGTH_SHORT).show()
        }
    }
}
