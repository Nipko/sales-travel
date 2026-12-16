/** «0700» → «07:00»: AgentCars manda la hora sin separador (CAMP-38). Lo demás, tal cual. */
export function clockLabel(raw: string): string {
  const hhmm = /^(\d{2})(\d{2})$/.exec(raw.trim());
  return hhmm === null ? raw : `${hhmm[1]}:${hhmm[2]}`;
}
