#!/usr/bin/env python3
"""CLI: python3 train.py [--steps 4000] | python3 train.py --generate "seed" """
import runpy, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
runpy.run_module("tinylib.model", run_name="__main__")
