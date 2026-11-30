#!/usr/bin/env bash
# macOS: double-click this in Finder to start autobots in a Terminal window. Same as ./run.sh (and takes the same arguments).
cd "$(dirname "$0")" || exit 1
exec ./run.sh "$@"
