import { mapHotelDetail } from '@sales-travel/despegar-hotels';
import { describe, expect, it } from 'vitest';
import { despegarPaymentHints, isEmptyAvailability, payloadShape } from './despegar-payload-shape';

describe('payloadShape', () => {
  it('rutas de campos sin un solo valor', () => {
    const body = JSON.stringify({
      id: 123,
      roompacks: [{ id: 'RP-SECRETO', rooms: [{ choice_id: 'TOKEN', reference: 0 }] }],
      by_id: { '98765': { name: 'Juan Pérez' } },
    });
    const shape = payloadShape(body);
    expect(shape).toEqual([
      'by_id',
      'by_id.*',
      'by_id.*.name',
      'id',
      'roompacks',
      'roompacks[].id',
      'roompacks[].rooms',
      'roompacks[].rooms[].choice_id',
      'roompacks[].rooms[].reference',
    ]);
    expect(shape.join()).not.toMatch(/RP-SECRETO|TOKEN|Juan|98765|123/);
  });

  it('lo que no es JSON no tiene forma', () => {
    expect(payloadShape('<html>')).toEqual([]);
    expect(payloadShape(undefined)).toEqual([]);
  });
});

describe('mapHotelDetail — variantes de la respuesta', () => {
  const pack = (over: Record<string, unknown> = {}) => ({
    id: 'RP-1',
    rooms: [{ name: 'Doble', reference: 0, room_type_id: 'RT-1' }],
    price_detail: { currency: 'USD', total: 100 },
    ...over,
  });

  it('sin id en la respuesta, el hotel que se pidió', () => {
    expect(mapHotelDetail({ roompacks: [pack()] }, '555').hotelId).toBe('555');
  });

  it('el choice_id del roompack llega a cada habitación', () => {
    const offer = mapHotelDetail({ id: 555, roompacks: [pack({ choice_id: 'CH-9' })] }, '555');
    expect(offer.roompacks[0]?.rooms[0]?.choiceId).toBe('CH-9');
  });

  it('envuelta en items', () => {
    const offer = mapHotelDetail({ items: [{ id: 555, roompacks: [pack()] }] }, '555');
    expect(offer.hotelId).toBe('555');
    expect(offer.roompacks).toHaveLength(1);
  });
});

describe('isEmptyAvailability', () => {
  it('vacía: sin hoteles, hoteles sin tarifas, o un cuerpo que no es JSON', () => {
    expect(isEmptyAvailability(payloadShape('{"items":[]}'))).toBe(true);
    expect(isEmptyAvailability(payloadShape('{"items":[{"id":"1","roompacks":[]}]}'))).toBe(true);
    expect(isEmptyAvailability(payloadShape('[]'))).toBe(true);
    expect(isEmptyAvailability(payloadShape('no es json'))).toBe(true);
  });

  it('con una tarifa no es vacía', () => {
    const body = '{"items":[{"id":"1","roompacks":[{"id":"RP","price_detail":{"total":1}}]}]}';
    expect(isEmptyAvailability(payloadShape(body))).toBe(false);
  });
});

describe('despegarPaymentHints', () => {
  it('resume modalidad, forma de pago y el esquema de form.payment de cada hint', () => {
    const body = JSON.stringify({
      prebook_id: 'p',
      extended_info: {
        hints: [
          {
            modality: 'PAYINADVANCE',
            payment_option: 'CURRENT_ACCOUNT',
            hint: {
              form: {
                payment: { option_type: { validations: [{ type: 'REQUIRED' }] } },
                travelers: { item: {} },
              },
            },
          },
        ],
      },
    });
    expect(despegarPaymentHints(body)).toBe(
      '[{"modality":"PAYINADVANCE","payment_option":"CURRENT_ACCOUNT","payment":{"option_type":{"validations":[{"type":"REQUIRED"}]}}}]',
    );
  });

  it('sin hints o con un cuerpo que no es JSON no dice nada', () => {
    expect(despegarPaymentHints('{"prebook_id":"p"}')).toBeUndefined();
    expect(despegarPaymentHints('no-json')).toBeUndefined();
    expect(despegarPaymentHints(undefined)).toBeUndefined();
  });
});
