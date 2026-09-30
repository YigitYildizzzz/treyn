# Sourced by start.sh before either role starts.
#
# Apple's certificates have to be files: openssl signs Wallet passes from paths, and the
# purchase check reads Apple's roots from paths. This platform keeps no disk between
# deploys, so each file arrives base64-encoded in the environment and is written out here,
# into a directory only this process can read. The path variable the code already reads
# is then pointed at it:
#
#   PASS_CERTIFICATE_BASE64 -> PASS_CERTIFICATE   the pass type certificate (PEM)
#   PASS_KEY_BASE64         -> PASS_KEY           its private key (PEM)
#   PASS_WWDR_BASE64        -> PASS_WWDR          Apple's WWDR intermediate (PEM)
#   APPLE_ROOT_CERTS_BASE64 -> APPLE_ROOT_CERTS   Apple's roots, comma-separated
#
# A path variable that is already set wins, so a machine with real files keeps them.
#
# A value that will not decode is reported and skipped rather than stopping the boot.
# Wallet and the purchase check then answer "not configured", which the app survives. An
# API that will not start is not survivable.

certificate_dir="${TMPDIR:-/tmp}/treyn-certificates"
(umask 077 && mkdir -p "$certificate_dir")

# decode_to BASE64 FILE: succeeds only when something decoded.
decode_to() {
  (umask 077 && printf %s "$1" | base64 -d > "$2" 2>/dev/null) && [ -s "$2" ]
}

# materialise PATH_VAR BASE64_VAR FILE_NAME
materialise() {
  eval "set_path=\${$1:-} encoded=\${$2:-}"
  if [ -n "$set_path" ] || [ -z "$encoded" ]; then
    return 0
  fi
  if decode_to "$encoded" "$certificate_dir/$3"; then
    export "$1=$certificate_dir/$3"
  else
    rm -f "$certificate_dir/$3"
    echo "start.sh: $2 did not decode; $1 left unset" >&2
  fi
}

materialise PASS_CERTIFICATE PASS_CERTIFICATE_BASE64 pass-certificate.pem
materialise PASS_KEY PASS_KEY_BASE64 pass-key.pem
materialise PASS_WWDR PASS_WWDR_BASE64 wwdr.pem

if [ -z "${APPLE_ROOT_CERTS:-}" ] && [ -n "${APPLE_ROOT_CERTS_BASE64:-}" ]; then
  roots=""
  n=0
  saved_ifs=$IFS
  IFS=,
  for encoded in $APPLE_ROOT_CERTS_BASE64; do
    n=$((n + 1))
    if decode_to "$encoded" "$certificate_dir/apple-root-$n.cer"; then
      roots="${roots:+$roots,}$certificate_dir/apple-root-$n.cer"
    else
      rm -f "$certificate_dir/apple-root-$n.cer"
      echo "start.sh: root $n in APPLE_ROOT_CERTS_BASE64 did not decode; skipped" >&2
    fi
  done
  IFS=$saved_ifs
  if [ -n "$roots" ]; then
    export APPLE_ROOT_CERTS="$roots"
  fi
fi

# The pass icon is not a secret, so it ships with the code.
if [ -z "${PASS_ICON:-}" ]; then
  export PASS_ICON="$PWD/assets/wallet/icon.png"
fi
