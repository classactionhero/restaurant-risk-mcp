#!/usr/bin/env python3
"""Fleet chassis v1.1.1 build (adopted 2026-12-28, missing-items WS2).
Builds worker.js from the single-source fleet chassis + this server's
config.json + tools.js. Replaces the old _chassis-worker.js splice
build (kept as build_worker.py.pre-v110 / build.py.pre-v110 rollback).
"""
import subprocess, sys, os
HERE = os.path.dirname(os.path.abspath(__file__))
FLEET_BUILD = "/home/hatch/workspace/mcp-fleet/solve-for-all-2026-12-28/chassis/fleet-chassis/build.py"
r = subprocess.run([sys.executable, FLEET_BUILD, os.path.join(HERE, "config.json"),
                    os.path.join(HERE, "tools.js"), HERE])
sys.exit(r.returncode)
