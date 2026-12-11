import { describe, expect, it } from 'vitest';
import type { PlatformAdmin, PlatformViewer } from '../../../../../../lib/platform-admins';
import {
  changeRequestWarning,
  REQUESTER_REASON_SEPARATOR,
  splitChangeRequestSummary,
} from './change-request-text';

const YO = 'u-yo';

function admin(userId: string, email: string): PlatformAdmin {
  return {
    userId,
    email,
    name: null,
    supervised: false,
    membershipStatus: 'active',
    userStatus: 'active',
    mfaEnabled: true,
    lastLoginAt: null,
    since: '2026-11-05T00:00:00.000Z',
  };
}

const viewer: PlatformViewer = { userId: YO, standing: 'full' };
const admins = [admin(YO, 'yo@plataforma.com'), admin('u-otra', 'otra@plataforma.com')];

describe('splitChangeRequestSummary', () => {
  it('separa el texto del sistema del motivo de quien pide', () => {
    expect(
      splitChangeRequestSummary(
        `Usuarios: suspender la cuenta ana@x.com (vendedor en «Norte»)${REQUESTER_REASON_SEPARATOR}fraude`,
      ),
    ).toEqual({
      system: 'Usuarios: suspender la cuenta ana@x.com (vendedor en «Norte»)',
      reason: 'fraude',
    });
  });

  it('sin motivo, todo es del sistema; se corta en la primera aparición', () => {
    expect(splitChangeRequestSummary('Gobierno: apagar sabre (global)')).toEqual({
      system: 'Gobierno: apagar sabre (global)',
      reason: null,
    });
    expect(
      splitChangeRequestSummary(
        `A${REQUESTER_REASON_SEPARATOR}uno${REQUESTER_REASON_SEPARATOR}dos`,
      ),
    ).toEqual({ system: 'A', reason: `uno${REQUESTER_REASON_SEPARATOR}dos` });
  });
});

describe('changeRequestWarning', () => {
  it('avisa si la solicitud toca a quien mira', () => {
    expect(
      changeRequestWarning(
        { summary: 'Superadmins: quitarle el acceso a yo@plataforma.com (SUPERADMIN pleno)' },
        viewer,
        admins,
      ),
    ).toMatch(/te afecta a ti/);
  });

  it('avisa si toca a otro superadmin', () => {
    expect(
      changeRequestWarning(
        { summary: 'Superadmins: pasar a supervisado a Otra@plataforma.com (SUPERADMIN pleno)' },
        viewer,
        admins,
      ),
    ).toBe('Esta solicitud afecta a un superadmin (otra@plataforma.com).');
    expect(
      changeRequestWarning(
        { summary: 'Usuarios: suspender la cuenta nuevo@x.com (SUPERADMIN supervisado)' },
        viewer,
        admins,
      ),
    ).toBe('Esta solicitud afecta a un superadmin (nuevo@x.com).');
  });

  it('el motivo de quien pide no dispara avisos, y sin superadmin no hay aviso', () => {
    expect(
      changeRequestWarning(
        {
          summary: `Usuarios: suspender la cuenta ana@x.com (vendedor en «Norte»)${REQUESTER_REASON_SEPARATOR}yo@plataforma.com SUPERADMIN`,
        },
        viewer,
        admins,
      ),
    ).toBeNull();
  });
});
