#requires -Version 5
<#
Deploy the recipe site to s3://immaridel-s3-web (static website hosting).

Whitelists only the files the site serves (index.html, README.md, assets/,
Recipes/); everything else in the repo stays local. README.md is site
content - the app fetches it as its home page.

If the session has expired, run:  aws login

Usage:
  .\scripts\deploy.ps1           # deploy
  .\scripts\deploy.ps1 -DryRun   # preview without changing the bucket
#>
param([switch]$DryRun)

$bucket = "s3://immaridel-s3-web"
$root   = Split-Path -Parent $PSScriptRoot

$aws = (Get-Command aws.exe -ErrorAction SilentlyContinue).Source
if (-not $aws) { $aws = Join-Path $env:LOCALAPPDATA "Programs\Amazon\AWSCLIV2\aws.exe" }

$sync = @(
  "s3", "sync", "`"$root`"", $bucket,
  "--delete",                    # remove renamed/removed recipes from the bucket
  "--exact-timestamps",          # without this, Windows sync compares size only
  "--cache-control", "no-cache", # no CDN: make browsers re-fetch after each deploy
  "--exclude", "*",              # whitelist mode: never upload new repo junk
  "--include", "index.html",
  "--include", "README.md",
  "--include", "assets/*",
  "--include", "Recipes/*"
)
if ($DryRun) { $sync += "--dryrun" }

& $aws @sync
if ($LASTEXITCODE -ne 0) {
  Write-Warning "S3 sync failed - if the token expired, run: aws login"
  exit $LASTEXITCODE
}
Write-Host "deployed $root -> $bucket"
