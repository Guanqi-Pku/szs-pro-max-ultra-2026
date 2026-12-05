#!/bin/sh
exec sh "$(dirname -- "$0")/scripts/start.sh" --public "$@"
