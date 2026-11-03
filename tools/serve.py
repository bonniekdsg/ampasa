"""Servidor local para desenvolvimento e QA (porta 4330; a 4321 é da landing do Emilson).

O `python -m http.server` derruba conexões em paralelo e as imagens somem nas
capturas do Chrome headless; com ThreadingHTTPServer e fila alta isso não acontece.
"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import functools

ROOT = Path(__file__).resolve().parent.parent


class Server(ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True


handler = functools.partial(SimpleHTTPRequestHandler, directory=str(ROOT))
Server(("127.0.0.1", 4330), handler).serve_forever()
