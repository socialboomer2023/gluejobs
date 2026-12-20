Re-audit of the REMEDIATED platform (git HEAD at the time of snapshot). src_fixed/ is read-only. evaluator/ and tester/ have private writable sandbox copies.
Round 1 audit material lives in ../audit_workspace/ and must NOT be read by the Evaluator or Tester (independence). The Tech Lead may read it to verify remediation.
