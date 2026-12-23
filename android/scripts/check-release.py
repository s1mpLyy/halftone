"""Uses the shrunk release build on a connected device or emulator the way a new person would.

The UI tests need the full debug build, so they can't find code that shrinking took away by mistake.
    python3 check-release.py app-release.apk [screenshot.png]
"""
import re
import subprocess
import sys
import time

APP = 'dev.hamzawi.halftone'


def adb(*args):
    return subprocess.run(['adb', *args], check=True, capture_output=True, timeout=120).stdout


def find(label):
    """Where something with this text or description is on screen, or None."""
    try:
        adb('shell', 'uiautomator', 'dump', '/sdcard/window.xml')
        xml = adb('exec-out', 'cat', '/sdcard/window.xml').decode()
    except subprocess.CalledProcessError:
        return None  # the screen was still moving
    for node in re.findall(r'<node [^>]*>', xml):
        if f' text="{label}"' in node or f' content-desc="{label}"' in node:
            a, b, c, d = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node).groups())
            return (a + c) // 2, (b + d) // 2
    return None


def wait(label):
    end = time.time() + 40
    while time.time() < end:
        at = find(label)
        if at:
            print('found', label, flush=True)
            return at
        time.sleep(0.5)
    print(adb('logcat', '-d', '-s', 'AndroidRuntime:E').decode())
    sys.exit(f'“{label}” never appeared')


def tap(label):
    x, y = wait(label)
    adb('shell', 'input', 'tap', str(x), str(y))


def start():
    adb('shell', 'am', 'start', '-W', '-n', f'{APP}/.MainActivity')


adb('install', '-r', sys.argv[1])
adb('shell', 'pm', 'clear', APP)
adb('logcat', '-c')
start()
tap('Make Colors Pop')
wait('Vibrance')
tap('Done')
tap('Presets')
tap('Vivid')
wait('Strength')
tap('Done')
tap('Export')
tap('Save to Gallery')
wait('Undo')
tap('Back')
wait('Coffee')
adb('shell', 'am', 'force-stop', APP)
start()  # the project has to survive that
tap('Coffee')
tap('Layers')
wait('Background')
if len(sys.argv) > 2:
    with open(sys.argv[2], 'wb') as f:
        f.write(adb('exec-out', 'screencap', '-p'))
saved = adb('shell', 'ls', '/sdcard/Pictures/Halftone').decode()
assert 'Coffee' in saved, saved
crashes = adb('logcat', '-d', '-s', 'AndroidRuntime:E').decode()
assert 'FATAL' not in crashes, crashes
print('The release build works')
