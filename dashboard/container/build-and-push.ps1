# Build + push the GrizzWorks image to GitHub Container Registry (manual path)
#
# Use this when you have Docker Desktop locally and don't want to wait for
# GitHub Actions. One-time prep:
#   1. Create a classic PAT with the "write:packages" scope
#      (github.com → Settings → Developer settings → Personal access tokens).
#   2. docker login ghcr.io   ← the script will prompt you.
#
# Usage (from the folder that holds server.js):
#   powershell -File container\build-and-push.ps1 -Version 2.1.1
#
param(
  [string]$Version = "2.1.1",
  [string]$Owner = "cec406",
  [string]$Name = "grizzworks"
)

$ErrorActionPreference = "Stop"
$image = "ghcr.io/$Owner/$Name"

Write-Host "Building $image`:$Version (and :latest) ..."
docker build -t "${image}:${Version}" -t "${image}:latest" .
if ($LASTEXITCODE -ne 0) { throw "docker build failed" }

Write-Host ""
Write-Host "Logging in to ghcr.io (paste the PAT as the password) ..."
docker login ghcr.io
if ($LASTEXITCODE -ne 0) { throw "docker login failed" }

Write-Host ""
Write-Host "Pushing $Version and latest ..."
docker push "${image}:${Version}"
if ($LASTEXITCODE -ne 0) { throw "push failed" }
docker push "${image}:latest"

Write-Host ""
Write-Host "Done."
Write-Host "Make sure the package is PRIVATE (and grant customers access there):"
Write-Host "  https://github.com/users/$Owner/packages/container/$Name/settings"
