# Installs the app that was just built, opens it, and checks that it stays open.
$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json | ConvertFrom-Json).version
$folder = "$env:LOCALAPPDATA\Programs\Toss"

function Test-Opens($file) {
    $app = Start-Process $file -PassThru
    $end = (Get-Date).AddSeconds(60)
    do { Start-Sleep 1; $window = Get-Process Toss -ErrorAction Ignore | Where-Object MainWindowTitle } until ($window -or (Get-Date) -gt $end)
    if (-not $window) { throw "$file never showed a window" }
    Start-Sleep 5
    if ($window.HasExited) { throw "$file closed by itself" }
    Write-Host "$file opened: $($window.MainWindowTitle)"
    $null = $window.CloseMainWindow()
    if (-not $window.WaitForExit(20000)) { throw "$file didn't close" }
    Start-Sleep 3
}

Start-Process ../../dist/windows/Toss-Setup.exe -ArgumentList /S -Wait
$installed = (Get-Item "$folder\Toss.exe").VersionInfo.ProductVersion
if (-not $installed.StartsWith($version)) { throw "Installed $installed, not $version" }
Test-Opens "$folder\Toss.exe"
Test-Opens (Resolve-Path ../../dist/windows/Toss-Portable.exe)
