#!/usr/bin/env bash
# Run on a Mac with Xcode 26, iOS 17+ simulator runtime and the SDK installed.
set -euo pipefail
cd "$(dirname "$0")/.."

project=ios/Munosapien.xcodeproj
scheme=Munosapien
xcodebuild -version
xcodebuild -resolvePackageDependencies -project "$project" -scheme "$scheme"

device_id="${MUNO_SIMULATOR_ID:-}"
if [ -z "$device_id" ]; then
    device_id="$(xcrun simctl list devices available --json | python3 -c '
import json,sys
entries = json.load(sys.stdin)["devices"]
for runtime in sorted(entries,reverse=True):
    if ".iOS-" not in runtime or int(runtime.split(".iOS-")[1].split("-")[0])<17:
        continue
    for device in entries[runtime]:
        if device["name"].startswith("iPhone") and device.get("isAvailable"):
            print(device["udid"])
            sys.exit(0)
sys.exit("Install an iPhone simulator with iOS 17 or newer")
')"
fi

xcodebuild -project "$project" -scheme "$scheme" -configuration Debug \
    -destination "platform=iOS Simulator,id=$device_id" -jobs 2 \
    -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test
