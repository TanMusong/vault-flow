import { Router } from 'express';
import { events, SSE_EVENT_NAMES } from '../events';

export const eventsRouter: Router = Router();

/** Server-sent events stream — the single event-name list lives in events.ts. */
eventsRouter.get('/api/events', (req, res) => {
	res.setHeader('Content-Type', 'text/event-stream');
	res.setHeader('Cache-Control', 'no-cache');
	res.setHeader('Connection', 'keep-alive');
	res.setHeader('X-Accel-Buffering', 'no');
	res.flushHeaders?.();

	const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : undefined;
	const listeners: Array<{ event: string; handler: (data: unknown) => void }> = [];
	for (const eventName of SSE_EVENT_NAMES) {
		const handler = (data: unknown) => {
			const event = data as Record<string, unknown>;
			if (taskId && event.taskId !== taskId) return;
			res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
		};
		listeners.push({ event: eventName, handler });
		events.on(eventName, handler);
	}

	const heartbeat = setInterval(() => {
		res.write(': heartbeat\n\n');
	}, 30000);

	req.on('close', () => {
		clearInterval(heartbeat);
		for (const { event, handler } of listeners) {
			events.off(event, handler);
		}
	});
});
