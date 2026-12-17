# sitl/run_t7.py — run the T7 SITL rehearsal and write its artifact.
#
# Usage (from halcyon-p-backend/):
#   .venv/bin/python sitl/run_t7.py [--out PATH]
#
# Default artifact: sitl/t7_rehearsal_result.json
# The artifact is SITL evidence only: sitl_only=true, flight_claim=false.
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from sitl.harness import SitlHarness  # noqa: E402  (path set above)


def main() -> int:
    parser = argparse.ArgumentParser(description="T7 SITL rehearsal")
    parser.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent / "t7_rehearsal_result.json"),
        help="artifact JSON path",
    )
    args = parser.parse_args()

    result = SitlHarness().run_t7()
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")

    print(f"T7 SITL rehearsal: passed={result['passed']} "
          f"sitl_only={result['sitl_only']} flight_claim={result['flight_claim']}")
    for step in result["steps"]:
        lat = (step["actuator_step"] or {}).get("actuator_command_latency_ms")
        print(f"  {step['maneuver']:<14} accepted={step['envelope']['accepted']} "
              f"sent={step['dispatch'].get('sent')} "
              f"actuator_ms={lat} passed={step['passed']}")
    print(f"  security passed={result['security_checks']['passed']} "
          f"telemetry passed={result['telemetry_check']['passed']} "
          f"negative-envelope passed={result['negative_envelope_check']['passed']}")
    print(f"Artifact: {out_path}")
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
