import { describe, expect, it } from 'vitest';
import { SELLER_RATE_LIMIT_KEY } from '../throttler/seller-rate-limit.guard.js';
import { BrandAssetsController } from './brand-assets.controller.js';

describe('POST /tenants/:id/brand-assets', () => {
  it('tiene tope por usuario: cada subida escribe en el disco', () => {
    const handler = Object.getOwnPropertyDescriptor(BrandAssetsController.prototype, 'upload')
      ?.value as object;
    const options: unknown = Reflect.getMetadata(SELLER_RATE_LIMIT_KEY, handler);
    expect(options).toMatchObject({ bucket: 'brand-assets-upload', limit: 20, ttlMs: 60_000 });
  });
});
