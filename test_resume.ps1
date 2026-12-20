# Offline regression checks. No SSH sessions, transfers, or HTTP requests.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'Deploy-SimpliSave.ps1'

function Invoke-SimulatedSsh {
    $command = $args[-1]
    if ($command -like 'command -v pct *') {
        $case.steps += 'probe'
        $global:LASTEXITCODE = $case.probe
    } elseif ($command -like 'pct exec 123 -- sh -c *exec python3 -u deploy_guest.py*') {
        if ($command -notlike '*hostname -s | grep -Fxiq apps*' -or $command -notlike '*test ! -s .serve-host*') {
            throw 'Missing guest or route guard.'
        }
        $case.steps += 'installer'
        $global:LASTEXITCODE = $case.exit
    } elseif ($command -eq 'pct exec 123 -- cat /opt/simplisave/.serve-host') {
        $case.steps += 'address'
        $global:LASTEXITCODE = 0
        return 'test.home.ts.net'
    } else {
        throw "Unexpected SSH command $command"
    }
}

function Get-SimulatedHealth([string]$Uri) {
    if ($Uri -ne 'https://test.home.ts.net/healthz') { throw "Unexpected URL $Uri" }
    $case.steps += 'health'
    return @{status='ok'}
}

function Block-UploadTool { throw 'Resume must not package or upload files.' }

Set-Alias -Scope Local -Name ssh -Value Invoke-SimulatedSsh
Set-Alias -Scope Local -Name Invoke-RestMethod -Value Get-SimulatedHealth
foreach ($name in 'git','scp','tar') { Set-Alias -Scope Local -Name $name -Value Block-UploadTool }
$originalExit = $global:LASTEXITCODE
try {
    foreach ($case in @(
        @{probe=28; exit=0; expected='probe installer address health'}
        @{probe=28; exit=1; expected='probe installer'; error='Resume stopped*'}
        @{probe=29; expected='probe address health'}
        @{probe=0; expected='probe'; error='No installation to resume*'}
        @{probe=22; expected='probe'; error='Guest hostname verification failed*'}
        @{probe=27; expected='probe'; error='Existing /opt/simplisave has no installer*'}
    )) {
        $case.steps = @()
        $failure = $null
        try {
            & $launcher -Target example.invalid -GuestId 123 -GuestName apps -Resume 6>$null
        } catch { $failure = $_.Exception.Message }
        if (($failure -or $case.error) -and (-not $case.error -or $failure -notlike $case.error)) {
            throw "Unexpected result for probe $($case.probe). Expected '$($case.error)', received '$failure'."
        }
        if (($case.steps -join ' ') -ne $case.expected) {
            throw "Expected '$($case.expected)', received '$($case.steps)'."
        }
    }
    Write-Host 'Six resume checks passed.'
} finally { $global:LASTEXITCODE = $originalExit }
