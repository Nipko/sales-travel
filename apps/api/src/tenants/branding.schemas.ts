import { z } from '@sales-travel/validation';
import { parseInternationalPhone } from '../hotels/hotel-booking-contact.js';

/**
 * Hex de 6 dígitos, y nada más.
 *
 * El COMMENT original de 0006 decía "OKLCH or hex", pero la UI edita con
 * <input type="color"> (que emite hex) y la derivación de tokens del cliente
 * (web-b2b/src/lib/brand-tokens.ts) sólo entiende hex: un OKLCH guardado en la base se
 * descartaría en silencio y el tenant vería los colores de la plataforma sin saber por
 * qué. La migración 0030 impone el mismo CHECK del lado de la base.
 */
const HexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'debe ser un color hexadecimal de 6 dígitos, por ejemplo #e37b23');

/**
 * URL de imagen servida por HTTPS.
 *
 * Se exige https porque el panel va por https y un recurso mixto no carga. El límite de
 * 2048 es el que el esquema prometía en un COMMENT desde 0006 sin hacerlo cumplir.
 */
const ImageUrl = z
  .string()
  .url('pega la dirección completa de la imagen, por ejemplo https://tuagencia.com/logo.png')
  .max(2048, 'la dirección puede tener hasta 2048 caracteres')
  .startsWith('https://', 'la URL debe empezar con https://');

export const UpdateBrandingSchema = z
  .object({
    logoUrl: ImageUrl.nullable().optional(),
    faviconUrl: ImageUrl.nullable().optional(),
    primaryColor: HexColor.nullable().optional(),
    accentColor: HexColor.nullable().optional(),
    commercialName: z
      .string()
      .min(1, 'escribe el nombre comercial')
      .max(120, 'el nombre comercial puede tener hasta 120 caracteres')
      .nullable()
      .optional(),
    supportEmail: z
      .string()
      .email('escribe un correo válido, por ejemplo soporte@tuagencia.com')
      .max(160, 'el correo puede tener hasta 160 caracteres')
      .nullable()
      .optional(),
    // Con + y código de país: el mismo criterio con que la reserva de hotel lo usa. Antes se
    // guardaba cualquier texto de 4 a 40 y recién al reservar salía AGENCY_CONTACT_MISSING (QA-H-07).
    supportPhone: z
      .string()
      .max(40)
      .refine((v) => parseInternationalPhone(v) !== undefined, {
        message: 'escribe el teléfono con + y el código de país, por ejemplo +57 300 123 4567',
      })
      .nullable()
      .optional(),
    websiteUrl: z
      .string()
      .url('pega la dirección completa del sitio, por ejemplo https://tuagencia.com')
      .max(2048, 'la dirección puede tener hasta 2048 caracteres')
      .nullable()
      .optional(),
  })
  .strict();
export type UpdateBrandingDto = z.infer<typeof UpdateBrandingSchema>;

export const UpdateConfigSchema = z
  .object({
    // Con mensaje propio: el panel muestra el de Zod tal cual, y en inglés no le decía nada (AGE-01).
    name: z
      .string()
      .trim()
      .min(2, 'el nombre de la agencia tiene que tener al menos 2 caracteres')
      .max(120, 'el nombre de la agencia puede tener hasta 120 caracteres')
      .optional(),
    countryCode: z
      .string()
      .regex(/^[A-Z]{2}$/, 'elige el país de la lista')
      .optional(),
    defaultCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/, 'elige la moneda de la lista')
      .optional(),
    defaultLanguage: z.enum(['es', 'pt', 'en']).optional(),
  })
  .strict();
export type UpdateConfigDto = z.infer<typeof UpdateConfigSchema>;
