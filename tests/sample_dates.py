"""A sample record's date, counted from today. ⚠️ NEVER A DAY WRITTEN BY HAND where the app compares it with now: it is out
of date once the villa's days of keeping have passed, and the release is refused with nothing wrong (2027-01-01, twice)."""
import time


def days_ago(n: float, hour: int = 8) -> str:
    return time.strftime(f"%Y-%m-%dT{hour:02d}:00:00Z", time.gmtime(time.time() - n * 86400))
