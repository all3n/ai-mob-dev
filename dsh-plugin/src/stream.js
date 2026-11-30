export class MobileAssistantStream {
  constructor() {
    this.revision = 0
    this.active = null
  }

  accept(frame) {
    if (frame.type === 'start' && frame.revision === 1) this.revision = 0
    if (frame.revision <= this.revision) return
    const contiguous = frame.revision === this.revision + 1
    this.revision = frame.revision
    if (frame.type === 'start') {
      this.active = { attemptId: frame.attemptId, nextIndex: 0, text: '', thinking: '', updatedAt: Date.now() }
      return
    }
    const active = this.active
    if (!contiguous || !active || active.attemptId !== frame.attemptId || frame.index !== active.nextIndex) {
      this.active = null
      return
    }
    if (frame.type === 'end') {
      this.active = null
      return
    }
    if (frame.type !== 'chunk') return
    active.nextIndex += 1
    active.updatedAt = frame.time ?? Date.now()
    if (frame.chunk?.type === 'text-delta') active.text += frame.chunk.text ?? ''
    if (frame.chunk?.type === 'reasoning-delta') active.thinking += frame.chunk.text ?? ''
  }

  snapshot() {
    if (!this.active) return null
    const { text, thinking, updatedAt } = this.active
    return { text, thinking, updatedAt }
  }
}
