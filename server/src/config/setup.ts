import { saveSetupPaths, setActivePaths, isSetupRequired, setupFields, type SetupInput } from './paths';

/**
 * First-run setup orchestration: holds the startup sequence back until the
 * user has confirmed the three directories, then releases it exactly once.
 */

type StartupHook = () => void;

let startupHook: StartupHook | null = null;
let startupTriggered = false;

export function registerStartupHook(fn: StartupHook): void {
	startupHook = fn;
}

/** Runs the startup sequence once (boot or right after setup completes). */
export function triggerStartup(): void {
	if (startupTriggered) return;
	startupTriggered = true;
	startupHook?.();
}

export interface SetupState {
	required: boolean;
	fields: ReturnType<typeof setupFields>;
}

export function getSetupState(): SetupState {
	return { required: isSetupRequired(), fields: setupFields() };
}

/** Validate + persist the wizard input, then release the startup sequence. */
export function applySetup(input: SetupInput): void {
	if (!isSetupRequired()) {
		throw new Error('setup already completed');
	}
	const paths = saveSetupPaths(input);
	setActivePaths(paths);
	triggerStartup();
}
