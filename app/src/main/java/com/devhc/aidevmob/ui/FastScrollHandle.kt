package com.devhc.aidevmob.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import android.widget.ScrollView
import androidx.recyclerview.widget.RecyclerView
import com.termux.view.TerminalView
import com.google.android.material.color.MaterialColors

/**
 * A draggable dot for scrolling long content by hand.
 *
 * The platform scrollbar is a two-pixel hint that cannot be grabbed, which makes a thousand-line file
 * or a directory of hundreds a lot of flinging.
 *
 * It stays on screen the whole time the content is scrollable, dimmed while idle and solid while in
 * use. An earlier version only appeared during a scroll and faded a moment later, which put it out of
 * sight exactly when someone reached for it - a control you have to already know about is not a
 * control.
 *
 * Sits as an overlay above whatever it scrolls, and only takes the touches that land on the dot itself
 * - everything else falls through to the list, so ordinary scrolling is untouched.
 */
class FastScrollHandle @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    /** What the handle scrolls. Both implementations report in pixels. */
    private interface Target {
        /** How far down the content currently is. */
        val offset: Int
        /** Height of the visible window. */
        val extent: Int
        /** Total height of the content. */
        val range: Int
        fun scrollTo(offset: Int)
    }

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val grip = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }

    private var target: Target? = null
    private var dragging = false

    /** Offset between the finger and the dot's centre, so grabbing it off-centre doesn't jump. */
    private var grabOffset = 0f

    private val radius = dp(21f)
    private val edgeMargin = dp(10f)

    private val handler = Handler(Looper.getMainLooper())

    /** Back to the resting alpha, not to invisible: the dot has to remain findable. */
    private val settle = Runnable {
        if (!dragging) animate().alpha(IDLE_ALPHA).setDuration(260).start()
    }

    init {
        val accent = MaterialColors.getColor(this, androidx.appcompat.R.attr.colorPrimary, 0xFF2F6F5E.toInt())
        fill.color = accent
        fill.alpha = 0xD8
        stroke.color = 0xFFFFFFFF.toInt()
        stroke.alpha = 0xCC
        stroke.strokeWidth = dp(2f)
        grip.color = 0xFFFFFFFF.toInt()
        grip.strokeWidth = dp(2f)
        // A soft shadow keeps the dot legible over both a white listing and a dark code pane.
        fill.setShadowLayer(dp(6f), 0f, dp(2f), 0x59000000)
        setLayerType(LAYER_TYPE_SOFTWARE, null)
        alpha = 0f
    }

    fun attachTo(list: RecyclerView) {
        target = object : Target {
            override val offset get() = list.computeVerticalScrollOffset()
            override val extent get() = list.computeVerticalScrollExtent()
            override val range get() = list.computeVerticalScrollRange()
            // Relative: RecyclerView has no absolute scroll, and with uniform rows this lands exactly.
            override fun scrollTo(offset: Int) = list.scrollBy(0, offset - this.offset)
        }
        list.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) = reveal()
        })
        // Rows arrive after this call, so "is there anything to scroll" is only answerable later.
        list.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> settleNow() }
        settleNow()
    }

    /**
     * The terminal scrolls in rows rather than pixels and drives none of the platform scroll
     * machinery, so it reports rows here - the handle only ever works in fractions, so the unit does
     * not matter as long as all three agree.
     */
    fun attachTo(terminal: TerminalView) {
        target = object : Target {
            override val offset get() = terminal.scrollOffsetRows
            override val extent get() = terminal.scrollExtentRows
            override val range get() = terminal.scrollRangeRows
            override fun scrollTo(offset: Int) = terminal.setScrollOffsetRows(offset)
        }
        // The terminal moves mTopRow directly instead of scrolling the view, so no scroll callback
        // ever fires. It does redraw on every change, which is close enough to watch for.
        var lastOffset = Int.MIN_VALUE
        terminal.viewTreeObserver.addOnPreDrawListener {
            val now = terminal.scrollOffsetRows
            if (now != lastOffset) {
                lastOffset = now
                // Cursor blinks redraw too; only an actual move should wake the handle.
                if (!dragging) reveal() else invalidate()
            }
            true
        }
        settleNow()
    }

    fun attachTo(scroll: ScrollView) {
        target = object : Target {
            override val offset get() = scroll.scrollY
            override val extent get() = scroll.height
            override val range get() = scroll.getChildAt(0)?.height ?: 0
            override fun scrollTo(offset: Int) = scroll.scrollTo(0, offset)
        }
        scroll.setOnScrollChangeListener { _, _, _, _, _ -> reveal() }
        scroll.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> settleNow() }
        settleNow()
    }

    /** Brings the dot to full strength and starts the settle timer; called on every scroll. */
    fun reveal() {
        if (!scrollable()) {
            animate().cancel()
            alpha = 0f
            return
        }
        animate().alpha(1f).setDuration(120).start()
        handler.removeCallbacks(settle)
        handler.postDelayed(settle, SETTLE_DELAY_MS)
        invalidate()
    }

    /**
     * Nothing to drag when the content barely overflows.
     *
     * Proportional rather than a fixed distance, because the targets do not share a unit: lists and
     * text report pixels, the terminal reports rows. A fixed 24dp would mean "70 rows of scrollback"
     * there and hide the handle almost always.
     */
    private fun scrollable(): Boolean {
        val t = target ?: return false
        if (t.extent <= 0) return false
        val minOverflow = (t.extent / 20).coerceAtLeast(1)
        return t.range > t.extent + minOverflow
    }

    // Sizing arrives after attach, so this is usually where the dot first becomes visible.
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        post { settleNow() }
    }

    /** Shows the dot at its resting strength without the temporary highlight. */
    fun settleNow() {
        if (!scrollable()) {
            alpha = 0f
            return
        }
        animate().alpha(IDLE_ALPHA).setDuration(160).start()
        invalidate()
    }

    private fun centreY(): Float {
        val t = target ?: return radius
        val scrollable = (t.range - t.extent).coerceAtLeast(1)
        val fraction = (t.offset.toFloat() / scrollable).coerceIn(0f, 1f)
        return radius + fraction * (height - 2 * radius)
    }

    private fun centreX(): Float = width - edgeMargin - radius

    override fun onDraw(canvas: Canvas) {
        if (!scrollable()) return
        val cx = centreX()
        val cy = centreY()
        canvas.drawCircle(cx, cy, radius, fill)
        canvas.drawCircle(cx, cy, radius, stroke)

        // Two chevrons: says "drag me up or down" where a plain disc says nothing.
        val arm = dp(5f)
        val gap = dp(5f)
        canvas.drawLine(cx - arm, cy - gap, cx, cy - gap - arm * 0.8f, grip)
        canvas.drawLine(cx, cy - gap - arm * 0.8f, cx + arm, cy - gap, grip)
        canvas.drawLine(cx - arm, cy + gap, cx, cy + gap + arm * 0.8f, grip)
        canvas.drawLine(cx, cy + gap + arm * 0.8f, cx + arm, cy + gap, grip)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val t = target ?: return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // Only claim the gesture when it starts on the dot; anything else is the list's.
                if (!scrollable() || !touchesDot(event.x, event.y)) return false
                dragging = true
                grabOffset = event.y - centreY()
                parent.requestDisallowInterceptTouchEvent(true)
                handler.removeCallbacks(settle)
                animate().alpha(1f).setDuration(80).start()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                if (!dragging) return false
                val travel = (height - 2 * radius).coerceAtLeast(1f)
                val fraction = ((event.y - grabOffset - radius) / travel).coerceIn(0f, 1f)
                t.scrollTo((fraction * (t.range - t.extent)).toInt())
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (!dragging) return false
                dragging = false
                parent.requestDisallowInterceptTouchEvent(false)
                handler.postDelayed(settle, SETTLE_DELAY_MS)
                return true
            }
        }
        return false
    }

    /** Generous by a finger's worth: the drawn circle is the target, not the limit. */
    private fun touchesDot(x: Float, y: Float): Boolean {
        val dx = x - centreX()
        val dy = y - centreY()
        val reach = radius + dp(8f)
        return dx * dx + dy * dy <= reach * reach
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        handler.removeCallbacks(settle)
    }

    private fun dp(value: Float) = value * resources.displayMetrics.density

    private companion object {
        /** Resting strength: clearly present, still readable through. */
        const val IDLE_ALPHA = 0.72f
        const val SETTLE_DELAY_MS = 900L
    }
}
