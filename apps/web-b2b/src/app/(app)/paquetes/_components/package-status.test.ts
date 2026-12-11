import { describe, expect, it } from 'vitest';
import { allowedTransitions, canEditItems, canTransition, reopenPatch } from './package-status';

describe('transiciones de la cotización de paquete', () => {
  it('sigue la tabla del API', () => {
    expect(allowedTransitions('draft')).toEqual(['sent', 'accepted']);
    expect(allowedTransitions('sent')).toEqual(['accepted', 'draft', 'expired']);
    expect(allowedTransitions('accepted')).toEqual([]);
    expect(allowedTransitions('expired')).toEqual(['draft']);
    expect(allowedTransitions('raro')).toEqual([]);
  });

  it('una vencida no se acepta: sólo vuelve a borrador', () => {
    expect(canTransition('expired', 'accepted')).toBe(false);
    expect(canTransition('expired', 'sent')).toBe(false);
    expect(canTransition('expired', 'draft')).toBe(true);
    expect(canTransition('accepted', 'draft')).toBe(false);
  });

  it('los servicios sólo se cambian en borrador', () => {
    expect(canEditItems('draft')).toBe(true);
    expect(canEditItems('sent')).toBe(false);
    expect(canEditItems('expired')).toBe(false);
  });

  it('volver a borrador una vencida renueva la vigencia', () => {
    const now = Date.parse('2026-12-11T15:00:00Z');
    expect(reopenPatch('expired', now)).toEqual({
      status: 'draft',
      expiresAt: '2026-12-18T15:00:00.000Z',
    });
    expect(reopenPatch('sent', now)).toEqual({ status: 'draft' });
  });
});
