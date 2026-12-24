import { SiteFooter } from '../../components/layout/site-footer';
import { PLATFORM_OPERATOR } from '../../lib/legal/company';
import { VerifyClient } from './verify-client';

export const dynamic = 'force-dynamic';

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  return (
    <div className="flex min-h-dvh flex-col">
      <VerifyClient token={token ?? ''} />
      <SiteFooter company={PLATFORM_OPERATOR} />
    </div>
  );
}
