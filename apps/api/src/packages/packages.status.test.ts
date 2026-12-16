import { describe, expect, it } from 'vitest';
import { canMovePackage } from './packages.schemas.js';

describe('estados de la cotización de paquete', () => {
  it('una aceptada no vuelve a borrador ni una vencida pasa a aceptada', () => {
    expect(canMovePackage('accepted', 'draft')).toBe(false);
    expect(canMovePackage('expired', 'accepted')).toBe(false);
  });

  it('los pasos normales se permiten', () => {
    expect(canMovePackage('draft', 'sent')).toBe(true);
    expect(canMovePackage('sent', 'accepted')).toBe(true);
    expect(canMovePackage('sent', 'draft')).toBe(true);
    expect(canMovePackage('expired', 'draft')).toBe(true);
    expect(canMovePackage('accepted', 'accepted')).toBe(true);
  });
});
