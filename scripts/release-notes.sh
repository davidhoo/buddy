#!/usr/bin/env bash
set -euo pipefail

# Match the literal version, including dots, and require a real changelog item.
awk -v version="$1" '
  /^## \[/ {
    if (found) exit
    found = ($2 == "[" version "]" && $3 == "-" && $4 ~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)
  }
  found && /^---$/ { exit }
  found {
    print
    if (/^### (Added|Changed|Fixed|Removed)$/) section=1
    if (section && /^- [^[:space:]]/ && $0 != "- Release v" version && $0 != "- Release " version) item=1
  }
  END {
    if (!item) {
      print "CHANGELOG.md has no entry for [" version "] with release notes" > "/dev/stderr"
      exit 1
    }
  }
' "$2"
