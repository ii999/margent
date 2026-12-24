[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Debug'
)

$ErrorActionPreference = 'Stop'
$windowsRoot = Split-Path -Parent $PSScriptRoot
$repository = (Resolve-Path (Join-Path $windowsRoot '../..')).Path
$publish = Join-Path $windowsRoot "build/$Configuration"
$runtime = Join-Path $publish 'runtime'
$webRoot = Join-Path $runtime 'web'
$typescript = Join-Path $runtime 'typescript'
$typescriptLib = Join-Path $typescript 'lib'

foreach ($directory in @((Join-Path $windowsRoot 'build'), $publish, $runtime, $webRoot, $typescript, $typescriptLib)) {
    $item = Get-Item -LiteralPath $directory -ErrorAction SilentlyContinue
    if ($null -ne $item -and $item.Attributes.HasFlag([System.IO.FileAttributes]::ReparsePoint)) {
        throw "The Windows build path contains a link at $directory."
    }
}

Push-Location $repository
try {
    $node = Get-Command node.exe -CommandType Application | Select-Object -First 1
    $nodePlatform = & $node.Source -p 'process.platform + "-" + process.arch'
    if ($LASTEXITCODE -ne 0 -or $nodePlatform -ne 'win32-x64') {
        throw 'The Windows application requires an x64 Windows Node.js executable.'
    }
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    $msbuild = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -find 'MSBuild/Current/Bin/MSBuild.exe' | Select-Object -First 1
    if (-not $msbuild) {
        throw 'Building the verification helper requires Visual Studio C++ x64 tools and the Windows SDK.'
    }
    & $msbuild (Join-Path $windowsRoot 'Verifier/Verifier.vcxproj') -nologo -verbosity:minimal -property:Configuration=Release -property:Platform=x64
    if ($LASTEXITCODE -ne 0) {
        throw "The verification helper build failed with exit code $LASTEXITCODE."
    }

    & pnpm --filter '@margent/service' --filter '@margent/web' build
    if ($LASTEXITCODE -ne 0) {
        throw "The shared application build failed with exit code $LASTEXITCODE."
    }

    $version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
    & dotnet publish (Join-Path $windowsRoot 'Margent.csproj') -c $Configuration -p:Platform=x64 "-p:Version=$version" -o $publish
    if ($LASTEXITCODE -ne 0) {
        throw "The WinUI publish failed with exit code $LASTEXITCODE."
    }

    New-Item -ItemType Directory -Force -Path $runtime | Out-Null
    Copy-Item -LiteralPath $node.Source -Destination (Join-Path $runtime 'node.exe') -Force
    Copy-Item -LiteralPath 'packages/service/dist/service.mjs' -Destination $runtime -Force
    Copy-Item -LiteralPath (Join-Path $windowsRoot 'Verifier/bin/margent-verify.exe') -Destination $runtime -Force
    # Match the Mac bundle's compiler and declarations without shipping language servers.
    New-Item -ItemType Directory -Force -Path $typescriptLib | Out-Null
    foreach ($file in 'package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt') {
        Copy-Item -LiteralPath (Join-Path 'node_modules/typescript' $file) -Destination $typescript -Force
    }
    Get-ChildItem -LiteralPath 'node_modules/typescript/lib' -File |
        Where-Object { $_.Name -in 'typescript.js', 'tsc.js', '_tsc.js' -or $_.Name -like 'lib*.d.ts' } |
        Copy-Item -Destination $typescriptLib -Force
    $nodeLicense = Join-Path (Split-Path $node.Source -Parent) 'LICENSE'
    if (Test-Path -LiteralPath $nodeLicense -PathType Leaf) {
        Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $runtime 'NODE-LICENSE.txt') -Force
    } else {
        $nodeVersion = & $node.Source --version
        if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v\d+\.\d+\.\d+$') {
            throw 'The Node.js executable did not report a release version.'
        }
        Invoke-WebRequest -Uri "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -OutFile (Join-Path $runtime 'NODE-LICENSE.txt')
    }

    # Mirror the build so the staged reader cannot retain a superseded asset.
    $sourceWeb = (Resolve-Path 'packages/web/dist').Path
    $expectedWeb = Join-Path $windowsRoot "build/$Configuration/runtime/web"
    if ([System.IO.Path]::GetFullPath($webRoot) -ne [System.IO.Path]::GetFullPath($expectedWeb)) {
        throw 'The web output path is outside the Windows build directory.'
    }
    & robocopy $sourceWeb $webRoot /MIR /XJ /NJH /NJS /NDL /NFL /NP
    if ($LASTEXITCODE -ge 8) {
        throw "Staging the web reader failed with exit code $LASTEXITCODE."
    }
    $global:LASTEXITCODE = 0
    Write-Output (Join-Path $publish 'Margent.exe')
}
finally {
    Pop-Location
}
