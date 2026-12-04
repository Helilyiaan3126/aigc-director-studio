#!/bin/sh
exec node "$(dirname "$0")/studio.mjs" update "$@"

