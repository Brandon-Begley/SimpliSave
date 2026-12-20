# First-time installation from a trusted checkout. Sends committed files only.
[CmdletBinding()]
param(
    [string]$Target,
    [ValidateRange(100,999999999)][int]$GuestId,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.-]*$')][string]$GuestName,
    [ValidateRange(1024,65535)][int]$HttpsPort = 8444,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
if ([bool]$GuestId -ne [bool]$GuestName) { throw 'Specify both -GuestId and -GuestName for Proxmox.' }
if ($GuestId -and $PSBoundParameters.ContainsKey('HttpsPort')) {
    throw 'A dedicated Tailscale guest node always uses HTTPS port 443.'
}
$port = if ($GuestId) { 443 } else { $HttpsPort }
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
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git'))) {
        throw 'Run the launcher from a trusted SimpliSave Git checkout.'
    }
    # The checkout may have been created by a different Windows account.
    # Scope trust to this script's directory and these two Git commands only.
    $gitRoot = $PSScriptRoot.Replace('\', '/')
    $repoArgs = @('-C', $gitRoot, '-c', "safe.directory=$gitRoot")
    $revision = git @repoArgs rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the SimpliSave commit. See the Git error above.' }
    git @repoArgs -c core.autocrlf=false archive --format=tar.gz "--output=$archive" $revision
    if ($LASTEXITCODE -ne 0) { throw 'Could not package the current commit.' }
    $files = @(tar -tzf $archive)
    if ($LASTEXITCODE -ne 0 -or $files -notcontains 'deploy_tailnet.py' -or $files -notcontains 'compose.yaml') {
        throw 'Missing deployment files. Update the checkout first.'
    }
    if ($files -match '(^|/)(\.env|data|backups|\.git)(/|$)|\.(sqlite3|pem|key)$') {
        throw 'Archive includes private files. Nothing sent.'
    }
    if ($GuestId -and ($files -notcontains 'compose.guest.yaml' -or $files -notcontains 'deploy_guest.py')) {
        throw 'Missing guest deployment files. Update the checkout first.'
    }
    Write-Host "Checked $revision for $Target on Tailscale HTTPS port $port."
    if ($CheckOnly) { return }
    if ($GuestId) {
        $guest = "pct exec $GuestId --"
        $actualName = ssh $Target "$guest hostname -s"
        if ($LASTEXITCODE -ne 0 -or $actualName -isnot [string] -or $actualName -ne $GuestName) {
            throw "Could not verify CT $GuestId as $GuestName on $Target. Nothing sent."
        }
        # Stream binary input directly to tar, without staging files on Proxmox.
        $command = "$guest sh -ec 'hostname -s | grep -Fxiq $GuestName && docker compose version </dev/null && python3 --version </dev/null && mkdir -m 700 /opt/simplisave && tar -xzf - -C /opt/simplisave'"
        $start = New-Object System.Diagnostics.ProcessStartInfo
        $start.FileName = (Get-Command ssh -CommandType Application | Select-Object -First 1).Source
        $start.Arguments = "-T $Target `"$command`""
        $start.UseShellExecute = $false
        $start.RedirectStandardInput = $true
        $transfer = [System.Diagnostics.Process]::Start($start)
        try {
            $source = [IO.File]::OpenRead($archive)
            try { $source.CopyTo($transfer.StandardInput.BaseStream) }
            finally { $source.Dispose(); $transfer.StandardInput.Close() }
            $transfer.WaitForExit()
            if ($transfer.ExitCode -ne 0) { throw 'Guest transfer failed. Check Docker, Python and whether /opt/simplisave already exists.' }
        } finally { $transfer.Dispose() }
        ssh -t $Target "$guest python3 /opt/simplisave/deploy_guest.py"
        $readHost = "$guest cat /opt/simplisave/.serve-host"
    } else {
        # A fresh private directory keeps existing deployments intact.
        ssh $Target 'if command -v pveversion >/dev/null; then exit 1; fi; umask 077; mkdir simplisave'
        if ($LASTEXITCODE -ne 0) { throw 'Use guest mode for Proxmox. Otherwise check SSH and whether ~/simplisave exists.' }
        scp $archive ("${Target}:simplisave/source.tar.gz")
        if ($LASTEXITCODE -ne 0) { throw 'Source transfer failed. Check ~/simplisave on the host.' }
        ssh -t $Target "cd simplisave && tar -xzf source.tar.gz && python3 deploy_tailnet.py --port $HttpsPort"
        $readHost = 'cat simplisave/.serve-host'
    }
    if ($LASTEXITCODE -ne 0) { throw 'Install stopped. See the output above and the recovery instructions in README.md.' }
    # Check from the actual client so Tailscale supplies the member's identity.
    $dns = ssh $Target $readHost
    if ($LASTEXITCODE -ne 0 -or $dns -isnot [string] -or $dns -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$') {
        throw 'Server setup finished. Use the printed HTTPS URL to verify access manually.'
    }
    $url = if ($GuestId) { "https://${dns}/" } else { "https://${dns}:${HttpsPort}/" }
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
