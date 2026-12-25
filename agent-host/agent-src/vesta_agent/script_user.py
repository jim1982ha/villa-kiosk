"""Who a skill's script runs as, and the little it may touch (security audit A3-1, 2026-12-25).

⚠️ A SKILL'S SCRIPT IS NOT THE AGENT. It ran as the agent's own user (root in the image), so a script from an imported
skill could read every token (/run/vesta, the agent's /proc entries), rewrite the rules that bind it (policy.yaml,
limits.yaml, the skills' instructions) and ask the HA MCP server for anything. The image now has an unprivileged user,
`vesta-skill` (Dockerfile), and every script is started as it (skills.run_script, the one place a script starts).

What that user is given, and nothing else:

    reads    the agent's code (its PYTHONPATH), the skills folder, the agent's rules (policy.yaml, limits.yaml…),
             the knowledge pack and the agent's records beside it: all owned by root, readable, never writable
    writes   the folder it runs in (the out folder, or the run's own), the files and the folders directly in it:
             made its own when it starts. What it may leave there is plain files and folders: a link is removed when it ends
             the skill store (vesta_store.sqlite) and that file's journal: the two FILES are its own, their folder is
             not (vesta_shared.store keeps the journal in place: journal_mode TRUNCATE)
    reaches  Home Assistant through the agent's read-only door alone (ha_read_door); the HA MCP server's own address
             is a secret it is never told

Where the agent is not root (a developer's machine, the tests) nothing can be switched: the script runs as the agent
does, as before. Where it is root and the image has no such user, no script runs at all, and the answer says why.
"""
from __future__ import annotations

import errno
import logging
import os
import pwd
import stat

log = logging.getLogger("vesta")

USER = "vesta-skill"
#: the skill store and its journal: the script user's own files
STORE_MODE = 0o660
JOURNAL = "-journal"
_OPEN = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
_FOLDER = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
#: how many folders deep a script's leftovers are looked for (after_run): a run's folder is two deep (runs/<run>)
DEPTH = 8


class NoScriptUser(RuntimeError):
    """The agent is root and the image has no `vesta-skill` user: a script would run as root, so none runs."""


def account() -> tuple[int, int] | None:
    """(uid, gid) of the script user, None where the system has none."""
    try:
        pw = pwd.getpwnam(USER)
    except KeyError:
        return None
    return pw.pw_uid, pw.pw_gid


def switched() -> bool:
    """Do scripts run as another user here? Only where the agent is root (the image)."""
    return os.geteuid() == 0


def for_run(settings) -> dict:
    """What `subprocess` is told so the script runs as the script user, its folders prepared: {} where the agent is not
    root. Raises NoScriptUser where it is root and there is no such user."""
    if not switched():
        return {}
    who = account()
    if who is None:
        raise NoScriptUser(f"No skill script runs: this image has no \"{USER}\" user to run it as.")
    uid, gid = who
    data = getattr(settings, "data_dir", None)
    for folder in (getattr(settings, "config_dir", None), getattr(settings, "skills_dir", None)):
        if folder:
            readable_not_writable(folder)
    # the folder each of them sits in may be passed through (never listed): closed to others, no script would start
    for folder in (getattr(settings, "config_dir", None), getattr(settings, "skills_dir", None), data):
        if folder:
            _mode(os.path.dirname(os.path.abspath(folder)), add=0o001, drop=0)
    if data:
        _mode(data, add=0o005, drop=0o002)
        claude = getattr(settings, "claude_dir", None)
        if claude and os.path.isdir(claude):
            _mode(claude, add=0, drop=0o077)             # the AI's own conversations: no script's business
    hand_over_out_folder(settings, uid, gid)
    prepare_store(settings.store_path, uid, gid)
    return {"user": uid, "group": gid, "extra_groups": [], "umask": 0o022}


def after_run(settings) -> None:
    """What a script must never leave in its folder, removed: a link to another file (the agent, root, would follow
    it when it reads or sends "the file of that name") and anything that is neither a file nor a folder. In the
    folders below it too (review of 2026-12-25: out/voice and out/events are the script user's own as well)."""
    try:
        # from the out folder itself, whichever run's folder the script ran in: all of it is the script user's
        top = _folder_inside(out_place(settings)[0], [])
    except OSError:
        return
    try:
        _clean(top, DEPTH)
    finally:
        os.close(top)


def _clean(top: int, deeper: int) -> None:
    """Every link and every thing that is neither a plain file nor a folder removed from the open folder `top` and
    from the folders in it, `deeper` levels down. By open folder, never by name: a folder swapped for a link meanwhile
    is not entered."""
    try:
        names = os.listdir(top)
    except OSError:
        return
    for name in names:
        try:
            st = os.stat(name, dir_fd=top, follow_symlinks=False)
        except OSError:
            continue
        if stat.S_ISDIR(st.st_mode):
            if deeper > 0:
                try:
                    sub = os.open(name, _FOLDER, dir_fd=top)
                except OSError:
                    continue
                try:
                    _clean(sub, deeper - 1)
                finally:
                    os.close(sub)
            continue
        if stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
            continue
        try:
            os.unlink(name, dir_fd=top)
            log.warning("A skill script left %r in the out folder, which is not a plain file: removed", name)
        except OSError:
            pass


def plain_file(path: str) -> bool:
    """Is `path` a file of its own: not a link to another one, and with no second name elsewhere? What the agent
    checks before it reads or sends "the file of that name" from a folder a script writes in."""
    try:
        st = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISREG(st.st_mode) and st.st_nlink == 1


# ---------------------------------------------------------------------- a file of the out folder, opened by the agent
class NotPlain(OSError):
    """The name is not a file of its own inside the folder: a link, a second name of another file, a pipe, or a
    path that leaves the folder."""


def _names(name: str) -> list[str]:
    parts = str(name or "").split("/")
    if os.path.isabs(str(name or "")) or any(p in ("", ".", "..") for p in parts):
        raise NotPlain(errno.EINVAL, "not a name inside the folder", str(name))
    return parts


def _folder_inside(folder: str, parts: list[str], make: bool = False) -> int:
    """The open folder `folder`/`parts`: `folder` as the agent names it, each part below it never through a link
    (`make`: made when missing)."""
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        for part in parts:
            if make:
                try:
                    os.mkdir(part, 0o755, dir_fd=fd)
                except FileExistsError:
                    pass
            nxt = os.open(part, _FOLDER, dir_fd=fd)
            os.close(fd)
            fd = nxt
    except BaseException:
        os.close(fd)
        raise
    return fd


def open_inside(folder: str, name: str, flags: int = os.O_RDONLY, mode: int = 0o644) -> int:
    """The file `name` of `folder` opened (`flags` as os.open takes them), as an open file's number: THE way the agent
    opens a file in a folder a skill's script can write (the out folder, a run's own, out/voice, out/events).

    ⚠️ NEVER THROUGH A LINK, AND ONLY INSIDE THE FOLDER (review of 2026-12-25): the agent is root, and a script (or
    what it left running) can put a link where the agent is about to read, copy or write "the file of that name", or
    swap one of the folders on the way for a link. `name` is a file's name, or folders then a name ("voice/a.ogg",
    "runs/<run>/facts.json"); no part of it is followed as a link, the file must be a plain one with no second name
    elsewhere, and a file to be made (O_CREAT) has its folders made. Anything else raises OSError (NotPlain)."""
    parts = _names(name)
    top = _folder_inside(folder, parts[:-1], make=bool(flags & os.O_CREAT))
    try:
        # emptied only once it is known to be a file of its own: O_TRUNC would empty whatever a second name points to
        fd = os.open(parts[-1], (flags & ~os.O_TRUNC) | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, mode, dir_fd=top)
    finally:
        os.close(top)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            raise NotPlain(errno.ELOOP, "not a plain file of its own", str(name))
        if flags & os.O_TRUNC:
            os.ftruncate(fd, 0)
    except BaseException:
        os.close(fd)
        raise
    return fd


def read_inside(folder: str, name: str) -> bytes:
    """What the file `name` of `folder` holds (open_inside)."""
    with os.fdopen(open_inside(folder, name), "rb") as f:
        return f.read()


def write_inside(folder: str, name: str, content: bytes | str) -> None:
    """`content` written as the file `name` of `folder`, replacing it (open_inside)."""
    data = content.encode("utf-8") if isinstance(content, str) else content
    with os.fdopen(open_inside(folder, name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC), "wb") as f:
        f.write(data)


def remove_inside(folder: str, name: str) -> None:
    """The file `name` of `folder` removed: the name itself (a link goes, never what it points to), reached through
    no link. Missing already: nothing."""
    try:
        parts = _names(name)
        top = _folder_inside(folder, parts[:-1])
    except OSError:
        return
    try:
        os.unlink(parts[-1], dir_fd=top)
    except OSError:
        pass
    finally:
        os.close(top)


def read_file(path: str) -> bytes:
    """What the file at `path` holds, for a file the agent knows by its whole path (a page to send, a run's notes)
    and whose folder a script may write: the file a plain one with no second name, and no link on the way but one
    root made (or, where the agent is not root, the agent's own user: a developer's machine). Raises OSError."""
    parts = [p for p in os.path.abspath(str(path)).split(os.sep) if p]
    if not parts:
        raise NotPlain(errno.EINVAL, "not a file", str(path))
    trusted = {0, os.geteuid()}
    fd = os.open(os.sep, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        for part in parts[:-1]:
            try:
                nxt = os.open(part, _FOLDER, dir_fd=fd)
            except OSError as e:
                if e.errno not in (errno.ELOOP, errno.ENOTDIR) or os.stat(
                        part, dir_fd=fd, follow_symlinks=False).st_uid not in trusted:
                    raise
                nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=fd)
            os.close(fd)
            fd = nxt
        file = os.open(parts[-1], _OPEN, dir_fd=fd)
    finally:
        os.close(fd)
    with os.fdopen(file, "rb") as f:
        st = os.fstat(file)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            raise NotPlain(errno.ELOOP, "not a plain file of its own", str(path))
        return f.read()


def name_inside(folder: str, path: str) -> str | None:
    """`path` as a name below `folder` ("voice/a.wav"), None when it is written outside it. By the words of the path
    only: what the name then is, is open_inside's to check."""
    rel = os.path.relpath(os.path.abspath(str(path)), os.path.abspath(folder))
    return None if rel == os.curdir or rel == os.pardir or rel.startswith(os.pardir + os.sep) else rel


def out_place(settings) -> tuple[str, str]:
    """The out folder as (the agent's own folder of it, the run's folder below it or ""): a run's folder (out/runs/<run>,
    out/chats/<chat>) is reached from the out folder itself, which only root can replace, never by its whole path."""
    data, run = getattr(settings, "data_dir", None), getattr(settings, "run_folder", None)
    if data and run and os.path.abspath(settings.out_dir) == os.path.abspath(os.path.join(data, "out", run)):
        return os.path.join(data, "out"), run
    return settings.out_dir, ""


def out_name(settings, name: str) -> tuple[str, str]:
    """(folder, name) for open_inside: the file `name` of these settings' out folder."""
    top, run = out_place(settings)
    return top, f"{run}/{name}" if run else name


def _out_folder(settings) -> int:
    """These settings' out folder, open: a run's own reached through no link (out_place)."""
    top, run = out_place(settings)
    return _folder_inside(top, _names(run) if run else [])


# ---------------------------------------------------------------------- the pieces
def _mode(path: str, add: int, drop: int) -> None:
    """`path`'s mode with the bits of `add` set and those of `drop` cleared; a link is never followed."""
    try:
        st = os.lstat(path)
        if stat.S_ISLNK(st.st_mode):
            return
        want = (stat.S_IMODE(st.st_mode) | add) & ~drop
        if want != stat.S_IMODE(st.st_mode):
            os.chmod(path, want)
    except OSError:
        pass


def readable_not_writable(folder: str) -> None:
    """Every file and folder under `folder` readable by the script user and writable by root alone.

    ⚠️ A FILE THE PAGE MADE WAS ROOT'S ALONE (mode 0600: tempfile's default, ui.changes._write before this version): a
    script that is no longer root would read no limits.yaml and no skill file made on the page. Checked at each run:
    another Home Assistant app may have written the file since."""
    _mode(folder, add=0o005, drop=0o002)
    for base, dirs, files in os.walk(folder):
        for d in dirs:
            _mode(os.path.join(base, d), add=0o005, drop=0o002)
        for f in files:
            _mode(os.path.join(base, f), add=0o004, drop=0o002)


def _own(fd: int, uid: int, gid: int, mode: int | None = None) -> None:
    """The open file or folder made the script user's: a plain file with one name, or a folder (itself, not what it
    holds)."""
    st = os.fstat(fd)
    if stat.S_ISDIR(st.st_mode):
        if (st.st_uid, st.st_gid) != (uid, gid):
            os.fchown(fd, uid, gid)
        if stat.S_IMODE(st.st_mode) & 0o700 != 0o700:
            os.fchmod(fd, stat.S_IMODE(st.st_mode) | 0o700)
    elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
        if (st.st_uid, st.st_gid) != (uid, gid):
            os.fchown(fd, uid, gid)
        if mode is not None and stat.S_IMODE(st.st_mode) != mode:
            os.fchmod(fd, mode)


def _hand_over(top: int, uid: int, gid: int) -> None:
    """The open folder `top`, each plain file and each folder directly in it, the script user's own: the files scripts
    wrote as root before this version are overwritten at their next run (nightly.json, a report's facts.json), and a
    script writes beside a file the agent left it in a folder there (out/voice: a voice message's audio, made a .wav
    by its skill). A folder's own contents stay as they are. ⚠️ BY OPEN FILE, NEVER BY NAME, AND NEVER A LINK: a script can leave a link named
    like a file here, and a file with a second name elsewhere (st_nlink > 1) is not handed over either.
    ⚠️ NO STICKY, GROUP-WRITABLE FOLDER: on a system with fs.protected_regular=2 root itself is refused when it
    writes again a file another user owns in one (the AI's save_file after a script)."""
    _own(top, uid, gid)
    for name in os.listdir(top):
        try:
            fd = os.open(name, _OPEN, dir_fd=top)
        except OSError:
            continue                                         # a link, or gone meanwhile
        try:
            _own(fd, uid, gid)
        except OSError:
            pass
        finally:
            os.close(fd)


def hand_over_folder(folder: str, uid: int, gid: int) -> None:
    """The folder a script is about to run in (and the files directly in it) made usable by the script user."""
    try:
        top = os.open(folder, _FOLDER)
    except OSError:
        return
    _hand_over_open(top, uid, gid)


def hand_over_out_folder(settings, uid: int, gid: int) -> None:
    """These settings' out folder handed over (hand_over_folder), a run's own reached through no link: `runs` or
    `chats` swapped for a link by an earlier script would have the agent hand over a folder elsewhere."""
    try:
        top = _out_folder(settings)
    except OSError:
        return
    _hand_over_open(top, uid, gid)


def _hand_over_open(top: int, uid: int, gid: int) -> None:
    try:
        _hand_over(top, uid, gid)
    except OSError as e:
        log.warning("The out folder could not be prepared for the skill scripts (%s)", type(e).__name__)
    finally:
        os.close(top)


def prepare_store(path: str, uid: int | None = None, gid: int | None = None) -> None:
    """The skill store and its journal exist, and (given `uid`) are the script user's own files.

    ⚠️ THE JOURNAL IS MADE HERE AND STAYS: the script user cannot create a file in the store's folder (the agent's data
    folder is root's), and SQLite writes nothing without its journal beside the store. vesta_shared.store asks SQLite
    to empty the journal after each write instead of deleting it (journal_mode TRUNCATE)."""
    if not path or not os.path.isdir(os.path.dirname(path) or "."):
        return
    for p in (path, path + JOURNAL):
        try:
            fd = os.open(p, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, STORE_MODE)
        except OSError:
            continue
        try:
            if uid is not None and gid is not None:
                _own(fd, uid, gid, STORE_MODE)
        except OSError:
            pass
        finally:
            os.close(fd)
