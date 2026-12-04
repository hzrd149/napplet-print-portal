"""Linux integration smoke: a private cupsd, Unix socket and paused null queue."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

bridge = Path(__file__).resolve().parents[1] / "server/src/cups_bridge.py"
with tempfile.TemporaryDirectory(prefix="portal-cups-") as directory:
    root = Path(directory)
    for child in ("etc", "run", "cache", "spool", "tmp", "log"):
        (root / child).mkdir()
    files = root / "files.conf"
    files.write_text(f"""ServerRoot {root}/etc
StateDir {root}/run
CacheDir {root}/cache
RequestRoot {root}/spool
TempDir {root}/tmp
ErrorLog {root}/log/error
AccessLog {root}/log/access
PageLog {root}/log/page
FileDevice Yes
""")
    socket = str(root / "cups.sock")
    config = root / "cupsd.conf"
    config.write_text(f"""Listen {socket}
Browsing Off
WebInterface No
<Policy default>
JobPrivateValues none
<Limit All>
Order allow,deny
Allow all
</Limit>
</Policy>
""")
    env = {**os.environ, "CUPS_SOCKET": socket, "CUPS_SERVER": socket}
    daemon = subprocess.Popen(["cupsd", "-f", "-c", config, "-s", files], env=env)
    try:
        for _ in range(100):
            if Path(socket).is_socket():
                break
            if daemon.poll() is not None:
                raise RuntimeError("Private CUPS scheduler exited")
            time.sleep(0.05)
        else:
            raise RuntimeError("Private CUPS socket did not open")
        subprocess.run(["lpadmin", "-h", socket, "-p", "smoke", "-E", "-v", "file:/dev/null", "-m", "raw"],
                       env=env, check=True)
        subprocess.run(["cupsdisable", "-h", socket, "smoke"], env=env, check=True)
        title = str(uuid.uuid4())

        def call(operation, *args, data=None):
            return json.loads(subprocess.check_output(
                ["/usr/bin/python3", "-I", bridge, operation, "smoke", title, *args], env=env, input=data))

        job_id = str(call("submit", data=b"%PDF-1.4\n%%EOF\n"))
        assert call("status", job_id) == "queued"
        assert call("status", "0") == "queued", "recover a lost CUPS receipt by title"
        assert call("cancel", job_id) == "cancellation requested"
        assert call("status", job_id) == "cancelled"
        print("Private CUPS queue: submission, recovery and cancellation passed")
    finally:
        daemon.terminate()
        daemon.wait(timeout=10)
