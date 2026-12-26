#!/usr/bin/env bash
set -euo pipefail

# OSS Public-Repository Sanitizer Gate (`ecc-github-agents`)
# Scans git-tracked text files for leaked secrets, internal tracker IDs,
# corporate hostnames, hardcoded personal home paths, and non-example emails.
# Never prints matched secret text; outputs `file:line:RULE_ID` only.

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "SANITIZE_ERROR not inside a git work tree" >&2
  exit 1
fi

mapfile -d '' -t TRACKED_FILES < <(git ls-files -z)

if [[ ${#TRACKED_FILES[@]} -eq 0 ]]; then
  echo "SANITIZE_WARN no tracked files to scan"
  exit 0
fi

VIOLATIONS=0
SCANNED=0

report_matches() {
  local file="$1"
  local rule="$2"
  local pattern="$3"
  local extra_flag="${4:-}"

  local matches
  if [[ -n "$extra_flag" ]]; then
    matches="$(grep -InE "$extra_flag" -- "$pattern" "$file" 2>/dev/null || true)"
  else
    matches="$(grep -InE -- "$pattern" "$file" 2>/dev/null || true)"
  fi
  if [[ -z "$matches" ]]; then
    return
  fi

  while IFS= read -r entry; do
    [[ -z "$entry" ]] && continue
    local line_no="${entry%%:*}"
    local line_text="${entry#*:}"
    if [[ "$line_text" == *"sanitize-allow"* ]]; then
      continue
    fi
    echo "${file}:${line_no}:${rule}"
    VIOLATIONS=$((VIOLATIONS + 1))
  done <<< "$matches"
}

check_emails() {
  local file="$1"
  local email_re='[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
  local allow_re='^[A-Za-z0-9._%+-]+@(example\.(com|org|net)|users\.noreply\.github\.com)$'

  local matches
  matches="$(grep -InE -- "$email_re" "$file" 2>/dev/null || true)"
  if [[ -z "$matches" ]]; then
    return
  fi

  while IFS= read -r entry; do
    [[ -z "$entry" ]] && continue
    local line_no="${entry%%:*}"
    local line_text="${entry#*:}"
    if [[ "$line_text" == *"sanitize-allow"* ]]; then
      continue
    fi
    # Public npm registry deprecation notices in auto-generated lockfiles may cite upstream maintainer contacts.
    if [[ "$file" == "package-lock.json" && "$line_text" =~ ^[[:space:]]*\"deprecated\"[[:space:]]*: ]]; then
      continue
    fi
    local found_bad=0
    local addr
    while IFS= read -r addr; do
      [[ -z "$addr" ]] && continue
      if ! printf '%s\n' "$addr" | grep -iEq -- "$allow_re"; then
        found_bad=1
        break
      fi
    done < <(printf '%s\n' "$line_text" | grep -oE -- "$email_re" || true)

    if [[ $found_bad -eq 1 ]]; then
      echo "${file}:${line_no}:NON_EXAMPLE_EMAIL"
      VIOLATIONS=$((VIOLATIONS + 1))
    fi
  done <<< "$matches"
}

for file in "${TRACKED_FILES[@]}"; do
  [[ -z "$file" ]] && continue
  if [[ "$file" == "scripts/sanitize-check.sh" ]]; then
    continue
  fi
  if [[ ! -f "$file" || -L "$file" ]]; then
    continue
  fi
  if head -n 5 "$file" 2>/dev/null | grep -Fq "sanitize-allow-file"; then
    continue
  fi

  SCANNED=$((SCANNED + 1))

  report_matches "$file" "SECRET_GITHUB_TOKEN" '((ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})'
  report_matches "$file" "SECRET_ANTHROPIC_KEY" 'sk-ant-[A-Za-z0-9_-]{16,}'
  report_matches "$file" "SECRET_OPENAI_KEY" '(^|[^A-Za-z0-9_-])sk-(proj-)?[A-Za-z0-9_-]{20,}'
  report_matches "$file" "SECRET_AWS_KEY" '(^|[^A-Za-z0-9])(AKIA|ASIA)[0-9A-Z]{16}([^A-Za-z0-9]|$)'
  report_matches "$file" "SECRET_PEM_PRIVATE_KEY" '-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----'
  report_matches "$file" "INTERNAL_TRACKER_ID" '(^|://|[^A-Za-z0-9_./-])(b/[0-9]{6,}|cl/[0-9]{6,}|[gG][oO]/[A-Za-z0-9_-]+)'
  report_matches "$file" "CORP_HOSTNAME" '(([A-Za-z0-9-]+\.)?(corp|internal)\.google\.com|(^|[^A-Za-z0-9_-])google3/)' '-i'
  report_matches "$file" "PERSONAL_HOME_PATH" '(/Users/[A-Za-z0-9._-]+(/|$|[^A-Za-z0-9._-])|/home/[A-Za-z0-9._-]+(/|$|[^A-Za-z0-9._-])|/usr/local/google/home(/|$|[^A-Za-z0-9._-]))'
  check_emails "$file"
done

if [[ $VIOLATIONS -gt 0 ]]; then
  echo "SANITIZE_FAIL violations=${VIOLATIONS} scanned=${SCANNED}" >&2
  exit 1
fi

echo "SANITIZE_OK scanned=${SCANNED}"
exit 0
