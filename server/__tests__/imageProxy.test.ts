import { describe, expect, it } from 'vitest';
import { validatePublicImageUrl } from '../imageProxy.mjs';

describe('SSRF-Protected Image Proxy URL Validator', () => {
  it('blocks localhost, private networks, metadata endpoints, and non-http protocols', async () => {
    const blocked = [
      'http://localhost:8080/secret.png',
      'http://127.0.0.1/test.jpg',
      'http://169.254.169.254/computeMetadata/v1/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://10.0.0.5/internal.png',
      'http://192.168.1.1/router.png',
      'http://172.16.0.10/intranet.png',
      'http://[::1]/loopback.png',
      'file:///etc/passwd',
      'https://user:pass@example.com/photo.jpg',
    ];

    for (const url of blocked) {
      await expect(validatePublicImageUrl(url)).rejects.toThrow();
    }
  });
});
