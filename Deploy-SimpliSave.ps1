# First-time installation from a trusted checkout. Sends committed files only.
[CmdletBinding()]
param(
    [string]$Target,
    [ValidateRange(1024,65535)][int]$HttpsPort = 8444,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
if ($HttpsPort -eq 8080) { throw '8080 is reserved for the local app.' }
foreach ($tool in 'git','ssh','scp','tar') {
    Get-Command $tool -CommandType Application -ErrorAction Stop | Out-Null
}
if (-not $Target) { $Target = Read-Host 'Linux SSH destination (user@hostname)' }
if ($Target -notmatch '^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$') {
    throw 'Enter an SSH host alias or user@hostname, with no spaces or flags.'
}
$archive = Join-Path ([IO.Path]::GetTempPath()) ("simplisave-" + [guid]::NewGuid().ToString('N') + ".tar.gz")
try {
    $revision = git -C $PSScriptRoot rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Run this from the SimpliSave git checkout.' }
    git -C $PSScriptRoot -c core.autocrlf=false archive --format=tar.gz "--output=$archive" $revision
    if ($LASTEXITCODE -ne 0) { throw 'Could not package the current commit.' }
    $files = @(tar -tzf $archive)
    if ($LASTEXITCODE -ne 0 -or $files -notcontains 'deploy_tailnet.py' -or $files -notcontains 'compose.yaml') {
        throw 'Missing deployment files. Update the checkout first.'
    }
    if ($files -match '(^|/)(\.env|data|backups|\.git)(/|$)|\.(sqlite3|pem|key)$') {
        throw 'Archive includes private files. Nothing sent.'
    }
    Write-Host "Checked $revision for $Target on Tailscale HTTPS port $HttpsPort."
    if ($CheckOnly) { return }
    # A fresh private directory keeps existing deployments intact.
    ssh $Target 'umask 077; mkdir simplisave'
    if ($LASTEXITCODE -ne 0) { throw 'Could not create ~/simplisave. Check SSH and whether that folder already exists.' }
    scp $archive ("${Target}:simplisave/source.tar.gz")
    if ($LASTEXITCODE -ne 0) { throw 'Source transfer failed. Check ~/simplisave on the host.' }
    ssh -t $Target "cd simplisave && tar -xzf source.tar.gz && python3 deploy_tailnet.py --port $HttpsPort"
    if ($LASTEXITCODE -ne 0) { throw 'Install stopped. See the output above and the recovery instructions in README.md.' }
    # Check from the actual client so Tailscale supplies the member's identity.
    $dns = ssh $Target 'cat simplisave/.serve-host'
    if ($LASTEXITCODE -ne 0 -or $dns -isnot [string] -or $dns -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$') {
        throw 'Server setup finished. Use the printed HTTPS URL to verify access manually.'
    }
    $url = "https://${dns}:${HttpsPort}/"
    try {
        $health = Invoke-RestMethod -Uri ($url + 'healthz') -MaximumRedirection 0 -TimeoutSec 20
        if ($health.status -ne 'ok') { throw 'Unexpected health response.' }
    } catch {
        throw "Server setup finished. Client check failed at $url Check your Tailscale connection, HTTPS certificate, access policy and member login. $($_.Exception.Message)"
    }
    Write-Host "Verified SimpliSave from this PC: $url"
}
finally {
    if (Test-Path -LiteralPath $archive -PathType Leaf) { Remove-Item -LiteralPath $archive }
}
