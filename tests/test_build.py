"""Makes the plain command run something: python3 -m unittest discover -s tests

unittest only looks at test*.py by default, and the suites here are named *_test.py,
so without this file that command reports 0 tests and still looks like a pass.
"""
import sys

sys.dont_write_bytecode = True

import build_course_test
import build_test


def load_tests(loader, _tests, _pattern):
    return loader.suiteClass(loader.loadTestsFromModule(m) for m in (build_test, build_course_test))
