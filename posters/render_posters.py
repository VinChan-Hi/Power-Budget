#!/usr/bin/env python3
"""Render the 1.0.16 poster series from HTML to 1800x2400 PNG via local HTTP + headless Edge."""
import http.server, threading, subprocess, tempfile, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
EDGE = Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
OUT = HERE / 'exports'
OUT.mkdir(exist_ok=True)
POSTERS = ['poster-01.html', 'poster-02.html', 'poster-03.html']

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)
    def log_message(self, *args):
        pass

def main():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_port
    try:
        for name in POSTERS:
            html = HERE / name
            if not html.exists():
                print('skip missing', name)
                continue
            target = OUT / (html.stem.replace('poster-', 'poster-') + '.png')
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
                cmd = [str(EDGE), '--headless=new', '--disable-gpu', '--hide-scrollbars',
                       '--no-first-run', '--disable-background-networking',
                       '--force-device-scale-factor=1.5', '--window-size=1200,1600',
                       '--virtual-time-budget=9000', f'--user-data-dir={profile}',
                       f'--screenshot={target}', f'http://127.0.0.1:{port}/posters/{name}']
                r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=120)
                print(name, '->', target.name, 'exit', r.returncode, 'bytes', target.stat().st_size if target.exists() else 0)
    finally:
        server.shutdown()

if __name__ == '__main__':
    main()
