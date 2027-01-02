# Run in a child scope when pasted into an interactive PowerShell session.
& {
    param([string[]]$Options)
    if ($Options.Count -gt 1 -or ($Options.Count -and $Options[0] -notin '-Headless', '-Cli')) {
        throw 'Usage: install.ps1 [-Headless]'
    }
    $Cli = $Options.Count -eq 1
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $architecture = $env:PROCESSOR_ARCHITEW6432
    if (!$architecture) { $architecture = $env:PROCESSOR_ARCHITECTURE }
    if ($architecture -ne 'AMD64') { throw 'Tuki needs Windows x64.' }

    $target = Join-Path $env:LOCALAPPDATA 'Programs/Tuki CLI'
    if ($Cli -and (Test-Path -LiteralPath $target)) {
        throw "$target already exists. See https://docs.tuki.run/nightly for updates."
    }

    $releases = Invoke-RestMethod 'https://api.github.com/repos/celium-io/tuki/releases?per_page=10'
    $nightly = $releases | Where-Object {
        $_.immutable -eq $true -and $_.prerelease -eq $true -and $_.draft -eq $false -and
        $_.tag_name -cmatch '^v[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+(?:\.[0-9]+)?\z'
    } | Select-Object -First 1
    if (!$nightly) { throw 'No immutable Tuki nightly found.' }
    $version = $nightly.tag_name.Substring(1)
    $name = if ($Cli) { "Tuki-CLI-$version-win32-x64.zip" } else { "Tuki-Setup-$version-x64.exe" }
    $url = "https://github.com/celium-io/tuki/releases/download/v$version"
    $work = Join-Path ([IO.Path]::GetTempPath()) (New-Guid).ToString()
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        $sums = Join-Path $work 'SHA256SUMS'
        $file = Join-Path $work $name
        Invoke-WebRequest "$url/SHA256SUMS" -UseBasicParsing -OutFile $sums
        $rows = @(Get-Content -LiteralPath $sums | Where-Object {
            $_ -cmatch ('^[a-f0-9]{64}  ' + [regex]::Escape($name) + '$')
        })
        if ($rows.Count -ne 1) { throw "Missing or ambiguous checksum for $name." }
        Write-Host "Downloading $name"
        Invoke-WebRequest "$url/$name" -UseBasicParsing -OutFile $file
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $rows[0].Substring(0, 64)) {
            throw "Checksum mismatch for $name."
        }
        if ($Cli) {
            $parent = Split-Path $target
            New-Item -ItemType Directory -Path $parent -Force | Out-Null
            $stage = Join-Path $parent (New-Guid).ToString()
            New-Item -ItemType Directory -Path $stage | Out-Null
            try {
                Expand-Archive -LiteralPath $file -DestinationPath $stage
                foreach ($exe in 'tuki.exe', 'runtime/node.exe', 'server/tuki-server.exe') {
                    if (!(Test-Path -LiteralPath (Join-Path $stage $exe) -PathType Leaf)) {
                        throw "Missing $exe in $name."
                    }
                }
                [IO.Directory]::Move($stage, $target)
            } finally {
                if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
            }
            Write-Host "Installed $target\tuki.exe. Add $target to your user PATH."
        } else {
            $setup = Start-Process -FilePath $file -PassThru
            $setup.WaitForExit()
            if ($setup.ExitCode -ne 0) { throw "Setup exited with code $($setup.ExitCode)." }
            if ($nightly.body -like '*Desktop includes the Tuki CLI.*') {
                Write-Host 'To run tuki from the terminal, add resources\bin inside your Tuki installation to your user PATH.'
            } else {
                Write-Host 'This earlier desktop nightly needs a separate CLI. See https://tuki.run/downloads'
            }
        }
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
} $args
