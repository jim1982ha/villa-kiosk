"""THE TESTS, RUN AS IF IT WERE LATER (retro, 2027-01-01). A sample record dated by hand is fresh the day it is written and
out of date a year on: 2.496.1140 and 2.496.1141 were refused by three such tests, with nothing wrong in the app.
`release.py tests` puts this folder on PYTHONPATH and sets VESTA_TESTS_DAYS_AHEAD, so a test that will break on a later
day breaks the day it is written. Python reads a `sitecustomize` by itself as it starts, before any other module.

Moved: the clock every module reads, and the date of files written during the run. Not moved: the monotonic clock
(waits and timeouts), and a file date a test set by hand. Without the variable, nothing at all.
"""
import os

if os.environ.get("VESTA_TESTS_DAYS_AHEAD"):
    import datetime as _dt
    import time as _time
    BY = int(os.environ["VESTA_TESTS_DAYS_AHEAD"]) * 86400
    _now, _now_ns = _time.time, _time.time_ns
    # When the RUN began, not this process: the first one says it and those it starts inherit it. Taken by each, a file
    # written more than 2s before the next process started read as 400 days old, by chance (2027-01-01).
    _started = float(os.environ.setdefault("VESTA_TESTS_STARTED", str(_now() - 2)))

    def _or_now(read):
        return lambda secs=None: read(_time.time() if secs is None else secs)

    _strftime, _local = _time.strftime, _time.localtime
    _time.time = lambda: _now() + BY
    _time.time_ns = lambda: _now_ns() + BY * 10**9
    _time.gmtime, _time.localtime, _time.ctime = _or_now(_time.gmtime), _or_now(_time.localtime), _or_now(_time.ctime)
    _time.strftime = lambda form, t=None: _strftime(form, _time.localtime() if t is None else t)

    _Real, _RealDate = _dt.datetime, _dt.date

    class _Kind(type):        # a moment or a day made by anything else is still one
        def __instancecheck__(cls, x):
            return isinstance(x, _Real if cls.__name__ == "datetime" else _RealDate)

        def __subclasscheck__(cls, c):
            return issubclass(c, _Real if cls.__name__ == "datetime" else _RealDate)

    class datetime(_Real, metaclass=_Kind):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(_time.time(), tz)

        @classmethod
        def utcnow(cls):
            return cls.fromtimestamp(_time.time(), _dt.timezone.utc).replace(tzinfo=None)

        @classmethod
        def today(cls):
            return cls.now()

    class date(_RealDate, metaclass=_Kind):
        @classmethod
        def today(cls):
            return cls.fromtimestamp(_time.time())

    _dt.datetime, _dt.date = datetime, date

    def _moved(r):
        if not _started <= r.st_mtime <= _now() + 2:
            return r
        whole = ("st_mode", "st_ino", "st_dev", "st_nlink", "st_uid", "st_gid", "st_size")
        named = {k: getattr(r, k) for k in dir(r) if k.startswith("st_") and k not in whole}
        for k in ("st_atime", "st_mtime", "st_ctime"):
            named[k] += BY
            named[k + "_ns"] += BY * 10**9
        return os.stat_result([*r[:7], *(int(named[k]) for k in ("st_atime", "st_mtime", "st_ctime"))], named)

    _stat, _lstat, _fstat = os.stat, os.lstat, os.fstat
    os.stat = lambda *a, **k: _moved(_stat(*a, **k))
    os.lstat = lambda *a, **k: _moved(_lstat(*a, **k))
    os.fstat = lambda fd: _moved(_fstat(fd))
