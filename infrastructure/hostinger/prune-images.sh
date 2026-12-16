#!/usr/bin/env bash
# Limpieza de imágenes de la app en el VPS (README §6.2). La corre cada deploy, después del `up`.
#
# Por qué no basta `docker image prune`: sin `-a` sólo borra imágenes SIN tag, y cada deploy deja un
# tag por SHA (`ghcr.io/nipko/sales-travel-*:<sha>`), así que las viejas no se borraban nunca
# (2026-12-16: 383 tags por repositorio, 74 GB). Y `prune -a` no sirve: se llevaría también las
# imágenes de un rollback reciente y las de los syncs y del seed de TBO, que se corren con --rm y no
# quedan en ningún contenedor.
#
# Por cada repositorio ghcr.io/nipko/sales-travel-* conserva:
#   - las KEEP imágenes más nuevas (3 por defecto: la actual y dos deploys atrás, para un rollback
#     rápido sin descargar nada);
#   - toda imagen que use algún contenedor, en marcha o parado (producción y stack de cert de TBO);
#   - el IMAGE_TAG de cada .env de PRUNE_ENV_FILES (producción y stack de cert), aunque su stack esté
#     parado: es lo que vuelve a levantar un `docker compose up`.
# Lo demás se des-etiqueta con `docker rmi` sin -f, y `docker image prune -f` borra lo que quedó sin
# tag. Un rollback a un SHA más viejo sigue andando: `docker compose up` lo vuelve a bajar de GHCR.
#
# DRY_RUN=1 sólo lista lo que borraría. Nunca falla por una imagen que no se pudo borrar.
set -uo pipefail

KEEP="${KEEP:-3}"
DRY_RUN="${DRY_RUN:-0}"
PREFIX="${PRUNE_REPO_PREFIX:-ghcr.io/nipko/sales-travel-}"
ENV_FILES="${PRUNE_ENV_FILES:-/opt/sales-travel/.env /opt/sales-travel-cert/.env}"

if ! [[ "$KEEP" =~ ^[1-9][0-9]*$ ]]; then
  echo "prune-images: KEEP tiene que ser un entero >= 1 (vino '$KEEP')" >&2
  exit 2
fi

in_use=$(docker ps -aq --no-trunc | xargs -r docker inspect --format '{{.Image}}' | sort -u)

protected_tags=""
for env_file in $ENV_FILES; do
  [ -r "$env_file" ] || continue
  tag=$(sed -n 's/^IMAGE_TAG=//p' "$env_file" | tail -n 1 | tr -d "\"'\r")
  [ -n "$tag" ] && protected_tags="$protected_tags $tag"
done

to_remove=()
kept=0
repos=$(docker image ls --format '{{.Repository}}' | awk -v p="$PREFIX" 'index($0, p) == 1' | sort -u)
for repo in $repos; do
  newest=""
  count=0
  # `docker image ls` lista de la más nueva a la más vieja (por fecha de creación).
  while read -r id ref; do
    [ -n "$id" ] || continue
    case "$ref" in *:'<none>') continue ;; esac
    if [ "$count" -lt "$KEEP" ] && ! grep -qxF "$id" <<<"$newest"; then
      newest="$newest"$'\n'"$id"
      count=$((count + 1))
    fi
    tag="${ref##*:}"
    if grep -qxF "$id" <<<"$newest" || grep -qxF "$id" <<<"$in_use" \
      || [[ " $protected_tags " == *" $tag "* ]]; then
      kept=$((kept + 1))
      continue
    fi
    to_remove+=("$ref")
  done < <(docker image ls --no-trunc --format '{{.ID}} {{.Repository}}:{{.Tag}}' "$repo")
done

if [ "$DRY_RUN" = 1 ]; then
  [ "${#to_remove[@]}" -eq 0 ] || printf 'borraría %s\n' "${to_remove[@]}"
  echo "prune-images (DRY_RUN): borraría ${#to_remove[@]} tags, conserva $kept (KEEP=$KEEP)."
  exit 0
fi
# En lotes: un `docker rmi` por tag tarda demasiado la primera vez (miles de tags). Un tag que no se
# pudo borrar no frena al resto del lote; `docker rmi` lo dice por stderr.
if [ "${#to_remove[@]}" -gt 0 ]; then
  printf '%s\n' "${to_remove[@]}" | xargs -r -n 100 docker rmi >/dev/null \
    || echo "prune-images: algún tag no se pudo borrar (se sigue)" >&2
fi
docker image prune -f >/dev/null || echo "prune-images: docker image prune falló (se sigue)" >&2
echo "prune-images: ${#to_remove[@]} tags para borrar, $kept conservados (KEEP=$KEEP)."
df -h / | tail -n 1
exit 0
