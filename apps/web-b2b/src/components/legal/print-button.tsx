'use client';

import { Printer } from 'lucide-react';
import { Button } from '../ui/button';

export function PrintButton() {
  return (
    <Button
      type="button"
      variant="secondary"
      className="h-11 sm:h-9 print:hidden"
      onClick={() => window.print()}
    >
      <Printer aria-hidden="true" />
      Imprimir o guardar en PDF
    </Button>
  );
}
