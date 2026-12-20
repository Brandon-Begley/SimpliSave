# Install from a trusted checkout, or resume the files already in a Proxmox guest.
[CmdletBinding()]
param(
    [string]$Target,
    [ValidateRange(100,999999999)][int]$GuestId,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.-]*$')][string]$GuestName,
    [ValidateRange(1024,65535)][int]$HttpsPort = 8444,
    [switch]$CheckOnly,
    [switch]$Diagnose,
    [switch]$Resume
)
$ErrorActionPreference = 'Stop'
if ($Resume -and ($Diagnose -or $CheckOnly -or -not $GuestId)) {
    throw 'Use -Resume with -GuestId and -GuestName, without -CheckOnly or -Diagnose.'
}
if ([bool]$GuestId -ne [bool]$GuestName) { throw 'Specify both -GuestId and -GuestName for Proxmox.' }
if ($GuestId -and $PSBoundParameters.ContainsKey('HttpsPort')) {
    throw 'A dedicated Tailscale guest node always uses HTTPS port 443.'
}
$port = if ($GuestId) { 443 } else { $HttpsPort }
if ($HttpsPort -eq 8080) { throw '8080 is reserved for the local app.' }
if ($Diagnose -and ($CheckOnly -or -not $GuestId)) {
    throw 'Use -Diagnose with -GuestId and -GuestName, without -CheckOnly.'
}

function Write-DeployCheck([string]$Result) {
    # Only record fixed stage labels, never SSH output, addresses or authentication links.
    if ($Diagnose) {
        Set-Content -LiteralPath (Join-Path $PSScriptRoot '.deploy-check') -Value $Result -Encoding ASCII
        Write-Host $Result
    }
}

function New-DeployArchive([string]$archive) {
    Write-DeployCheck 'Checking local Git checkout'
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git'))) {
        throw 'Run the launcher from a trusted SimpliSave Git checkout.'
    }
    # The checkout may have been created by a different Windows account.
    # Scope trust to this script's directory and these two Git commands only.
    $gitRoot = $PSScriptRoot.Replace('\', '/')
    $repoArgs = @('-C', $gitRoot, '-c', "safe.directory=$gitRoot")
    $revision = git @repoArgs rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the SimpliSave commit. See the Git error above.' }
    Write-DeployCheck 'Checking Git archive'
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
}

if (-not $Target) { $Target = Read-Host 'Linux SSH destination (user@hostname)' }
if ($Target -notmatch '^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$') {
    throw 'Enter an SSH host alias or user@hostname, with no spaces or flags.'
}
$archive = Join-Path ([IO.Path]::GetTempPath()) ("simplisave-" + [guid]::NewGuid().ToString('N') + ".tar.gz")
try {
    $tools = if ($Resume) { 'ssh' } else { 'git','ssh','scp','tar' }
    foreach ($tool in $tools) {
        Write-DeployCheck "Checking $tool"
        Get-Command $tool -CommandType Application -ErrorAction Stop | Out-Null
    }
    if (-not $Resume) { New-DeployArchive $archive }
    if ($CheckOnly) { return }
    if ($GuestId) {
        $guest = "pct exec $GuestId --"
        # Use a single read-only SSH session to isolate failures before any upload.
        $checks = @(
            'command -v pct >/dev/null || exit 20'
            "pct status $GuestId | grep -q '^status: running' || exit 21"
            "$guest hostname -s | grep -Fxiq $GuestName || exit 22"
            "$guest docker info >/dev/null || exit 23"
            "$guest docker compose version >/dev/null || exit 24"
            "$guest python3 --version >/dev/null || exit 25"
            "$guest tar --version >/dev/null || exit 26"
            "$guest test ! -e /opt/simplisave && exit 0"
            "$guest test -f /opt/simplisave/deploy_guest.py || exit 27"
            "$guest test -s /opt/simplisave/.serve-host || exit 28"
            'exit 29'
        )
        $issues = @{
            20 = 'SSH connected but pct is unavailable. Check the Proxmox host and SSH account.'
            21 = 'CT is missing, stopped or inaccessible. Check pct status on the Proxmox node.'
            22 = 'Guest hostname verification failed. Check the CT ID and short hostname.'
            23 = 'Docker is unavailable inside the guest. Check docker info.'
            24 = 'Docker Compose is unavailable inside the guest. Check docker compose version.'
            25 = 'Python 3 is unavailable inside the guest.'
            26 = 'tar is unavailable inside the guest.'
            27 = 'Existing /opt/simplisave has no installer. Inspect the directory before proceeding.'
            28 = 'Setup has no saved route. Add -Resume to the install command to continue without uploading files.'
            29 = 'Installation already has a saved route. Run with -Diagnose to check HTTPS.'
            255 = 'SSH connection or authentication failed. Check the SSH error above.'
        }
        Write-DeployCheck 'Checking SSH and Proxmox guest'
        try {
            # Keep native SSH diagnostics visible on Windows PowerShell and PowerShell 7.
            $ErrorActionPreference = 'Continue'
            $probe = @(ssh -o ConnectTimeout=10 $Target ($checks -join '; ') 2>&1)
            $code = $LASTEXITCODE
        } finally { $ErrorActionPreference = 'Stop' }
        foreach ($line in $probe) { Write-Host "$line" }
        if ($code -eq 255) {
            $issues[255] = switch -Regex ($probe -join ' ') {
                'host key verification failed|host identification has changed' { 'SSH could not verify the host key. Verify the fingerprint on Proxmox.'; break }
                'could not resolve hostname' { 'SSH could not resolve the Proxmox hostname.'; break }
                'connection timed out|no route to host|network is unreachable' { 'The network path to the Proxmox SSH port is unavailable.'; break }
                'connection refused' { 'The Proxmox SSH port refused the connection.'; break }
                'connect to host .+ permission denied' { 'A local restriction blocked the SSH connection before authentication.'; break }
                'permission denied|too many authentication failures' { 'The SSH server rejected authentication. Check the SSH account and key.'; break }
                default { $issues[255] }
            }
        }
        $readHost = "$guest cat /opt/simplisave/.serve-host"
        if (($Diagnose -or $Resume) -and $code -eq 29) {
            Write-DeployCheck 'Checking existing private address'
            Write-Host 'A saved route exists. Checking HTTPS without rebuilding.'
        } elseif ($Resume -and $code -eq 28) {
            Write-Host "Resuming the existing installer in CT $GuestId. No files will be uploaded."
            # Recheck the guest and route in the interactive connection before running the installer.
            $resumeCommand = @(
                "hostname -s | grep -Fxiq $GuestName"
                'cd /opt/simplisave'
                'test ! -s .serve-host'
                'for f in deploy_guest.py deploy_tailnet.py compose.guest.yaml compose.yaml Dockerfile .env.example; do test -f $f || { echo Missing $f >&2; exit 1; }; done'
                'exec python3 -u deploy_guest.py'
            ) -join ' && '
            ssh -t $Target "$guest sh -c '$resumeCommand'"
            if ($LASTEXITCODE -ne 0) {
                throw 'Resume stopped. Check the installer output above. Use -Diagnose to check the current state.'
            }
        } elseif ($Resume -and $code -eq 0) {
            throw 'No installation to resume. Omit -Resume to start a first install.'
        } elseif ($code -ne 0) {
            $issue = $issues[$code]
            if (-not $issue) { $issue = "Guest check failed with exit code $code." }
            Write-DeployCheck $issue
            throw "$issue No files sent."
        } elseif ($Diagnose) {
            Write-DeployCheck 'Ready for first install. Local package and guest prerequisites passed.'
            return
        } else {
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
            if ($LASTEXITCODE -ne 0) { throw 'Install stopped. Check the output above and use -Resume after resolving the problem.' }
        }
    } else {
        # A fresh private directory keeps existing deployments intact.
        ssh $Target 'if command -v pveversion >/dev/null; then exit 1; fi; umask 077; mkdir simplisave'
        if ($LASTEXITCODE -ne 0) { throw 'Use guest mode for Proxmox. Otherwise check SSH and whether ~/simplisave exists.' }
        scp $archive ("${Target}:simplisave/source.tar.gz")
        if ($LASTEXITCODE -ne 0) { throw 'Source transfer failed. Check ~/simplisave on the host.' }
        ssh -t $Target "cd simplisave && tar -xzf source.tar.gz && python3 deploy_tailnet.py --port $HttpsPort"
        if ($LASTEXITCODE -ne 0) { throw 'Install stopped. See the output above and the recovery instructions in README.md.' }
        $readHost = 'cat simplisave/.serve-host'
    }
    # Check from the actual client so Tailscale supplies the member's identity.
    $dns = ssh $Target $readHost
    if ($LASTEXITCODE -ne 0 -or $dns -isnot [string] -or $dns -notmatch '^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$') {
        throw 'Server setup finished. Use the printed HTTPS URL to verify access manually.'
    }
    Write-DeployCheck 'Checking private HTTPS health from this PC'
    $url = if ($GuestId) { "https://${dns}/" } else { "https://${dns}:${HttpsPort}/" }
    try {
        $health = Invoke-RestMethod -Uri ($url + 'healthz') -MaximumRedirection 0 -TimeoutSec 20
        if ($health.status -ne 'ok') { throw 'Unexpected health response.' }
    } catch {
        Write-DeployCheck 'Private HTTPS check failed. Check Tailscale, HTTPS and membership.'
        throw "Server setup finished. Client check failed at $url Check your Tailscale connection, HTTPS certificate, access policy and member login. $($_.Exception.Message)"
    }
    Write-DeployCheck 'Verified existing installation over private HTTPS'
    Write-Host "Verified SimpliSave from this PC: $url"
}
finally {
    if (Test-Path -LiteralPath $archive -PathType Leaf) { Remove-Item -LiteralPath $archive }
}
