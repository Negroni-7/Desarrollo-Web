"""Acceso a la base propia del servicio (URI en Vault: secret/db/<servicio>)."""
import logging

from pymongo import MongoClient, monitoring
from pymongo.database import Database

from . import settings
from .vault import vault

_client: MongoClient | None = None
log = logging.getLogger("vu.db")
_REGISTRADOS = {"find", "insert", "update", "delete", "findAndModify", "aggregate", "count", "countDocuments", "distinct"}


class _ComandoMongo(monitoring.CommandListener):
    """Registra la operación sobre la base propia (colección y resultado), sin datos."""

    def __init__(self):
        self._pend = {}

    def started(self, event):
        from .logs import current_request_id
        if event.command_name in _REGISTRADOS and current_request_id.get():
            self._pend[event.request_id] = (event.database_name, event.command.get(event.command_name))

    def succeeded(self, event):
        info = self._pend.pop(event.request_id, None)
        if info:
            r = event.reply or {}
            extra = f" n={r['n']}" if "n" in r else ""
            if "nModified" in r:
                extra += f" modificados={r['nModified']}"
            log.info("mongo %s db=%s coleccion=%s ok%s ms=%.1f", event.command_name, info[0], info[1], extra,
                     event.duration_micros / 1000)

    def failed(self, event):
        info = self._pend.pop(event.request_id, None)
        if info:
            log.warning("mongo %s db=%s coleccion=%s fallo=%s", event.command_name, info[0], info[1], event.failure.get("codeName", "?"))
_db: Database | None = None


def get_db() -> Database:
    global _client, _db
    if _db is None:
        secret = vault.read(f"db/{settings.SERVICE_NAME}")
        kwargs = {"serverSelectionTimeoutMS": 3000, "connectTimeoutMS": 3000}
        if settings.TLS_ENABLED:
            kwargs.update(tls=True, tlsCAFile=settings.TLS_CA_FILE)
        _client = MongoClient(secret["uri"], event_listeners=[_ComandoMongo()], **kwargs)
        _db = _client[secret["database"]]
    return _db
