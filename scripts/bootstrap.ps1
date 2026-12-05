param(
    [switch] $Public,
    [switch] $NoBrowser
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$project = Split-Path $PSScriptRoot -Parent
$runtimeTools = Join-Path $project 'runtime\tools'

function Find-Node {
    $paths = @()
    $installed = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($installed) { $paths += $installed.Source }
    if (Test-Path -LiteralPath $runtimeTools) {
        $paths += @(Get-ChildItem -LiteralPath $runtimeTools -Directory -Filter 'node-v*-win-*' |
            ForEach-Object { Join-Path $_.FullName 'node.exe' })
    }
    foreach ($candidate in $paths) {
        if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        $version = & $candidate --version
        if ($version -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22 -and
            (Test-Path -LiteralPath (Join-Path (Split-Path $candidate -Parent) 'npm.cmd'))) { return $candidate }
    }
}

try {
    $node = Find-Node
    if (!$node) {
        Write-Host 'Downloading a portable Node.js runtime for this folder...'
        $nodeRelease = 'https://nodejs.org/dist/latest-v24.x/'
        $hashIndex = (Invoke-WebRequest -UseBasicParsing -Uri ($nodeRelease + 'SHASUMS256.txt') -TimeoutSec 40).Content
        $processor = [System.Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITEW6432')
        if (!$processor) { $processor = $env:PROCESSOR_ARCHITECTURE }
        $architecture = if ($processor -eq 'ARM64') { 'arm64' } elseif ($processor -eq 'x86') { 'x86' } else { 'x64' }
        $pattern = "(?m)^([a-f0-9]{64})\s+(node-v24\.\d+\.\d+-win-$architecture\.zip)\s*$"
        $entry = [regex]::Match($hashIndex, $pattern)
        if (!$entry.Success) { throw "No portable Node.js archive for $architecture. Install Node.js 22+ from https://nodejs.org/." }
        $fileName = $entry.Groups[2].Value
        $archive = Join-Path $runtimeTools ([guid]::NewGuid().ToString() + '.zip')
        New-Item -Path $runtimeTools -ItemType Directory -Force | Out-Null
        try {
            Invoke-WebRequest -UseBasicParsing -Uri ($nodeRelease + $fileName) -OutFile $archive -TimeoutSec 180
            $checksum = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
            if ($checksum -ine $entry.Groups[1].Value) { throw 'Node.js download failed its SHA-256 check.' }
            Expand-Archive -LiteralPath $archive -DestinationPath $runtimeTools -Force
        } finally {
            if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
        }
        $node = Find-Node
        if (!$node) { throw 'Could not start the portable Node.js runtime.' }
    }
    $env:Path = (Split-Path $node -Parent) + [IO.Path]::PathSeparator + $env:Path
    $launchArgs = @()
    if ($Public) { $launchArgs += '--public' }
    if ($NoBrowser) { $launchArgs += '--no-browser' }
    & $node (Join-Path $PSScriptRoot 'launch.js') @launchArgs
    exit $LASTEXITCODE
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
