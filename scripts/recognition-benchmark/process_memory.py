"""Peak resident memory of this process, excluding child processes."""

import sys


def peak_rss_mib():
    if sys.platform != "win32":
        import resource

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return peak / (1024 ** 2 if sys.platform == "darwin" else 1024)

    import ctypes as ct
    from ctypes import wintypes

    class ProcessMemoryCounters(ct.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("PageFaultCount", wintypes.DWORD),
            ("PeakWorkingSetSize", ct.c_size_t),
            ("remaining_counters", ct.c_size_t * 7),
        ]

    counters = ProcessMemoryCounters()
    counters.cb = ct.sizeof(counters)
    current = wintypes.HANDLE(ct.windll.kernel32.GetCurrentProcess())
    if not ct.windll.psapi.GetProcessMemoryInfo(current, ct.byref(counters), counters.cb):
        raise ct.WinError()
    return counters.PeakWorkingSetSize / 1024 ** 2
