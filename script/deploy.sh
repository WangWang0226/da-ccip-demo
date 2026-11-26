#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Preserve an explicit invocation override when .env also sets this flag.
verify_override="${VERIFY_CONTRACTS-}"

# .env is local shell configuration; never enable shell tracing around credentials.
if [[ -f .env ]]; then
  set -a
  source .env
  set +a
fi
if [[ -n "$verify_override" ]]; then export VERIFY_CONTRACTS="$verify_override"; fi

step="${1:-help}"
chain="${2:-}"
mode="${3:-}"
if [[ "$step" == help ]]; then
  echo 'Usage: bash script/deploy.sh <deploy|register|lane|application|fund|verify> <source|destination> [--broadcast]'
  echo '       bash script/deploy.sh all both --broadcast'
  echo 'Omit --broadcast to simulate a single step. Deploy runs from scratch on either chain.'
  exit 0
fi
[[ -z "$mode" || "$mode" == --broadcast ]] || { echo 'Unknown mode' >&2; exit 1; }
if [[ "$step" == all ]]; then
  [[ "$chain" == both && "$mode" == --broadcast ]] || {
    echo 'Use all both --broadcast, or simulate deploy on each chain separately; dry runs do not save cross-chain deployment state.' >&2
    exit 1
  }
  node script/check-config.mjs
  for next in deploy register lane application; do
    bash script/deploy.sh "$next" source --broadcast
    bash script/deploy.sh "$next" destination --broadcast
  done
  bash script/deploy.sh fund source --broadcast
  bash script/deploy.sh verify source
  bash script/deploy.sh verify destination
  exit 0
fi

case "$chain" in
  source) rpc="${ETHEREUM_SEPOLIA_RPC_URL:?Set ETHEREUM_SEPOLIA_RPC_URL}"; expected=11155111 ;;
  destination) rpc="${ARBITRUM_SEPOLIA_RPC_URL:?Set ARBITRUM_SEPOLIA_RPC_URL}"; expected=421614 ;;
  *) echo 'Chain must be source or destination' >&2; exit 1 ;;
esac
actual="$(node script/run-command.mjs cast chain-id --rpc-url "$rpc")"
[[ "$actual" == "$expected" ]] || { echo "Wrong RPC chain: expected $expected, got $actual" >&2; exit 1; }
case "$step" in
  deploy) contract=DeployChain ;;
  register) contract=RegisterToken ;;
  lane) contract=ConfigureLane ;;
  application) contract=ConfigureApplication ;;
  fund) [[ "$chain" == source ]] || exit 1; contract=FundVaults ;;
  verify) contract=VerifyDeployment ;;
  *) echo 'Unknown step; use help' >&2; exit 1 ;;
esac

if [[ -n "${DA_DEPLOYER_PRIVATE_KEY:-}" ]]; then
  DA_DEPLOYER="$(node script/signer-address.mjs DA_DEPLOYER)"
  export DA_DEPLOYER
fi
: "${DA_DEPLOYER:?Set DA_DEPLOYER or DA_DEPLOYER_PRIVATE_KEY}"
args=(forge script "script/${contract}.s.sol:${contract}" --rpc-url "$rpc" --sender "$DA_DEPLOYER" -vvv)
if [[ "$step" != verify ]]; then
  if [[ "$mode" == --broadcast ]]; then
    : "${DA_DEPLOYER_PRIVATE_KEY:?Set DA_DEPLOYER_PRIVATE_KEY}"
    node script/check-config.mjs
    args+=(--broadcast --slow)
    # Foundry's Shanghai fork can underprice current-chain gas. Estimate each transaction through RPC before sending.
    # --skip-simulation skips the second simulation pass; the script body and explicit dry runs still execute locally.
    if [[ "${RPC_GAS_ESTIMATION:-1}" == 1 ]]; then args+=(--skip-simulation); fi
    if [[ "$step" == deploy && "${VERIFY_CONTRACTS:-0}" == 1 ]]; then
      : "${ETHERSCAN_API_KEY:?Set ETHERSCAN_API_KEY for explorer source verification}"
      args+=(--verify --retries 12 --delay 5)
    fi
  fi
elif [[ -n "$mode" ]]; then
  echo 'verify is read-only; omit --broadcast' >&2
  exit 1
fi
node script/run-command.mjs "${args[@]}"
