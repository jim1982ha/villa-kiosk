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
    hand_over_folder(settings.out_dir, uid, gid)
    prepare_store(settings.store_path, uid, gid)
    return {"user": uid, "group": gid, "extra_groups": [], "umask": 0o022}


def after_run(settings) -> None:
    """What a script must never leave in its folder, removed: a link to another file (the agent, root, would follow
    it when it reads or sends "the file of that name") and anything that is neither a file nor a folder."""
    if not switched():
        return
    try:
        top = os.open(settings.out_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        return
    try:
        for name in os.listdir(top):
            try:
                st = os.stat(name, dir_fd=top, follow_symlinks=False)
            except OSError:
                continue
            linked = stat.S_ISREG(st.st_mode) and st.st_nlink > 1
            if stat.S_ISDIR(st.st_mode) or (stat.S_ISREG(st.st_mode) and not linked):
                continue
            try:
                os.unlink(name, dir_fd=top)
                log.warning("A skill script left %r in the out folder, which is not a plain file: removed", name)
            except OSError:
                pass
    finally:
        os.close(top)


def plain_file(path: str) -> bool:
    """Is `path` a file of its own: not a link to another one, and with no second name elsewhere? What the agent
    checks before it reads or sends "the file of that name" from a folder a script writes in."""
    try:
        st = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISREG(st.st_mode) and st.st_nlink == 1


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
        top = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        return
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
