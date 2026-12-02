#!/usr/bin/env bash
# Runs each tests/<case>.tftest.hcl against a scratch copy of this module whose
# github/<case>.yml comes from tests/fixtures/<case>.yml. A case can also
# provide tests/fixtures/<case>.tfstate.json (state the config reads, such as
# grants on archived repositories) and tests/fixtures/<case>_override.tf
# (copied into the module, such as extra locals). The GitHub provider is
# mocked, so no credentials or network access to GitHub are needed.
set -euo pipefail

module="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/github" "$work/terraform"
cp "$module"/*.tf "$work/terraform/"
cp -R "$module/tests" "$work/terraform/tests"
cd "$work/terraform"
terraform init -backend=false -input=false -no-color > /dev/null

status=0
for test in tests/*.tftest.hcl; do
  name="$(basename "$test" .tftest.hcl)"
  cp "tests/fixtures/$name.yml" "../github/$name.yml"
  if [[ -f "tests/fixtures/$name.tfstate.json" ]]; then
    cp "tests/fixtures/$name.tfstate.json" "$name.tfstate.json"
  else
    echo '{}' > "$name.tfstate.json"
  fi
  rm -f zz_case_override.tf
  if [[ -f "tests/fixtures/${name}_override.tf" ]]; then
    cp "tests/fixtures/${name}_override.tf" zz_case_override.tf
  fi
  TF_WORKSPACE="$name" terraform test -no-color -filter="$test" || status=1
done
exit "$status"
