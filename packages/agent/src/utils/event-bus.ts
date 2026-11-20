export type EventListener<Event> = (event: Event) => void | Promise<void>


export class EventBus<Event> {
    private listeners = new Set<EventListener<Event>>()

    subscribe(listener: EventListener<Event>): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    async emit(event: Event): Promise<void> {
        for (const listener of [...this.listeners]) {
            try {
                // listener error should be handled by itself
                await listener(event)
            } catch (_) {
                // quiet
            }
        }
    }
}