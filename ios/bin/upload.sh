#!/bin/sh
# Builds TREYN for the App Store and uploads it to App Store Connect, where it appears in
# TestFlight once Apple has processed it. No Xcode account is involved:
#
#   ios/bin/upload.sh        build number = the number of commits on this branch
#   ios/bin/upload.sh 42     an explicit build number
#
# Signing goes through an App Store Connect API key with the Admin role. With it, Apple
# signs the export with its cloud-managed distribution certificate, so no private signing
# key lives on this Mac. The key stays outside the repository; its file and IDs are read
# from ASC_API_ENV, by default ~/Documents/TREYN/appstore-connect/asc-api.env, which sets
# ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH.
#
# The archive is built unsigned on purpose. Automatic signing would sign it for
# development first, and a development profile needs a registered device. The App Store
# needs none: the export step signs for distribution.
set -eu

cd "$(dirname "$0")/.."

env_file="${ASC_API_ENV:-$HOME/Documents/TREYN/appstore-connect/asc-api.env}"
[ -r "$env_file" ] || { echo "No App Store Connect API key settings at $env_file" >&2; exit 1; }
set -a; . "$env_file"; set +a

# The default build number names a commit, so the tree has to be that commit.
if [ -z "${1:-}" ] && [ -n "$(git status --porcelain)" ]; then
  echo "Uncommitted changes: commit them first, or pass a build number." >&2
  exit 1
fi
build="${1:-$(git rev-list --count HEAD)}"
version=$(xcodebuild -project TREYN.xcodeproj -target TREYN -configuration Release -showBuildSettings 2>/dev/null \
  | awk '$1 == "MARKETING_VERSION" { print $3 }')
archive="$HOME/Library/Developer/Xcode/Archives/$(date +%Y-%m-%d)/TREYN $version ($build).xcarchive"
export_dir=$(mktemp -d)

echo "Archiving TREYN $version ($build)"
xcodebuild -quiet -project TREYN.xcodeproj -scheme TREYN -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archive" \
  CURRENT_PROJECT_VERSION="$build" CODE_SIGNING_ALLOWED=NO archive

echo "Signing and uploading"
xcodebuild -quiet -exportArchive -archivePath "$archive" -exportOptionsPlist ExportOptions.plist \
  -exportPath "$export_dir" -allowProvisioningUpdates \
  -authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID"
rm -rf "$export_dir"

echo "Uploaded TREYN $version ($build). It reaches TestFlight once Apple has processed it."
