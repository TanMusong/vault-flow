/**
 * Startup progress state.
 *
 * The web UI is served before initialization finishes; it polls
 * `GET /api/bootstrap/status` to show the boot progress screen and to know
 * when the real API is ready to accept traffic.
 */

export interface InitStepStatus {
	/** Step id, localized on the client (e.g. "database", "providers", "scheduler") */
	id: string;
	done: boolean;
}

export interface InitStatus {
	/** True once every startup step has completed */
	ready: boolean;
	/** First step not yet done, or null */
	current: string | null;
	steps: InitStepStatus[];
	/** Fatal startup error message, if any */
	error: string | null;
	/** True while first-run path setup has not been completed yet */
	setupRequired: boolean;
}

const steps: InitStepStatus[] = [
	{ id: 'database', done: false },
	{ id: 'providers', done: false },
	{ id: 'scheduler', done: false },
];

let ready = false;
let error: string | null = null;
let setupRequired = false;

function setSetupRequired(required: boolean): void {
	setupRequired = required;
}

function beginStep(id: string): void {
	const step = steps.find(s => s.id === id);
	if (step) step.done = false;
}

function completeStep(id: string): void {
	const step = steps.find(s => s.id === id);
	if (step) step.done = true;
}

function markReady(): void {
	ready = true;
}

function markError(message: string): void {
	error = message;
}

function isReady(): boolean {
	return ready;
}

function getInitStatus(): InitStatus {
	return {
		ready,
		error,
		current: steps.find(s => !s.done)?.id ?? null,
		steps: steps.map(s => ({ ...s })),
		setupRequired,
	};
}

export { beginStep, completeStep, markReady, markError, isReady, getInitStatus, setSetupRequired };
