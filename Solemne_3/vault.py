"""Cliente de Vault (KV v2) con caché. Si Vault cae usa el último valor; sin valor, falla cerrado."""
import logging
import threading
import time

import httpx

from . import settings

log = logging.getLogger("vu.vault")


class SecretUnavailable(Exception):
    """Vault no respondió y no hay un valor previo en caché."""


class VaultClient:
    def __init__(self):
        self._cache: dict[str, tuple[float, dict]] = {}
        self._lock = threading.Lock()

    def _token(self) -> str:
        if not settings.VAULT_TOKEN_FILE:
            raise SecretUnavailable("VAULT_TOKEN_FILE no configurado")
        with open(settings.VAULT_TOKEN_FILE, encoding="utf-8") as fh:
            return fh.read().strip()

    def read(self, path: str, force: bool = False) -> dict:
        now = time.time()
        with self._lock:
            cached = self._cache.get(path)
        if cached and not force and now - cached[0] < settings.SECRET_CACHE_SECONDS:
            log.info("secret_read path=secret/%s source=cache", path)
            return cached[1]
        try:
            resp = httpx.get(
                f"{settings.VAULT_ADDR}/v1/secret/data/{path}",
                headers={"X-Vault-Token": self._token()},
                verify=settings.VAULT_CACERT or True,
                timeout=3.0,
            )
            if resp.status_code != 200:
                raise SecretUnavailable(f"Vault respondió {resp.status_code} para {path}")
            data = resp.json()["data"]["data"]
        except (httpx.HTTPError, OSError, SecretUnavailable, KeyError) as exc:
            if cached:
                # Degradación controlada: se mantiene el último secreto válido.
                log.warning("vault_unavailable_using_cached path=%s err=%s", path, type(exc).__name__)
                return cached[1]
            log.error("vault_unavailable path=%s err=%s", path, type(exc).__name__)
            raise SecretUnavailable(path) from exc
        with self._lock:
            self._cache[path] = (now, data)
        log.info("secret_read path=secret/%s source=vault", path)
        return data


vault = VaultClient()
