import type { IncomingMessage, ServerResponse } from 'node:http';

export function validatePublicImageUrl(rawUrl: string): Promise<URL>;
export function handleImageProxy(req: IncomingMessage, res: ServerResponse): Promise<void>;
