#!/bin/sh
set -eu

range=${1:?usage: scripts/check-secrets.sh BASE..HEAD}
git rev-list "$range" >/dev/null

if [ -n "${GITLEAKS:-}" ]; then
  scanner=$GITLEAKS
else
  version=8.30.1
  case "$(uname -s)/$(uname -m)" in
    Darwin/arm64)
      platform=darwin_arm64
      checksum=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
      ;;
    Linux/x86_64)
      platform=linux_x64
      checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
      ;;
    *)
      printf 'Set GITLEAKS to a verified local scanner for this platform.\n' >&2
      exit 2
      ;;
  esac
  working=$(mktemp -d "${TMPDIR:-${RUNNER_TEMP:?Set TMPDIR to a verified temporary directory}}/repository-secrets.XXXXXX")
  trap 'rm -rf "$working"' EXIT
  asset="gitleaks_${version}_${platform}.tar.gz"
  curl -fsSL -o "$working/$asset" "https://github.com/gitleaks/gitleaks/releases/download/v$version/$asset"
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$working/$asset")
  else
    actual=$(shasum -a 256 "$working/$asset")
  fi
  [ "${actual%% *}" = "$checksum" ] || {
    printf 'Scanner archive failed checksum verification.\n' >&2
    exit 2
  }
  printf 'Verified scanner archive at %s\n' "$working/$asset"
  tar -xzf "$working/$asset" -C "$working" gitleaks
  scanner="$working/gitleaks"
fi

"$scanner" git . --log-opts="$range" --no-banner --no-color --redact -v
