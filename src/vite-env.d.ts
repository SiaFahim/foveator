/// <reference types="vite/client" />

declare module 'input-switch-polyfill';
declare module 'input-switch-polyfill/input-switch-polyfill.css';
declare module '@oddbird/popover-polyfill';
declare module './server/imageProxy.mjs' {
  import type { IncomingMessage, ServerResponse } from 'node:http';
  export function validatePublicImageUrl(rawUrl: string): Promise<URL>;
  export function handleImageProxy(req: IncomingMessage, res: ServerResponse): Promise<void>;
}
