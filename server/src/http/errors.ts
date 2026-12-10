import type { Request, Response, NextFunction, RequestHandler } from 'express';

/** HTTP error with a status code — the error middleware renders it as { message }. */
export class ApiError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

/**
 * Wrap an async route handler: handlers simply `return` their JSON body
 * (or call res.* for streams) and throw ApiError for failures.
 *
 * Handlers see every route param as `string`: all routes use plain `:name`
 * captures, and the wide `string | string[]` default (wildcard paths) would
 * otherwise bleed into every param access. The narrowing lives here, once,
 * because the matcher's overload inference does not propagate route-param
 * types through this wrapper.
 */
export function asyncRoute(
	fn: (req: Request<Record<string, string>>, res: Response) => Promise<unknown> | unknown,
): RequestHandler {
	return (req, res, next) => {
		Promise.resolve()
			.then(() => fn(req as Request<Record<string, string>>, res))
			.then((out) => {
				if (out !== undefined && !res.writableEnded) res.json(out);
			})
			.catch(next);
	};
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
	if (err instanceof ApiError) {
		res.status(err.status).json({ message: err.message });
		return;
	}
	console.error('[http] unhandled route error:', err);
	res.status(500).json({ message: (err as Error)?.message || 'Internal error' });
}
