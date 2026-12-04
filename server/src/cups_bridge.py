"""One bounded CUPS operation over a local Unix socket. PDF data arrives on stdin."""
import json
import os
import sys
import tempfile
import cups

op = sys.argv[1]
socket = os.environ.get("CUPS_SOCKET", "/run/cups/cups.sock")
if not socket.startswith("/"):
    raise ValueError("CUPS_SOCKET must be a local socket path")
conn = cups.Connection(host=socket)

if op == "list":
    print(json.dumps(sorted(conn.getPrinters())))
    sys.exit()
queue, title = sys.argv[2:4]
if op == "submit":
    with tempfile.NamedTemporaryFile(suffix=".pdf") as doc:
        doc.write(sys.stdin.buffer.read())
        doc.flush()
        print(json.dumps(conn.printFile(queue, doc.name, title, {"document-format": "application/pdf"})))
else:
    fields = ["job-id", "job-name", "job-state", "job-printer-uri"]
    number = int(sys.argv[4])
    candidates = ({number: conn.getJobAttributes(number, requested_attributes=fields)}
                  if number else conn.getJobs(which_jobs="all", requested_attributes=fields))
    status = "unknown"
    for job_id, item in candidates.items():
        if item.get("job-name") != title or item.get("job-printer-uri", "").rsplit("/", 1)[-1] != queue:
            continue
        state = item.get("job-state")
        status = {3: "queued", 4: "held", 5: "printing", 6: "stopped", 7: "cancelled",
                  8: "failed", 9: "completed"}.get(state, "unknown")
        if op == "cancel" and state in (3, 4, 5, 6):
            conn.cancelJob(job_id)
            status = "cancellation requested"
        break
    print(json.dumps(status))
