# Installs the old version that was just built, opens and closes it, and waits for the latest release to take its place.
$ErrorActionPreference = 'Stop'
$latest = (Invoke-RestMethod https://github.com/JashanMaan28/toss/releases/latest/download/update.json).version
$old = (Get-Content package.json | ConvertFrom-Json).version

function Test-Updates($file, $staged) {
    Write-Host "$file is $((Get-Item $file).VersionInfo.ProductVersion), waiting for $latest"
    $before = (Get-FileHash $file).Hash
    Start-Process $file
    $end = (Get-Date).AddMinutes(4)
    # Named without .part only once it's downloaded and checked.
    while (-not (Get-ChildItem "$env:APPDATA\Toss" -Recurse -Filter $staged -ErrorAction Ignore)) {
        if ((Get-Date) -gt $end) { throw "$staged was never downloaded" }
        Start-Sleep 2
    }
    Start-Sleep 3
    $window = Get-Process Toss | Where-Object MainWindowTitle
    $null = $window.CloseMainWindow()
    while ($true) {
        $version = (Get-Item $file -ErrorAction Ignore).VersionInfo.ProductVersion
        if ($version -and $version.StartsWith($latest) -and (Get-FileHash $file -ErrorAction Ignore).Hash -ne $before) { break }
        if ((Get-Date) -gt $end) { throw "$file is still $version" }
        Start-Sleep 2
    }
    Write-Host "$file updated to $version"
}

Start-Process ../../dist/windows/Toss-Setup.exe -ArgumentList /S -Wait
Test-Updates "$env:LOCALAPPDATA\Programs\Toss\Toss.exe" "$latest-Toss-Setup.exe"
Start-Sleep 5
$portable = "$env:RUNNER_TEMP\Toss-Portable.exe"
Copy-Item ../../dist/windows/Toss-Portable.exe $portable
Test-Updates $portable "$latest-Toss-Portable.exe"
