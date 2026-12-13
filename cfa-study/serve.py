# Runs The Study Journal on this iPad, with no internet: in a-Shell type   python3 serve.py
# then open http://localhost:8000 in Safari. Always use port 8000: your data belongs to that address.
import http.server, os, socketserver, sys

PORT = 8000
os.chdir(os.path.dirname(os.path.abspath(__file__)))

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
        '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
        '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, *args):
        pass

socketserver.TCPServer.allow_reuse_address = True
try:
    with socketserver.TCPServer(('127.0.0.1', PORT), Handler) as httpd:
        print(f'Study Journal is running.  Open  http://localhost:{PORT}  in Safari.', flush=True)
        print('Leave this open the first time. Stop it with Ctrl+C (or just close a-Shell).')
        httpd.serve_forever()
except OSError:
    print(f'Port {PORT} is busy: the journal is probably already running. Open http://localhost:{PORT} in Safari.', flush=True)
    sys.exit(0)
except KeyboardInterrupt:
    pass
