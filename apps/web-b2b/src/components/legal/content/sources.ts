import type { LegalSource } from './types';

/*
 * Las normas citadas, cada una leída en su fuente oficial el 24 de diciembre de 2026 (Secretaría del
 * Senado, Gestor Normativo de Función Pública, ICBF y Superintendencia de Transporte). No agregar una
 * norma sin abrir antes el artículo: el detalle está en docs/platform/22-seccion-legal.md.
 */
const SENADO = 'http://www.secretariasenado.gov.co/senado/basedoc';
const GESTOR = 'https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php';

const LAWS = {
  ley300: ['Ley 300 de 1996', `${SENADO}/ley_0300_1996_pr001.html`],
  ley679: ['Ley 679 de 2001', `${SENADO}/ley_0679_2001.html`],
  ley1336: ['Ley 1336 de 2009', `${SENADO}/ley_1336_2009.html`],
  ley1480: ['Ley 1480 de 2011 (Estatuto del Consumidor)', `${SENADO}/ley_1480_2011_pr001.html`],
  ley1558: ['Ley 1558 de 2012', `${SENADO}/ley_1558_2012.html`],
  ley1581: ['Ley 1581 de 2012', `${SENADO}/ley_1581_2012.html`],
  ley2300: ['Ley 2300 de 2023', `${SENADO}/ley_2300_2023.html`],
  ley2439: ['Ley 2439 de 2024', `${SENADO}/ley_2439_2024.html`],
  decreto1074: ['Decreto 1074 de 2015', `${GESTOR}?i=76608`],
  decreto587: ['Decreto 587 de 2016', `${GESTOR}?i=69037`],
  resolucion3840: [
    'Resolución 3840 de 2009 del Ministerio de Comercio, Industria y Turismo',
    'https://www.icbf.gov.co/cargues/avance/docs/resolucion_mincomercioit_3840_2009.htm',
  ],
  rac3: [
    'Reglamentos Aeronáuticos de Colombia, RAC 3, según la guía de la Superintendencia de Transporte',
    'https://www.supertransporte.gov.co/documentos/2021/Septiembre/DelegaturaPU_07/Linea-de-tiempo-modo_Aereo.pdf',
  ],
} as const satisfies Record<string, readonly [string, string]>;

export function source(law: keyof typeof LAWS, detail?: string): LegalSource {
  const [name, url] = LAWS[law];
  return { label: detail === undefined ? name : `${name}, ${detail}`, url };
}
