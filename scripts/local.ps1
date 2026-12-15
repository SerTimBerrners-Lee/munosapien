[CmdletBinding()]
param(
    [ValidateSet('start','stop','check','build','test-web','test-server')]
    [string]$Action = 'start',
    [switch]$NoBuild
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$work = Join-Path $root '.local'
$origin = 'http://127.0.0.1:3815'
$testOrigin = 'http://127.0.0.1:3816'
$devDb = 'postgres://muno:muno_dev@127.0.0.1:5467'
$infra = 'infra/livekit.dev.yaml'
$kit = Join-Path $work 'livekit-win/livekit-server.exe'

function Assert-ExitSuccess([string]$stage) {
    if ($LASTEXITCODE -ne 0) { throw "$stage failed ($LASTEXITCODE)" }
}

function Get-AppProcess([string]$Name,[string]$File) {
    $record = Join-Path $work "$Name.pid"
    if (-not (Test-Path -LiteralPath $record)) { return }
    $p = Get-Process -Id ([int](Get-Content -LiteralPath $record)) -ErrorAction SilentlyContinue
    if ($p -and $p.Path -eq $File) { return $p }
}

function Stop-AppProcess([string]$Name,[string]$File) {
    $p = Get-AppProcess $Name $File
    if ($p) {
        Stop-Process -InputObject $p
        $p.WaitForExit(10000) | Out-Null
    }
}

function Start-AppProcess([string]$Name,[string]$File,[string[]]$Params) {
    if (Get-AppProcess $Name $File) { return }
    $options = @{
        WindowStyle = 'Hidden'
        FilePath = $File
        WorkingDirectory = $root
        PassThru = $true
        RedirectStandardOutput = (Join-Path $work "$Name.out")
        RedirectStandardError = (Join-Path $work "$Name.err")
    }
    if ($Params) { $options['ArgumentList'] = $Params }
    $handle = Start-Process @options
    $handle.Id | Set-Content -LiteralPath (Join-Path $work "$Name.pid")
}

function Start-LocalKit {
    if (Get-AppProcess 'lkwin' $kit) { return }
    if (-not (Test-Path -LiteralPath $kit)) {
        $zip = Join-Path $work 'livekit.zip'
        $hash = '18a03a4ec924fb3731ceb06404cb5502fd25221c95607ee21707ea62e36b83af'
        $url = 'https://github.com/livekit/livekit/releases/download/v1.10.1/livekit_1.10.1_windows_amd64.zip'
        Invoke-WebRequest $url -UseBasicParsing -OutFile $zip
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $hash) { throw 'LiveKit checksum mismatch' }
        Expand-Archive -LiteralPath $zip -DestinationPath (Split-Path $kit) -Force
    }
    $id = docker compose ps --status running -q video
    if ($id) {
        docker compose stop video
        Assert-ExitSuccess 'Stop container video'
    }
    (Get-Content -LiteralPath $infra -Raw).Replace('0.0.0.0','127.0.0.1') |
        Set-Content -Encoding Ascii -LiteralPath (Join-Path $work 'livekit-win.yaml')
    Start-AppProcess 'lkwin' $kit @('--config','.local/livekit-win.yaml')
}

function Build-LocalApp {
    cargo build --locked -j 2
    Assert-ExitSuccess 'Rust'
    pnpm --dir web install --frozen-lockfile
    Assert-ExitSuccess 'Install web'
    pnpm --dir web build
    Assert-ExitSuccess 'Web'
}

function Test-LocalApp([string]$Base) {
    $health = $null
    for ($i=0; $i -lt 50; $i++) {
        try {
            $health = Invoke-RestMethod "$Base/api/health" -TimeoutSec 2
            break
        } catch { Start-Sleep -Milliseconds 400 }
    }
    if ($health.mode -ne 'sandbox') { throw 'Local sandbox unavailable. Check .local/*.err' }
    foreach ($path in @('/', '/app/')) {
        $page = Invoke-WebRequest "$Base$path" -UseBasicParsing -TimeoutSec 5
        if ($page.StatusCode -ne 200 -or $page.Content -notmatch 'Munosapien') { throw "Web client unavailable at $path" }
    }
    foreach ($name in @('demo','host','admin')) {
        $email = "$name@muno.test"
        $body = @{email=$email;password='Tokyo-284-local!'} | ConvertTo-Json
        Invoke-RestMethod "$Base/api/auth/login" -Method Post -ContentType 'application/json' -Body $body -SessionVariable s | Out-Null
        $me = Invoke-RestMethod "$Base/api/me" -WebSession $s
        if ($me.email -ne $email -or -not $me.sandbox) { throw "Sandbox login failed for $email" }
        Invoke-RestMethod "$Base/api/auth/logout" -WebSession $s -Method Post -ContentType 'application/json' -Body '{}' | Out-Null
    }
    Write-Output "Verified $Base (demo, host, admin)"
}

function Start-LocalApi([string]$Name,[string]$Base,[string]$Database) {
    $env:MUNO_MODE = 'sandbox'
    $env:MUNO_LISTEN = ([uri]$Base).Authority
    $env:PUBLIC_ORIGIN = $Base
    $env:DATABASE_URL = "$devDb/$Database"
    $env:REDIS_URL = if ($Name -eq 'server') { 'redis://127.0.0.1:6397/0' } else { 'redis://127.0.0.1:6397/4' }
    $env:WEB_ROOT = 'web/out'
    $env:LIVEKIT_URL = 'ws://127.0.0.1:7880'
    $env:LIVEKIT_KEY = 'muno-local'
    $env:LIVEKIT_SECRET = 'only-for-the-loopback-development-video-service'
    $file = Join-Path $work "$Name.exe"
    Stop-AppProcess $Name $file
    Copy-Item -LiteralPath target/debug/munosapien.exe -Destination $file -Force
    Start-AppProcess $Name $file
    Test-LocalApp $Base
}

$previous = @{}
foreach ($key in @('NEXT_TELEMETRY_DISABLED','MUNO_MODE','MUNO_LISTEN','PUBLIC_ORIGIN','DATABASE_URL','REDIS_URL','WEB_ROOT','LIVEKIT_URL','LIVEKIT_KEY','LIVEKIT_SECRET','DISABLE_NETWORK','MUNO_TEST_URL','RUST_TEST_THREADS','JEV_API_KEY','DEEPSEEK_API_KEY','MINIMAX_API_KEY','GOOGLE_TRANSLATION_KEY','MAPTILER_KEY')) {
    $previous[$key] = [Environment]::GetEnvironmentVariable($key)
}
Push-Location $root
try {
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $env:NEXT_TELEMETRY_DISABLED='1'
    if ($Action -eq 'stop') {
        Stop-AppProcess 'testweb' (Join-Path $work 'testweb.exe')
        Stop-AppProcess 'server' (Join-Path $work 'server.exe')
        Stop-AppProcess 'lkwin' $kit
        docker compose stop
        Assert-ExitSuccess 'Stop infrastructure'
        return
    }
    if ($Action -eq 'check') { Test-LocalApp $origin; return }
    if ($Action -eq 'build') { Build-LocalApp; return }
    docker compose up -d --wait db redis
    Assert-ExitSuccess 'Infrastructure'
    if ($Action -like 'test-*') {
        $env:DISABLE_NETWORK='1'
        $env:MUNO_MODE='sandbox'
        $env:REDIS_URL='redis://127.0.0.1:6397/5'
        $env:DATABASE_URL="$devDb/muno"
        $env:RUST_TEST_THREADS='2'
        $env:JEV_API_KEY=''
        $env:DEEPSEEK_API_KEY=''
        $env:MINIMAX_API_KEY=''
        $env:GOOGLE_TRANSLATION_KEY=''
        $env:MAPTILER_KEY=''
        if ($Action -eq 'test-server') {
            cargo test --locked -j 2 --workspace --no-fail-fast
            Assert-ExitSuccess 'Server tests'
            return
        }
    }
    Start-LocalKit
    if (-not $NoBuild) { Build-LocalApp }
    if ($Action -eq 'test-web') {
        $db = 'muno_spec_' + [guid]::NewGuid().ToString('N')
        $env:MUNO_TEST_URL = $testOrigin
        docker compose exec -T db createdb -U muno $db
        Assert-ExitSuccess 'Create test DB'
        try {
            Start-LocalApi 'testweb' $testOrigin $db
            pnpm --dir web exec playwright test --reporter=list
            Assert-ExitSuccess 'Web tests'
        } finally {
            Stop-AppProcess 'testweb' (Join-Path $work 'testweb.exe')
            docker compose exec -T db dropdb -U muno $db
        }
    } else {
        Start-LocalApi 'server' $origin 'muno'
        if (-not (Get-AppProcess 'lkwin' $kit)) { throw 'LiveKit unavailable' }
    }
} finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key,$previous[$key]) }
    Pop-Location
}
