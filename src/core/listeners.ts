/** @internal */
export class Listeners<Payload = void> {
	private readonly listeners = new Set<(payload: Payload) => void>();

	on(listener: (payload: Payload) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	emit(payload: Payload): void {
		this.listeners.forEach(listener => listener(payload));
	}
}
