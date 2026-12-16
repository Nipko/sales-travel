/*
 * El correo del conductor con la misma regla que el API (`z.string().email()` de zod 3): parte local
 * ASCII, sin puntos seguidos ni un punto antes de la @, y dominio con extensión de al menos dos
 * letras. Con una regla más floja, «josé@correo.com» pasaba acá y el API lo rechazaba con un 400 en
 * inglés después de que el vendedor tocara «Confirmar».
 */
const DRIVER_EMAIL_RE =
  /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;

export function isDriverEmail(value: string): boolean {
  return DRIVER_EMAIL_RE.test(value.trim());
}
