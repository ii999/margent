[CmdletBinding()]
param([string]$CompilerPath)

$ErrorActionPreference = 'Stop'
$windowsRoot = Split-Path -Parent $PSScriptRoot
$repository = (Resolve-Path (Join-Path $windowsRoot '../..')).Path
$buildRoot = Join-Path $windowsRoot 'build'
$publish = Join-Path $buildRoot 'Release'
$output = Join-Path $buildRoot 'installer'

if (-not $CompilerPath) {
    $command = Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        $CompilerPath = $command.Source
    } else {
        foreach ($root in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, (Join-Path $env:LOCALAPPDATA 'Programs'))) {
            $candidate = Join-Path $root 'Inno Setup 6/ISCC.exe'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                $CompilerPath = $candidate
                break
            }
        }
    }
}
if (-not $CompilerPath -or -not (Test-Path -LiteralPath $CompilerPath -PathType Leaf)) {
    throw 'Inno Setup 6.3 or newer is required. Pass the full path to ISCC.exe with -CompilerPath.'
}

& (Join-Path $PSScriptRoot 'build.ps1') -Configuration Release
New-Item -ItemType Directory -Path $output -Force | Out-Null
$bootstrapper = Join-Path $output 'MicrosoftEdgeWebview2Setup.exe'
Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper
$signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
    throw 'The WebView2 bootstrapper must have a valid Microsoft signature.'
}

$version = (Get-Content -Raw -LiteralPath (Join-Path $repository 'package.json') | ConvertFrom-Json).version
& $CompilerPath "/DAppVersion=$version" "/DAppFiles=$publish" "/DWebViewBootstrapper=$bootstrapper" "/O$output" (Join-Path $PSScriptRoot 'Margent.iss')
if ($LASTEXITCODE -ne 0) {
    throw "Inno Setup failed with exit code $LASTEXITCODE."
}

$fileName = "Margent-$version-windows-x64.exe"
$installer = Join-Path $output $fileName
$sha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$installer.sha256" -Value "$sha256  $fileName" -Encoding ascii
Write-Output $installer
