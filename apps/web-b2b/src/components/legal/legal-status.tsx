import { formatLegalDate, type LegalPublication } from '../../lib/legal/publication';

/** Versión y vigencia. Sin fecha, la versión no rige y se dice: sólo se ve fuera de producción. */
export function LegalStatus({
  version,
  publication,
}: {
  version: string;
  publication: LegalPublication;
}) {
  return (
    <p className="text-sm text-[var(--color-fg-muted)]">
      Versión {version} ·{' '}
      {publication.effectiveDate === null ? (
        'En revisión jurídica, todavía no rige'
      ) : (
        <>
          Vigente desde el{' '}
          <time dateTime={publication.effectiveDate}>
            {formatLegalDate(publication.effectiveDate)}
          </time>
        </>
      )}
    </p>
  );
}
