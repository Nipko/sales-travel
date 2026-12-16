import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * La limpieza de imágenes del VPS (infrastructure/hostinger/README.md §6.3). El deploy corría sólo
 * `docker image prune -f --filter until=168h`, que no borra imágenes con tag: cada deploy dejaba un
 * tag por SHA y el disco llegó a 74 GB de imágenes. `prune-images.sh` borra en producción, así
 * que se prueba de verdad, contra un `docker` falso, y no sólo como texto.
 */

const RAIZ = join(__dirname, '..', '..', '..');
const SCRIPT = join(RAIZ, 'infrastructure', 'hostinger', 'prune-images.sh').replace(/\\/g, '/');
const DEPLOY = readFileSync(join(RAIZ, '.github', 'workflows', 'deploy.yml'), 'utf8');

const APP = 'ghcr.io/nipko/sales-travel';

/** `docker` mínimo: imágenes en `images` («id repo tag», de la más nueva a la más vieja). */
const FAKE_DOCKER = `#!/usr/bin/env bash
S="$FAKE_DOCKER_STATE"
case "$1" in
  ps) cut -d' ' -f1 "$S/containers" ;;
  inspect) shift 3; for c in "$@"; do awk -v c="$c" '$1==c{print $2}' "$S/containers"; done ;;
  rmi)
    shift
    for ref in "$@"; do
      echo "rmi $ref" >> "$S/log"
      awk -v r="\${ref%:*}" -v t="\${ref##*:}" '!($2==r && $3==t)' "$S/images" > "$S/images.next"
      mv "$S/images.next" "$S/images"
    done ;;
  image)
    case "$2" in
      prune) echo "prune" >> "$S/log" ;;
      ls)
        if [ "$4" = '{{.Repository}}' ]; then cut -d' ' -f2 "$S/images"
        else awk -v r="$6" '$2==r{print $1" "$2":"$3}' "$S/images"; fi ;;
    esac ;;
  *) echo "docker falso: comando inesperado $*" >&2; exit 1 ;;
esac
`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prune-images-'));
  mkdirSync(join(dir, 'fakebin'));
  writeFileSync(join(dir, 'fakebin', 'docker'), FAKE_DOCKER, { mode: 0o755 });
  writeFileSync(join(dir, 'containers'), '');
  writeFileSync(join(dir, 'log'), '');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Escenario {
  images: string[];
  containers?: string[];
  prodTag?: string;
  certTag?: string;
  env?: Record<string, string>;
}

function correr({ images, containers = [], prodTag, certTag, env = {} }: Escenario) {
  writeFileSync(join(dir, 'images'), images.map((l) => `${l}\n`).join(''));
  writeFileSync(join(dir, 'containers'), containers.map((l) => `${l}\n`).join(''));
  if (prodTag !== undefined) writeFileSync(join(dir, 'prod.env'), `FOO=1\nIMAGE_TAG=${prodTag}\n`);
  if (certTag !== undefined) writeFileSync(join(dir, 'cert.env'), `IMAGE_TAG=${certTag}\n`);
  // PATH relativo al cwd: en Windows (Git Bash) una ruta `C:/...` en PATH se parte en el `:`.
  const result = spawnSync('bash', ['-c', 'PATH="fakebin:$PATH" exec bash "$0"', SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_DOCKER_STATE: dir.replace(/\\/g, '/'),
      PRUNE_ENV_FILES: 'prod.env cert.env',
      ...env,
    },
  });
  const restantes = readFileSync(join(dir, 'images'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [, repo, tag] = l.split(' ');
      return `${repo}:${tag}`;
    });
  const log = readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean);
  return { result, restantes, log };
}

/** Seis deploys de api, del más nuevo (s6) al más viejo (s1); cada uno es una imagen distinta. */
const API_6 = ['s6', 's5', 's4', 's3', 's2', 's1'].map((sha) => `id-api-${sha} ${APP}-api ${sha}`);

// Cada caso lanza bash varias veces: en Windows (Git Bash) tarda segundos.
describe('prune-images.sh', { timeout: 30_000 }, () => {
  it('conserva las 3 imágenes más nuevas de cada repositorio y borra las demás', () => {
    const { result, restantes, log } = correr({ images: API_6 });
    expect(result.status, result.stderr).toBe(0);
    expect(restantes).toEqual([`${APP}-api:s6`, `${APP}-api:s5`, `${APP}-api:s4`]);
    expect(log).toEqual([`rmi ${APP}-api:s3`, `rmi ${APP}-api:s2`, `rmi ${APP}-api:s1`, 'prune']);
  });

  it('un tag que comparte imagen con otro (sha y latest) no cuenta dos veces', () => {
    const { restantes } = correr({
      images: [`id-api-s6 ${APP}-api latest`, ...API_6],
    });
    expect(restantes).toEqual([
      `${APP}-api:latest`,
      `${APP}-api:s6`,
      `${APP}-api:s5`,
      `${APP}-api:s4`,
    ]);
  });

  it('nunca borra la imagen de un contenedor, aunque esté parado o sea vieja', () => {
    const { restantes } = correr({
      images: API_6,
      containers: ['c-cert-api id-api-s1', 'c-parado id-api-s2'],
    });
    expect(restantes).toContain(`${APP}-api:s1`);
    expect(restantes).toContain(`${APP}-api:s2`);
    expect(restantes).not.toContain(`${APP}-api:s3`);
  });

  it('conserva el IMAGE_TAG de producción y del stack de cert en todos los repositorios', () => {
    const { restantes } = correr({
      images: [
        ...API_6,
        `id-seed-s9 ${APP}-seed-tbo-cert-tenant s9`,
        `id-seed-s8 ${APP}-seed-tbo-cert-tenant s8`,
        `id-seed-s7 ${APP}-seed-tbo-cert-tenant s7`,
        `id-seed-s1 ${APP}-seed-tbo-cert-tenant s1`,
        `id-seed-s0 ${APP}-seed-tbo-cert-tenant s0`,
      ],
      prodTag: 's2',
      certTag: "'s1'",
    });
    expect(restantes).toContain(`${APP}-api:s1`);
    expect(restantes).toContain(`${APP}-api:s2`);
    expect(restantes).toContain(`${APP}-seed-tbo-cert-tenant:s1`);
    expect(restantes).not.toContain(`${APP}-api:s3`);
    expect(restantes).not.toContain(`${APP}-seed-tbo-cert-tenant:s0`);
  });

  it('no toca imágenes que no son de la app ni las que no tienen tag', () => {
    const { restantes, log } = correr({
      images: [
        ...API_6,
        'id-caddy-viejo caddy 2-alpine',
        'id-otro ghcr.io/otro/sales-travel-api s1',
        `id-sin-tag ${APP}-api <none>`,
      ],
    });
    expect(restantes).toContain('caddy:2-alpine');
    expect(restantes).toContain('ghcr.io/otro/sales-travel-api:s1');
    expect(log.filter((l) => l.startsWith('rmi'))).toHaveLength(3);
  });

  it('KEEP cambia cuántas conserva', () => {
    expect(correr({ images: API_6, env: { KEEP: '5' } }).restantes).toHaveLength(5);
  });

  it('DRY_RUN=1 lista lo que borraría y no borra nada', () => {
    const seco = correr({ images: API_6, env: { DRY_RUN: '1' } });
    expect(seco.restantes).toHaveLength(6);
    expect(seco.log).toEqual([]);
    expect(seco.result.stdout).toContain(`borraría ${APP}-api:s1`);
  });

  it('un KEEP que no es un entero positivo no borra nada', () => {
    const { result, log } = correr({ images: API_6, env: { KEEP: '0' } });
    expect(result.status).toBe(2);
    expect(log).toEqual([]);
  });
});

describe('deploy.yml corre la limpieza', () => {
  const pullAndUp = DEPLOY.slice(
    DEPLOY.indexOf('- name: Pull & up'),
    DEPLOY.indexOf('- name: Smoke test'),
  );

  it('sube el script al VPS con el resto del stack', () => {
    const sync = DEPLOY.slice(
      DEPLOY.indexOf('- name: Sync stack files'),
      DEPLOY.indexOf('- name: Pull & up'),
    );
    expect(sync).toContain('infrastructure/hostinger/prune-images.sh');
  });

  it('después del up, sin leer la entrada estándar y sin tumbar el deploy', () => {
    const up = pullAndUp.indexOf('docker compose --env-file .env up -d --remove-orphans');
    const prune = pullAndUp.indexOf('bash prune-images.sh < /dev/null');
    expect(up).toBeGreaterThan(-1);
    expect(prune).toBeGreaterThan(up);
    expect(pullAndUp.slice(prune)).toMatch(/\|\|\s*echo "::warning::/);
  });

  it('no vuelve al prune que no borra nada con tag ni pasa a prune -a', () => {
    expect(DEPLOY).not.toMatch(/docker image prune -f --filter/);
    expect(DEPLOY).not.toMatch(/docker (image|system) prune[^\n]*-a/);
  });
});
