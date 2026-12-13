# Runs The Study Journal on this iPad, with no internet: in a-Shell type   python3 serve.py
# then open http://localhost:8000 in Safari. Always use port 8000: your data belongs to that address.
import http.server, json, os, sys
from urllib.parse import unquote, urlparse

PORT = 8000
HERE = os.path.dirname(os.path.abspath(__file__))

def self_update():
    # One-step updates: if a newer study-journal*.zip sits next to this folder (in a-Shell's main folder),
    # unpack it over this folder before starting. Your books and ticks are not in these files, so nothing is lost.
    import glob, json, zipfile
    parent = os.path.dirname(HERE)
    zips = sorted(glob.glob(os.path.join(parent, 'study-journal*.zip')), key=os.path.getmtime)
    if not zips:
        return
    newest = zips[-1]
    app_js = os.path.join(HERE, 'app.js')
    if os.path.exists(app_js) and os.path.getmtime(newest) < os.path.getmtime(app_js):
        return  # this zip is older than the app already here: never go backwards
    stamp_file = os.path.join(HERE, '.installed.json')
    stamp = {'zip': os.path.basename(newest), 'mtime': os.path.getmtime(newest), 'size': os.path.getsize(newest)}
    try:
        with open(stamp_file) as f:
            if json.load(f) == stamp:
                return
    except Exception:
        pass
    name = os.path.basename(HERE)
    with zipfile.ZipFile(newest) as z:
        members = [m for m in z.namelist() if m.startswith(name + '/') and '..' not in m]
        if not members:
            return
        for m in members:
            z.extract(m, parent)
    with open(stamp_file, 'w') as f:
        json.dump(stamp, f)
    print(f'Updated the app from {os.path.basename(newest)}.', flush=True)
    return True

updated = False
try:
    updated = self_update()
except Exception as e:
    print('Could not install the update zip:', e, flush=True)
if updated:
    # The zip may hold a newer serve.py: run that one now instead of carrying on with this old code.
    import runpy
    runpy.run_path(os.path.join(HERE, 'serve.py'), run_name='__main__')
    sys.exit(0)
os.chdir(HERE)

# Books: any .pdf or .cnote in a-Shell's folder (or one folder down, e.g. a-Shell/books) is offered to the app,
# so it never needs the iPad's file picker. Only those files can be fetched; nothing else outside the app folder.
BOOK_EXT = ('.pdf', '.cnote')
SKIP_EXT = ('.zip', '.py', '.json', '.txt', '.md', '.html', '.js', '.css', '.png', '.jpg', '.jpeg', '.heic', '.gif', '.mp3', '.mp4', '.mov', '.m4a')
def looks_like_book(path, name):
    # The Files app often hides or drops the extension, so also look at the first bytes:
    # %PDF is a PDF, PK is a zip (a .cnote is a zip with the PDF inside).
    low = name.lower()
    if low.endswith(BOOK_EXT):
        return True
    if low.endswith(SKIP_EXT):
        return False
    try:
        with open(path, 'rb') as fh:
            head = fh.read(4)
    except OSError:
        return False
    return head.startswith(b'%PDF') or head == b'PK\x03\x04'

def book_files():
    parent = os.path.dirname(HERE)
    out = []
    for root, dirs, files in os.walk(parent):
        rel = os.path.relpath(root, parent)
        depth = 0 if rel == '.' else rel.count(os.sep) + 1
        dirs[:] = [d for d in dirs if not d.startswith('.') and os.path.join(root, d) != HERE and depth < 2]
        for f in files:
            p = os.path.join(root, f)
            if f.startswith('.') or not looks_like_book(p, f):
                continue
            try:
                out.append({'name': f, 'path': os.path.relpath(p, parent).replace(os.sep, '/'), 'size': os.path.getsize(p), 'mtime': os.path.getmtime(p)})
            except OSError:
                pass
    return sorted(out, key=lambda b: b['name'].lower())

class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/_books':
            body = json.dumps(book_files()).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith('/_books/'):
            rel = unquote(path[len('/_books/'):])
            if rel not in {b['path'] for b in book_files()}:
                self.send_error(404)
                return
            full = os.path.join(os.path.dirname(HERE), rel)
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(os.path.getsize(full)))
            self.end_headers()
            with open(full, 'rb') as f:
                while True:
                    chunk = f.read(1 << 20)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            return
        super().do_GET()

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
        '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
        '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, *args):
        pass

class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    def handle_error(self, request, client_address):
        # A page closed while a file was being sent ("Broken pipe"): harmless, so stay quiet.
        if isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError)):
            return
        super().handle_error(request, client_address)

# Start by itself: a-Shell runs ~/Documents/.profile every time it opens a window, so one line there
# starts this server whenever a-Shell is opened. It first checks the server isn't already running
# (a-Shell can't run two Python programs at once). Existing lines in .profile are kept.
AUTOSTART_MARK = '# Study Journal: start the app server whenever a-Shell opens (delete these two lines to stop)'
AUTOSTART_LINE = "sh -c 'curl -s -m 2 -o /dev/null http://127.0.0.1:8000/ || python3 ~/Documents/study-journal/serve.py'"
def install_autostart():
    on_ipad = 'APPDIR' in os.environ or os.uname().machine.startswith(('iPad', 'iPhone'))
    if not (on_ipad or os.environ.get('STUDY_JOURNAL_AUTOSTART') == '1'):
        return
    profile = os.path.join(os.path.dirname(HERE), '.profile')
    existing = ''
    if os.path.exists(profile):
        with open(profile, encoding='utf-8', errors='replace') as f:
            existing = f.read()
    if AUTOSTART_MARK in existing:
        return
    with open(profile, 'a', encoding='utf-8') as f:
        f.write(('\n' if existing and not existing.endswith('\n') else '') + AUTOSTART_MARK + '\n' + AUTOSTART_LINE + '\n')
    print('Set up: from now on, just opening a-Shell starts the Study Journal. No typing needed.', flush=True)
try:
    install_autostart()
except Exception as e:
    print('Could not set up the automatic start:', e, flush=True)

try:
    with Server(('127.0.0.1', PORT), Handler) as httpd:
        print(f'Study Journal is running.  Open the Study Journal app now.', flush=True)
        try:
            found = book_files()
            print(f'Books found in a-Shell\'s folder: {len(found)}' + ''.join(f'\n  - {b["name"]}' for b in found), flush=True)
        except Exception as e:
            print('Could not look for books:', e, flush=True)
        print('Now switch straight to the app: new books are imported by themselves within a few seconds.', flush=True)
        httpd.serve_forever()
except OSError:
    print('The Study Journal server is already running. Open the Study Journal app.', flush=True)
    sys.exit(0)
except KeyboardInterrupt:
    pass
