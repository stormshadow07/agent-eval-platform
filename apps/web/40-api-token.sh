#!/bin/sh
# Runs when the nginx container starts: puts the API token (written by the API container into the shared, read-only
# /secret volume) into the proxy configuration. The token is never baked into the image.
set -e
TOKEN=""
if [ -f /secret/api-token ]; then TOKEN="$(cat /secret/api-token)"; fi
sed "s|__API_TOKEN__|$TOKEN|" /etc/nginx/api.conf.tmpl > /etc/nginx/conf.d/default.conf
