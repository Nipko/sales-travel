import { api } from '../../../lib/api';
import { ClientesClient } from './ClientesClient';

export const dynamic = 'force-dynamic';

export default async function ClientesPage() {
  const [customersRes, opportunitiesRes] = await Promise.all([
    api<{ customers: any[] }>('/customers?limit=1000').catch(() => null),
    api<{ opportunities: any[] }>('/crm/opportunities').catch(() => null),
  ]);

  const initialCustomers = customersRes?.ok ? customersRes.data.customers : [];
  const initialOpportunities = opportunitiesRes?.ok ? opportunitiesRes.data.opportunities : [];
  // Sin este aviso, un fallo del API se veía igual que una agencia sin clientes.
  const loadError = !customersRes?.ok || !opportunitiesRes?.ok;

  return (
    <ClientesClient
      initialCustomers={initialCustomers}
      initialOpportunities={initialOpportunities}
      loadError={loadError}
    />
  );
}
