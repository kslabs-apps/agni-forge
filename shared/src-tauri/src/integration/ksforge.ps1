# Agni Forge shell integration (PowerShell), passed with -EncodedCommand after the user's profile.
if (-not $global:__ksfIntegrated) {
  $global:__ksfIntegrated = $true
  $global:__ksfOriginalPrompt = $function:prompt
  $global:__ksfFirst = $true
  function global:prompt {
    $ok = $?
    $code = $global:LASTEXITCODE
    $e = [char]27
    $b = [char]7
    $out = ''
    if (-not $global:__ksfFirst) {
      $c = if ($ok) { 0 } elseif ($code) { $code } else { 1 }
      $out += "$e]133;D;$c$b"
    }
    $global:__ksfFirst = $false
    $loc = $executionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
      $p = $loc.ProviderPath -replace '\\', '/'
      $out += "$e]7;file://$env:COMPUTERNAME/$p$b"
    }
    $out += "$e]133;A$b"
    $rest = & $global:__ksfOriginalPrompt
    $global:LASTEXITCODE = $code
    $out + $rest + "$e]133;B$b"
  }
  # Command text (OSC 633;E) and command-start mark (OSC 133;C) when Enter runs a line.
  # Only when Enter is still PSReadLine's own AcceptLine, so a user's binding is kept.
  if (Get-Module -Name PSReadLine) {
    try {
      $h = Get-PSReadLineKeyHandler -Bound -ErrorAction SilentlyContinue | Where-Object { $_.Key -eq 'Enter' } | Select-Object -First 1
      if ($h -and $h.Function -eq 'AcceptLine') {
        Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {
          $line = $null
          $cursor = $null
          [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
          [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
          if ($line) {
            $safe = ($line -replace '[\x00-\x1f]', ' ')
            [Console]::Write("$([char]27)]633;E;$safe$([char]7)")
          }
          [Console]::Write("$([char]27)]133;C$([char]7)")
        }
      }
    } catch {}
  }
}
