"""Keeps this Mac from dozing off while the coach is writing: asleep, the answer stops halfway and nobody is told. It can't stop
the sleep from closing the lid, so Watch notices that one afterwards. Anywhere else than on a Mac it does nothing."""
import contextlib, os, subprocess, threading, time

CAFFEINATE = "/usr/bin/caffeinate"
GRACE = 120                      # seconds awake that an answer gets to finish after a sleep
AFTER = 60                       # seconds: the answer still has to be checked and saved, or asked for again


def hold(*until):
    try:
        return subprocess.Popen([CAFFEINATE, "-i", *until], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return None              # an answer matters more than staying awake


@contextlib.contextmanager
def awake():
    p = hold("-w", str(os.getpid()))                        # ends with the coach, should it stop halfway
    try:
        yield
    finally:
        hold("-t", str(AFTER))                              # before the other one ends, so there's no gap
        if p:
            p.terminate()
            p.wait()


class Watch:
    """Stops an answer that takes too long. The clock that timers use stands still while the Mac sleeps, so it's compared with the real
    one: after a sleep the answer gets GRACE to finish, as its connection may be dead. slept: whether that's what stopped it."""

    def __init__(self, timeout, stop, every=5, real=time.time, up=time.monotonic):
        self.left, self.stop, self.every, self.real, self.up = timeout, stop, every, real, up
        self.last, self.asleep, self.slept, self.done = (real(), up()), False, False, threading.Event()

    def __enter__(self):
        threading.Thread(target=self.watch, daemon=True).start()
        return self

    def __exit__(self, *_):
        self.done.set()

    def watch(self):
        while not self.done.wait(self.every):
            if self.check():
                return

    def check(self):
        now = self.real(), self.up()
        real, up = now[0] - self.last[0], now[1] - self.last[1]
        self.last, self.left = now, self.left - up
        if real - up > 60:
            self.asleep, self.left = True, min(self.left, GRACE)
        if self.left > 0:
            return False
        self.slept = self.asleep
        self.stop()
        return True
