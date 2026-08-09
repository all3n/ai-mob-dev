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
import com.google.android.material.color.MaterialColors

/**
 * A draggable dot for scrolling long content by hand.
 *
 * The platform scrollbar is a two-pixel hint that cannot be grabbed, which makes a thousand-line file
 * or a directory of hundreds a lot of flinging. This is deliberately large and translucent: big enough
 * to hit with a thumb, faint enough to sit over content without hiding it.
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

    private var target: Target? = null
    private var dragging = false

    /** Offset between the finger and the dot's centre, so grabbing it off-centre doesn't jump. */
    private var grabOffset = 0f

    private val radius = dp(21f)
    private val edgeMargin = dp(10f)

    private val handler = Handler(Looper.getMainLooper())
    private val fadeOut = Runnable { if (!dragging) animate().alpha(0f).setDuration(220).start() }

    init {
        val accent = MaterialColors.getColor(this, androidx.appcompat.R.attr.colorPrimary, 0xFF2F6F5E.toInt())
        fill.color = accent
        fill.alpha = 0x4D
        stroke.color = accent
        stroke.alpha = 0x99
        stroke.strokeWidth = dp(1.5f)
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
        reveal()
    }

    fun attachTo(scroll: ScrollView) {
        target = object : Target {
            override val offset get() = scroll.scrollY
            override val extent get() = scroll.height
            override val range get() = scroll.getChildAt(0)?.height ?: 0
            override fun scrollTo(offset: Int) = scroll.scrollTo(0, offset)
        }
        scroll.setOnScrollChangeListener { _, _, _, _, _ -> reveal() }
        reveal()
    }

    /** Shows the dot and starts the idle countdown; called on every scroll. */
    fun reveal() {
        if (!scrollable()) {
            animate().cancel()
            alpha = 0f
            return
        }
        animate().alpha(1f).setDuration(120).start()
        handler.removeCallbacks(fadeOut)
        handler.postDelayed(fadeOut, IDLE_FADE_MS)
        invalidate()
    }

    /** Nothing to drag when the content barely overflows; a dot there would be pure decoration. */
    private fun scrollable(): Boolean {
        val t = target ?: return false
        return t.range > t.extent * 1.2f && t.extent > 0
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
                handler.removeCallbacks(fadeOut)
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
                handler.postDelayed(fadeOut, IDLE_FADE_MS)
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
        handler.removeCallbacks(fadeOut)
    }

    private fun dp(value: Float) = value * resources.displayMetrics.density

    private companion object {
        const val IDLE_FADE_MS = 1400L
    }
}
