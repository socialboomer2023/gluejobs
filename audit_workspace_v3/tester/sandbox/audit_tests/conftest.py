"""Tester fixtures. Convention: test_repro_* PASSES when the DEFECT is reproduced; test_control_* PASSES when a control HELD."""
import sys, uuid, os
from pathlib import Path
import pytest
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT)); sys.path.insert(0, str(Path(__file__).resolve().parent))
