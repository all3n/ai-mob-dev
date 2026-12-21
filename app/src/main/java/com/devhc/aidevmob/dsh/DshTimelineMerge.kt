package com.devhc.aidevmob.dsh

/**
 * Incremental timeline accumulation for the polling session screen. Backends return only items
 * with `seq > afterSeq` when polled incrementally; new items are appended (or replace an existing
 * item with the same identity when the backend refines it).
 */
object DshTimelineMerge {

    fun itemKey(item: DshTimelineItem): String = "${item.seq}|${item.kind}|${item.callId}"

    fun maxSeq(items: List<DshTimelineItem>): Int = items.maxOfOrNull { it.seq } ?: -1

    fun merge(
        existing: List<DshTimelineItem>,
        incoming: List<DshTimelineItem>
    ): List<DshTimelineItem> {
        if (incoming.isEmpty()) return existing
        val byKey = LinkedHashMap<String, DshTimelineItem>(existing.size + incoming.size)
        for (item in existing) byKey[itemKey(item)] = item
        for (item in incoming) byKey[itemKey(item)] = item
        return byKey.values.sortedBy { it.seq }
    }
}
