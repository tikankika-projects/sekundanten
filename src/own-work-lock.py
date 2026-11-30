import os
import sys


def supported_identity(entry):
    if entry.st_ino == 0:
        sys.exit(76)  # The parent maps this refusal to DRIVE_UNSUPPORTED.
    return entry

if os.name != "nt":
    """Hold one OS advisory lock until the requesting Node process closes its pipe."""
    import fcntl
    import stat
    import sys

    with os.fdopen(os.open(sys.argv[1], os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT, 0o600), "a+b") as lock:
        # The requesting Node process enforces the acquisition timeout.
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        held = supported_identity(os.fstat(lock.fileno()))
        named = supported_identity(os.lstat(sys.argv[1]))
        if (not stat.S_ISREG(held.st_mode) or not stat.S_ISREG(named.st_mode)
                or held.st_nlink != 1 or named.st_nlink != 1 or held.st_ino == 0
                or (named.st_dev, named.st_ino) != (held.st_dev, held.st_ino)):
            raise OSError("Lock identity changed")
        print("locked", flush=True)
        sys.stdin.buffer.read()
    sys.exit(0)

"""Hold a persistent advisory lock until the requesting process closes its pipe."""
import errno
import os
import sys
import stat
import time

if os.name == "nt":
    import msvcrt
else:
    import fcntl

path = sys.argv[1]

def safe_name(entry):
    tag = getattr(entry, "st_reparse_tag", 0)
    return (not stat.S_ISLNK(entry.st_mode)
            and tag not in (getattr(stat, "IO_REPARSE_TAG_SYMLINK", 0xA000000C),
                            getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", 0xA0000003))
            and os.path.normcase(os.path.realpath(path)) == os.path.normcase(os.path.abspath(path)))
try:
    before = supported_identity(os.lstat(path))
except FileNotFoundError:
    before = None
if before and (not safe_name(before) or not stat.S_ISREG(before.st_mode) or before.st_nlink != 1):
    raise OSError("An independent lock file is required")
flags = os.O_RDWR | os.O_CREAT
if hasattr(os, "O_NOFOLLOW"):
    flags |= os.O_NOFOLLOW
if hasattr(os, "O_BINARY"):
    flags |= os.O_BINARY
for attempt in range(5):
    try:
        descriptor = os.open(path, flags, 0o600)
        break
    except OSError as error:
        if os.name != "nt" or attempt == 4 or error.errno not in (errno.EACCES, errno.EPERM, errno.EBUSY):
            raise
        time.sleep(0.02 * (attempt + 1))
with os.fdopen(descriptor, "r+b", buffering=0) as lock:
    held = supported_identity(os.fstat(lock.fileno()))
    named = supported_identity(os.lstat(path))
    if (not safe_name(named) or not stat.S_ISREG(named.st_mode) or named.st_nlink != 1
            or held.st_ino == 0 or (named.st_dev, named.st_ino) != (held.st_dev, held.st_ino)
            or before and (before.st_dev, before.st_ino) != (held.st_dev, held.st_ino)):
        raise OSError("Lock identity changed")
    # Windows locks one existing byte; this file is never replaced or unlinked.
    if os.name == "nt" and supported_identity(os.fstat(lock.fileno())).st_size == 0:
        lock.write(b"\0")
        os.fsync(lock.fileno())
    deadline = time.monotonic() + float(sys.argv[2])
    while True:
        try:
            lock.seek(0)
            if os.name == "nt":
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except OSError as error:
            if error.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise
            if time.monotonic() >= deadline:
                sys.exit(75)
            time.sleep(0.02)
    try:
        named = supported_identity(os.lstat(path))
        if (not safe_name(named) or not stat.S_ISREG(named.st_mode) or named.st_nlink != 1
                or (named.st_dev, named.st_ino) != (held.st_dev, held.st_ino)):
            raise OSError("Lock identity changed")
        sys.stdout.buffer.write(b"locked\n")
        sys.stdout.buffer.flush()
        sys.stdin.buffer.read()
    finally:
        lock.seek(0)
        if os.name == "nt":
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
